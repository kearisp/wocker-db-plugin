import {
    AppFileSystemService,
    DockerService,
    FileSystem,
    Injectable,
    Optional,
    ReadStreamService,
    StdinService,
    StdoutService,
    StderrService,
    WriteStreamService
} from "@wocker/core";
import {promptInput, promptSelect} from "@wocker/prompts";
import {format as dateFormat} from "date-fns/format";
import Path from "path";
import {DbInstance} from "../makes/DbInstance";
import {PgsqlInstance} from "../makes/PgsqlInstance";
import {BackupService} from "../services/BackupService";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {askContainerPort, askPassword, askStorage} from "../prompts";
import {ToolContainer} from "../types/ToolContainer";
import {ToolIO} from "../types/ToolIO";
import {captureTool} from "../utils/captureTool";
import {discard} from "../utils/discard";
import {runTool} from "../utils/runTool";
import {validateName} from "../utils/validateName";
import {
    DB_DIR,
    PGSQL_PORT,
    PGSQL_DEFAULT_USER,
    PGSQL_DEFAULT_PASSWORD,
    PGSQL_MAINTENANCE_DB,
    PGSQL_LEGACY_BACKUPS,
    PGSQL_LEGACY_IMAGE
} from "../env";


@Injectable()
export class PgsqlProvider extends DbProviderContract<PgsqlInstance> {
    public readonly type: DbProvider = DbProvider.PGSQL;
    public readonly legacyPlugin: string = "pgsql";
    public readonly adminTool: DbAdminTool = DbAdminTool.PGADMIN;
    public readonly legacyBackups: string = PGSQL_LEGACY_BACKUPS;

