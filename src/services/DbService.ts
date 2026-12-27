import {
    DockerService,
    Injectable,
    Optional,
    PluginConfigService,
    ReadStreamService,
    StderrService,
    StdinService,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {promptConfirm, promptInput, promptSelect} from "@wocker/prompts";
import {DbInstance} from "../makes/DbInstance";
import {InstanceTable} from "../makes/InstanceTable";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {validateName} from "../utils/validateName";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {DbAdminRegistry} from "./DbAdminRegistry";
import {DbAdminService} from "./DbAdminService";
import {PGADMIN_VOLUME, WORKSPACE_NETWORK} from "../env";


@Injectable("DB_SERVICE")
export class DbService {
    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly repository: DbInstanceRepository,
        protected readonly registry: DbProviderRegistry,
        protected readonly adminRegistry: DbAdminRegistry,
        protected readonly pluginConfigService: PluginConfigService,
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin),
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        @Optional()
        protected readonly stderrService: StderrService = new WriteStreamService(process.stderr)
    ) {}

    public getProviderTypes(): DbProvider[] {
        return this.registry.all().map((provider) => provider.type);
    }

    public getAdminTools(): string[] {
        return this.adminRegistry.tools();
    }

    public getInstanceNames(provider?: string): string[] {
        return this.repository.list({
            provider: this.registry.has(provider ?? "") ? provider as DbProvider : undefined
        }).map((instance) => instance.name);
    }

    public async getDatabases(name?: string, provider?: string): Promise<string[]> {
        const instance = await this.resolve(name, provider, false);

        return this.registry.get(instance.provider).databases(instance);
    }

    public async list(params: {provider?: string} = {}): Promise<string> {
        const table = new InstanceTable();

        const type = params.provider ? this.registry.get(params.provider).type : undefined;

        for(const instance of this.repository.list({provider: type})) {
            let ip = "";

            if(!instance.isExternal) {
                const container = await this.dockerService.getContainer(instance.containerName);

                if(container) {
                    const info = await container.inspect();

                    ip = info.NetworkSettings?.Networks?.[WORKSPACE_NETWORK]?.IPAddress || "";
                }
            }

            table.pushInstance(instance, {
                isDefault: this.repository.isDefault(instance),
                ip
            });
        }

        return table.toString();
    }

    public async create(params: DbService.CreateParams = {}): Promise<string> {
        const instance = await this.createInstance(params);

        // A local instance shows up in the admin tool once it is started, an external one right away.
        if(instance.isExternal) {
            await this.syncAdmin(instance.provider);
        }

        return `Created ${DbProvider.label(instance.provider)} instance "${instance.name}"`;
    }

    public async upgrade(params: DbService.UpgradeParams = {}): Promise<string> {
        const {
            name,
            provider: type,
            ...upgrade
        } = params;

        const instance = await this.resolve(name, type),
              provider = this.registry.get(instance.provider);

        this.repository.save(await provider.upgrade(instance, upgrade));

        return `Updated ${DbProvider.label(instance.provider)} instance "${instance.name}"`;
    }

    public async destroy(params: DbService.DestroyParams): Promise<string> {
        const {
            name,
            provider: type,
            yes,
            force
        } = params;

        const instance = await this.resolve(name, type, false),
              provider = this.registry.get(instance.provider);

        if(this.repository.isDefault(instance) && !force) {
            throw new Error("Can't destroy default instance");
        }

        if(!yes) {
            const confirm = await promptConfirm({
                message: `Are you sure you want to delete the "${instance.name}" database? This action cannot be undone and all data will be lost.`,
                default: false
            });

            if(!confirm) {
                throw new Error("Aborted");
            }
        }

        await provider.destroy(instance);

        this.repository.remove(instance);

        await this.syncAdmin(instance.provider);

        return `Destroyed ${DbProvider.label(instance.provider)} instance "${instance.name}"`;
    }

    public async use(name?: string, provider?: string): Promise<string | void> {
        if(!name) {
            const instance = this.repository.getDefault();

            return instance
                ? `${instance.name} (${DbProvider.label(instance.provider)})`
                : "No default instance";
        }

        const instance = await this.resolve(name, provider, false);

        this.repository.setDefault(instance.name);
    }

    public async start(params: {name?: string; provider?: string; restart?: boolean} = {}): Promise<void> {
        let instance: DbInstance;

        if(!params.name && this.repository.list({provider: this.providerType(params.provider)}).length === 0) {
            instance = await this.createInstance({provider: params.provider});
        }
        else {
            instance = await this.resolve(params.name, params.provider);
        }

        await this.registry.get(instance.provider).start(instance, {
            restart: params.restart
        });
        await this.syncAdmin(instance.provider);
    }

    public async stop(name?: string, type?: string): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).stop(instance);
        await this.syncAdmin(instance.provider);
    }

    public async connect(name?: string, type?: string, options: DbProviderContract.ConnectOptions = {}): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).connect(instance, options);
    }

    public async dump(name?: string, type?: string, options: DbProviderContract.DumpOptions = {}): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).dump(instance, options);
    }

    public async backup(name?: string, type?: string, options: DbProviderContract.BackupOptions = {}): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).backup(instance, options);
    }

    public async deleteBackup(name?: string, type?: string, options: DbProviderContract.DeleteBackupOptions = {}): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).deleteBackup(instance, options);
    }

    public async restore(name?: string, type?: string, options: DbProviderContract.RestoreOptions = {}): Promise<void> {
        const instance = await this.resolve(name, type);

        await this.registry.get(instance.provider).restore(instance, options);
    }

    public async admin(params: DbService.AdminParams = {}): Promise<void> {
        const {tool, ...settings} = params;

        await this.adminRegistry.get(await this.resolveAdminTool(tool)).configure(settings);
    }

    public async resolve(name?: string, type?: string, interactive = true): Promise<DbInstance> {
        const provider = this.providerType(type);

        if(name) {
            const instance = this.repository.get(name);

            if(!instance) {
                throw new Error(`Instance "${name}" not found`);
            }

            if(provider && instance.provider !== provider) {
                throw new Error(`Instance "${name}" is a ${DbProvider.label(instance.provider)} instance, not ${DbProvider.label(provider)}`);
            }

            return instance;
        }

        const defaultInstance = this.repository.getDefault();

        if(!provider) {
            if(!defaultInstance) {
                throw new Error("No default instance. Pass the instance name or set the default one with \"ws db:use <instance>\"");
            }

            return defaultInstance;
        }

        if(defaultInstance?.provider === provider) {
            return defaultInstance;
        }

        const instances = this.repository.list({provider}),
              label = DbProvider.label(provider);

        if(instances.length === 1) {
            return instances[0];
        }

        if(instances.length === 0) {
            throw new Error(`No ${label} instances`);
        }

        if(!interactive || !this.stdinService.isTTY) {
            throw new Error(`Pass the instance name: there are several ${label} instances and none of them is the default one`);
        }

        const selected = await promptSelect<string>({
            message: "Instance",
            required: true,
            options: instances.map((instance) => instance.name)
        });

        return instances.find((instance) => instance.name === selected)!;
    }

    protected async createInstance(params: DbService.CreateParams): Promise<DbInstance> {
        const {
            name,
            provider: type,
            ...rest
        } = params;

        const provider = this.registry.get(await this.resolveProviderType(type)),
              instance = await provider.create({
                  ...rest,
                  name: await this.resolveNewName(name)
              });

        this.repository.save(instance);

        return instance;
    }

    protected async resolveNewName(name?: string): Promise<string> {
        if(name) {
            const valid = validateName(name),
                  taken = this.takenMessage(name);

            if(valid !== true) {
                this.stdoutService.write(`${valid}\n`);
                name = undefined;
            }
            else if(taken) {
                this.stdoutService.write(`${taken}\n`);
                name = undefined;
            }
        }

        if(name) {
            return name;
        }

        return promptInput({
            message: "Instance name",
            required: "Instance name is required",
            validate: (value?: string) => {
                const taken = value ? this.takenMessage(value) : undefined;

                return taken || validateName(value);
            }
        });
    }

    protected takenMessage(name: string): string | undefined {
        const existing = this.repository.get(name);

        return existing
            ? `Instance "${name}" already exists (${DbProvider.label(existing.provider)})`
            : undefined;
    }

    protected async resolveProviderType(type?: string): Promise<DbProvider> {
        if(type) {
            if(this.registry.has(type)) {
                return this.registry.get(type).type;
            }

            this.stdoutService.write(`Database provider "${type}" not found\n`);
        }

        const providers = this.registry.all();

        if(providers.length === 1) {
            return providers[0].type;
        }

        return promptSelect<DbProvider>({
            message: "Provider",
            required: true,
            options: providers.map((provider) => {
                return {
                    label: DbProvider.label(provider.type),
                    value: provider.type
                };
            })
        });
    }

    protected providerType(type?: string): DbProvider | undefined {
        return type ? this.registry.get(type).type : undefined;
    }

    protected async resolveAdminTool(tool?: string): Promise<string> {
        if(tool) {
            if(this.adminRegistry.has(tool)) {
                return tool;
            }

            this.stdoutService.write(`Admin tool "${tool}" not found\n`);
        }

        const tools = this.adminRegistry.tools();

        if(tools.length === 1) {
            return tools[0];
        }

        if(!this.stdinService.isTTY) {
            throw new Error(`Pass the admin tool (${tools.join(", ")}): there is no terminal to ask for it`);
        }

        return promptSelect<string>({
            message: "Admin tool",
            required: true,
            options: tools
        });
    }

    protected async syncAdmin(type: DbProvider): Promise<void> {
        const tool = this.registry.get(type).adminTool;

        if(tool) {
            await this.adminRegistry.get(tool).start();
        }
    }

    public async uninstall(): Promise<void> {
        const fs = this.pluginConfigService.fs,
              instances = this.repository.list().filter((instance) => !instance.isExternal);

        for(const tool of this.adminRegistry.tools()) {
            await this.adminRegistry.get(tool).stop();
        }

        for(const instance of instances) {
            await this.registry.get(instance.provider).stop(instance);
        }

        // The data of the instances is kept outside of the plugin dir, so an empty dir doesn't mean there is nothing to lose.
        if(instances.length === 0 && (!fs.exists() || fs.readdir("").length === 0)) {
            fs.rm("", {recursive: true, force: true});
            return;
        }

        const remove = this.stdinService.isTTY && await promptConfirm({
            message: "Remove all database instances with their data, backups and admin tools data? This action cannot be undone.",
            default: false
        });

        if(!remove) {
            this.stderrService.write(`Database data is kept: instances data and ${fs.path()}\n`);
            return;
        }

        for(const instance of instances) {
            await this.registry.get(instance.provider).destroy(instance);
        }

        if(await this.dockerService.hasVolume(PGADMIN_VOLUME)) {
            await this.dockerService.rmVolume(PGADMIN_VOLUME);
        }

        fs.rm("", {recursive: true, force: true});
    }
}

export namespace DbService {
    export type AdminParams = DbAdminService.ConfigureParams & {
        tool?: string;
    };

    export type CreateParams = Partial<Omit<DbProviderContract.CreateParams, "name">> & {
        name?: string;
        provider?: string;
    };

    export type UpgradeParams = DbProviderContract.UpgradeParams & {
        name?: string;
        provider?: string;
    };

    export type DestroyParams = {
        name: string;
        provider?: string;
        yes?: boolean;
        force?: boolean;
    };
}
