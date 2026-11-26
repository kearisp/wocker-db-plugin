import {
    Injectable,
    ProxyService,
    DockerService
} from "@wocker/core";
import {promptInput} from "@wocker/prompts";
import Crypto from "crypto";
import {DbProviderContract} from "../types/DbProviderContract";
import {
    ADMIN_NAME_PLACEHOLDER,
    ADMIN_TYPE_LABEL,
    ADMIN_NAME_LABEL,
    ADMIN_HASH_LABEL,
    ADMIN_TYPE
} from "../env";
import {AdminServerService} from "./AdminServerService";
import {DbAdminService} from "./DbAdminService";
import {DbConfigService} from "./DbConfigService";


/**
 * It is decorated: TypeScript only emits the constructor parameter types for a decorated class, and the
 * tools below inherit this constructor.
 */
@Injectable()
export abstract class SingleServerAdminService extends DbAdminService {
    protected abstract readonly title: string;
    protected abstract readonly image: string;
    protected abstract readonly port: string;
    protected abstract readonly defaultHostname: string;

    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly proxyService: ProxyService,
        protected readonly configService: DbConfigService,
        protected readonly adminServers: AdminServerService
    ) {
        super();
    }

    protected abstract containerEnv(server: DbProviderContract.AdminServer, hostname: string): Record<string, string>;

    /** Why the tool can't show the server, if it can't */
    protected unusable(_server: DbProviderContract.AdminServer): string | undefined {
        return undefined;
    }

    /** Gets the server ready for the tool. Returns why it could not be done, if it could not */
    protected async prepare(_server: DbProviderContract.AdminServer): Promise<string | undefined> {
        return undefined;
    }

    public get settings(): {enabled: boolean; hostname: string} {
        const {
            enabled = false,
            hostname = this.defaultHostname
        } = this.configService.config.getAdmin(this.tool);

        return {enabled, hostname};
    }

    public async configure(params: DbAdminService.ConfigureParams = {}): Promise<void> {
        const {enable, disable} = params;

        if(enable && disable) {
            throw new Error("Pass either --enable or --disable");
        }

        const current = this.settings;

        let hostname = params.hostname;

        if(!hostname && !enable && !disable) {
            hostname = await promptInput({
                message: `Admin hostname (${ADMIN_NAME_PLACEHOLDER} is replaced with the name of the instance)`,
                required: true,
                default: current.hostname
            });
        }

        const next = {
            enabled: enable ? true : disable ? false : current.enabled,
            hostname: hostname || current.hostname
        };

        this.configService.config.setAdmin(this.tool, next);
        this.configService.config.save();

        // Starting or stopping rebuilds all the containers, so the ones with the old hostname do not stay.
        if(next.enabled) {
            await this.start();
        }
        else {
            await this.stop();
        }
    }

    public async start(): Promise<void> {
        const {enabled, hostname} = this.settings;

        if(!enabled) {
            return;
        }

        const servers = await this.adminServers.list(this.tool);

        const usable = servers.filter((server) => {
            const reason = this.unusable(server);

            if(reason) {
                console.info(`${this.title} can't show "${server.name}": ${reason}`);
            }

            return !reason;
        });

        const perInstance = hostname.includes(ADMIN_NAME_PLACEHOLDER),
              targets = perInstance ? usable : usable.slice(0, 1);

        if(targets.length < usable.length) {
            console.info(
                `${this.title} shows "${targets[0].name}" only: the hostname has no ${ADMIN_NAME_PLACEHOLDER}, so there is one container. `
                + `Not shown: ${usable.slice(1).map((server) => server.name).join(", ")}`
            );
        }

        const wanted = targets.map((server) => {
            const name = hostname.split(ADMIN_NAME_PLACEHOLDER).join(server.name),
                  env = {
                      VIRTUAL_HOST: name,
                      VIRTUAL_PORT: this.port,
                      ...this.containerEnv(server, name)
                  };

            return {server, name, env, hash: this.hash(env)};
        });

        // The containers of the instances that were stopped or destroyed since go, and so do the ones that are
        // out of date. A container that runs the way it has to is left alone: a Kibana takes a while to start.
        const kept = await this.removeContainers(new Map(wanted.map(({name, hash}) => [name, hash])));

        let pulled = false,
            started = false;

        for(const {server, name, env, hash} of wanted) {
            if(kept.has(name)) {
                continue;
            }

            const reason = await this.prepare(server);

            if(reason) {
                console.info(`${this.title} is not started for "${server.name}": ${reason}`);
                continue;
            }

            if(!pulled) {
                await this.dockerService.pullImage(this.image);

                pulled = true;
            }

            const container = await this.dockerService.createContainer({
                name,
                image: this.image,
                restart: "always",
                internal: true,
                labels: {
                    [ADMIN_TYPE_LABEL]: ADMIN_TYPE,
                    [ADMIN_NAME_LABEL]: this.tool,
                    [ADMIN_HASH_LABEL]: hash
                },
                env
            });

            const {
                State: {
                    Running
                }
            } = await container.inspect();

            if(!Running) {
                await container.start();

                started = true;

                console.info(`${this.title} started at http://${name}`);
            }
        }

        if(started) {
            await this.proxyService.start();
        }
    }

    public async stop(): Promise<void> {
        await this.removeContainers();
    }

    /**
     * Removes the containers of this tool, however many there are and whatever hostnames they have, except the ones
     * that are running and were made from what the hash says for their name. Returns the names of those.
     */
    protected async removeContainers(keep: Map<string, string> = new Map()): Promise<Set<string>> {
        const containers = await this.dockerService.listContainer({
            all: true,
            label: {
                [ADMIN_TYPE_LABEL]: ADMIN_TYPE,
                [ADMIN_NAME_LABEL]: this.tool
            }
        });

        const kept = new Set<string>();

        for(const {Names, Labels, State} of containers) {
            for(const containerName of Names) {
                const name = containerName.replace(/^\//, "");

                if(State === "running" && keep.has(name) && keep.get(name) === Labels?.[ADMIN_HASH_LABEL]) {
                    kept.add(name);
                    continue;
                }

                await this.dockerService.removeContainer(name);
            }
        }

        return kept;
    }

    protected hash(env: Record<string, string>): string {
        return Crypto.createHash("sha1")
            .update(JSON.stringify({image: this.image, env}))
            .digest("hex");
    }
}