    public constructor(
        protected readonly appFs: AppFileSystemService,
        protected readonly dockerService: DockerService,
        protected readonly backupService: BackupService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        @Optional()
        protected readonly stderrService: StderrService = new WriteStreamService(process.stderr),
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin)
    ) {
        super();
    }

    // Instance data goes to <data dir>/db/pgsql/<instance>, where the old pgsql plugin kept it.
    protected get dataFs(): FileSystem {
        return this.appFs.cd(Path.join(DB_DIR, this.type));
    }

    public make(params: DbInstance.Params): PgsqlInstance {
        return new PgsqlInstance(params as PgsqlInstance.Params);
    }

    public adminServer(instance: PgsqlInstance): DbProviderContract.AdminServer {
        return {
            name: instance.name,
            host: instance.host || instance.containerName,
            port: instance.isExternal && instance.port ? instance.port : PGSQL_PORT,
            username: instance.username,
            password: instance.password
        };
    }

    public async create(params: DbProviderContract.CreateParams): Promise<PgsqlInstance> {
        const props: PgsqlInstance.Params = {
            ...params,
            provider: this.type
        };

        if(!props.username) {
            props.username = await promptInput({
                message: "Database user",
                type: "text",
                required: true,
                default: PGSQL_DEFAULT_USER
            });
        }

        if(!props.password) {
            props.password = await askPassword("Database password", {minLength: 4});
        }

        if(!props.host) {
            if(!props.storage || !Object.values(StorageType).includes(props.storage)) {
                props.storage = await askStorage();
            }

            if(!props.containerPort) {
                props.containerPort = await askContainerPort(PGSQL_PORT);
            }
        }

        return new PgsqlInstance(props);
    }

    public async upgrade(instance: PgsqlInstance, params: DbProviderContract.UpgradeParams): Promise<PgsqlInstance> {
        // The data of an instance is where its storage points to, so moving it is not a matter of a setting.
        if(params.storage || params.volume) {
            throw new Error("Changing the storage of a PostgreSQL instance is not supported");
        }

        // The user already exists in the database, so the setting would only stop the instance from connecting.
        if(params.password) {
            throw new Error("Changing the password of a PostgreSQL instance is not supported");
        }

        if(params.image) {
            instance.image = params.image;
        }

        if(params.containerPort) {
            instance.containerPort = params.containerPort;
        }

        return instance;
    }

    public async start(instance: PgsqlInstance, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        const dir = this.getDataDir(instance);

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            const volumes: string[] = [];

            switch(instance.storage) {
                case StorageType.VOLUME: {
                    if(!await this.dockerService.hasVolume(instance.volume)) {
                        await this.dockerService.createVolume(instance.volume);
                    }

                    volumes.push(`${instance.volume}:${instance.dataPath}`);
                    break;
                }

                // The directory is not created here: Docker does it, as it did for the old plugin.
                case StorageType.FILESYSTEM: {
                    volumes.push(`${this.dataFs.path(dir)}:${instance.dataPath}`);
                    break;
                }

                default:
                    throw new Error(`Unknown storage type "${instance.storage}"`);
            }

            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                labels: instance.labels,
                restart: "always",
                volumes,
                internal: true,
                env: {
                    POSTGRES_USER: instance.username || PGSQL_DEFAULT_USER,
                    POSTGRES_PASSWORD: instance.password || PGSQL_DEFAULT_PASSWORD
                },
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${PGSQL_PORT}`]
                    : undefined
            });
        }

        const {
            State: {
                Running
            }
        } = await container.inspect();

        if(!Running) {
            await container.start();
        }

        console.info(`Started ${instance.name} at ${instance.containerName}`);
    }

    public async stop(instance: PgsqlInstance): Promise<void> {
        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: PgsqlInstance): Promise<void> {
        if(instance.isExternal) {
            return;
        }

        await this.dockerService.removeContainer(instance.containerName);

        switch(instance.storage) {
            case StorageType.VOLUME: {
                if(instance.volume !== instance.defaultVolume) {
                    console.info(`Deletion of custom volume "${instance.volume}" skipped.`);
                    break;
                }

                if(await this.dockerService.hasVolume(instance.volume)) {
                    await this.dockerService.rmVolume(instance.volume);
                }
                break;
            }

            case StorageType.FILESYSTEM: {
                this.dataFs.rm(this.getDataDir(instance), {
                    recursive: true,
                    force: true
                });
                break;
            }

            default:
                throw new Error(`Unknown storage type "${instance.storage}"`);
        }
    }

    public async connect(instance: PgsqlInstance, options: DbProviderContract.ConnectOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance);

        const exec = await container.exec({
            // Without -d psql opens the database named after the user, which the image creates.
            Cmd: ["psql", ...instance.auth, ...options.database ? ["-d", options.database] : []],
            Env: instance.authEnv,
            AttachStdin: true,
            AttachStdout: true,
            AttachStderr: true,
            Tty: this.stdinService.isTTY
        });

        const stream = await exec.start({
            hijack: true,
            stdin: true,
            Tty: this.stdinService.isTTY
        });

        await this.dockerService.attachStream(stream);
    }

    public async databases(instance: PgsqlInstance): Promise<string[]> {
        const output = await this.capture(instance, [
            "psql", ...instance.auth,
            "-At", "-d", PGSQL_MAINTENANCE_DB,
            "-c", "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname"
        ]);

        return output.split(/\r?\n/).filter(Boolean);
    }

    public async dump(instance: PgsqlInstance, options: DbProviderContract.DumpOptions = {}): Promise<void> {
        const database = options.database || await this.selectDatabase(instance);

        const code = await this.withContainer(instance, (container) => {
            return this.run(container, instance, ["pg_dump", ...instance.auth, "-d", database], {
                stdout: this.stdoutService.stream,
                stderr: this.stderrService.stream
            });
        });

        if(code !== 0) {
            throw new Error(`pg_dump failed with exit code ${code}`);
        }
    }

    public async backup(instance: PgsqlInstance, options: DbProviderContract.BackupOptions = {}): Promise<void> {
        const database = options.database || await this.selectDatabase(instance);

        let filename = options.filename;

        if(!filename) {
            const date = dateFormat(new Date(), "yyyy-MM-dd HH-mm");

            filename = await promptInput({
                message: "File name",
                required: true,
                suffix: ".sql",
                default: date
            });

            filename += ".sql";
        }

        const fs = this.backupService.fs,
              path = this.backupService.path(instance, database, filename);

        fs.mkdir(this.backupService.path(instance, database), {
            recursive: true
        });

        const file = fs.createWriteStream(path);

        let code = 1;

        try {
            code = await this.withContainer(instance, (container) => {
                return this.run(container, instance, [
                    "pg_dump", ...instance.auth,
                    "--if-exists", "--no-comments", "-c", "-d", database
                ], {
                    stdout: file,
                    stderr: this.stderrService.stream
                });
            });
        }
        finally {
            await new Promise<void>((resolve) => file.end(resolve));
        }

        if(code !== 0) {
            fs.rm(path, {force: true});

            throw new Error(`Backup failed with exit code ${code}`);
        }

        console.info("Backup created");
    }

    public async deleteBackup(instance: PgsqlInstance, options: DbProviderContract.DeleteBackupOptions = {}): Promise<void> {
        await this.backupService.delete(instance, options);
    }

    public async restore(instance: PgsqlInstance, options: DbProviderContract.RestoreOptions = {}): Promise<void> {
        const {database, filename} = await this.backupService.pick(instance, options);

        const code = await this.withContainer(instance, (container) => {
            return this.run(container, instance, [
                "psql", "--set", "ON_ERROR_STOP=on", ...instance.auth, "-d", database
            ], {
                stdin: this.backupService.fs.createReadStream(this.backupService.path(instance, database, filename)),
                stdout: discard(),
                stderr: this.stderrService.stream
            });
        });

        if(code !== 0) {
            throw new Error(`Restore failed with exit code ${code}`);
        }

        console.info("Restored");
    }

    public fromLegacy(config: unknown): DbProviderContract.Legacy {
        const {
            default: defaultName,
            admin,
            adminEmail,
            adminPassword,
            adminSkipPassword,
            services = []
        } = (config || {}) as PgsqlProvider.LegacyConfig;

        const instances = services.map((service) => this.fromLegacyService(service));

        const hasAdmin = [admin, adminEmail, adminPassword, adminSkipPassword].some((value) => value !== undefined);

        return {
            instances,
            ...defaultName && instances.some((instance) => instance.name === defaultName) ? {
                default: defaultName
            } : {},
            ...hasAdmin ? {
                admin: {
                    // The old plugin had the admin tool enabled unless it was switched off.
                    enabled: admin?.enabled ?? true,
                    email: admin?.email ?? adminEmail,
                    password: admin?.password ?? adminPassword,
                    skipPassword: admin?.skipPassword ?? adminSkipPassword
                }
            } : {}
        };
    }

    protected fromLegacyService(service: PgsqlProvider.LegacyService): PgsqlInstance {
        const {
            user,
            imageName,
            imageVersion,
            ...rest
        } = service;

        return new PgsqlInstance({
            ...rest,
            provider: this.type,
            username: user,
            image: rest.image || (imageName && imageVersion ? `${imageName}:${imageVersion}` : imageName) || PGSQL_LEGACY_IMAGE
        });
    }

    protected async selectDatabase(instance: PgsqlInstance): Promise<string> {
        return promptSelect({
            message: "Database:",
            required: true,
            options: await this.databases(instance)
        });
    }

    protected async getRunningContainer(instance: PgsqlInstance): Promise<ToolContainer> {
        const container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            throw new Error(`Instance "${instance.name}" is not started`);
        }

        return container;
    }

    protected async withContainer<T>(instance: PgsqlInstance, callback: (container: ToolContainer) => Promise<T>): Promise<T> {
        if(!instance.isExternal) {
            return callback(await this.getRunningContainer(instance));
        }

        const container = await this.dockerService.createContainer({
            name: instance.containerName,
            image: instance.image,
            tty: true,
            internal: true,
            cmd: ["sh"],
            networkMode: "host"
        });

        try {
            await container.start();

            return await callback(container);
        }
        finally {
            await container.stop().catch(() => undefined);
            await container.remove().catch(() => undefined);
        }
    }

    protected async capture(instance: PgsqlInstance, cmd: string[]): Promise<string> {
        return this.withContainer(instance, (container) => {
            return captureTool(container, {cmd, env: instance.authEnv});
        });
    }

    protected async run(container: ToolContainer, instance: PgsqlInstance, cmd: string[], io: ToolIO): Promise<number> {
        return runTool(container, {cmd, env: instance.authEnv}, io);
    }

    protected getDataDir(instance: PgsqlInstance): string {
        const valid = validateName(instance.dataDir);

        // The directory is removed recursively on destroy, so never build it from a name that could leave dataFs.
        if(valid !== true) {
            throw new Error(valid);
        }

        return instance.dataDir;
    }
}

export namespace PgsqlProvider {
    export type LegacyService = {
        name: string;
        user?: string;
        password?: string;
        host?: string;
        port?: string | number;
        image?: string;
        imageName?: string;
        imageVersion?: string;
        storage?: StorageType;
        volume?: string;
        containerPort?: number;
    };

    export type LegacyConfig = {
        default?: string;
        admin?: {
            enabled?: boolean;
            email?: string;
            password?: string;
            skipPassword?: boolean;
        };
        adminEmail?: string;
        adminPassword?: string;
        adminSkipPassword?: boolean;
        services?: LegacyService[];
    };
}
