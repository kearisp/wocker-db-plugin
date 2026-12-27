import {
    Injectable,
    ProxyService,
    DockerService,
    Optional,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {promptInput} from "@wocker/prompts";
import {DbAdminTool} from "../types/DbAdminTool";
import {
    REDIS_PORT,
    REDIS_COMMANDER_IMAGE,
    REDIS_COMMANDER_PORT,
    REDIS_COMMANDER_HOSTNAME,
    REDIS_HOSTS_SEPARATORS
} from "../env";
import {AdminServerService} from "./AdminServerService";
import {DbAdminService} from "./DbAdminService";
import {DbConfigService} from "./DbConfigService";


@Injectable()
export class RedisCommanderService extends DbAdminService {
    public readonly tool: DbAdminTool = DbAdminTool.REDIS_COMMANDER;

    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly proxyService: ProxyService,
        protected readonly configService: DbConfigService,
        protected readonly adminServers: AdminServerService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout)
    ) {
        super();
    }

    public get settings(): {enabled: boolean; hostname: string} {
        const {
            enabled = false,
            hostname = REDIS_COMMANDER_HOSTNAME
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
                message: "Admin hostname",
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

        // The container is named after the hostname, so the one with the old name would be left behind.
        if(next.hostname !== current.hostname) {
            await this.dockerService.removeContainer(current.hostname);
        }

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

        await this.removeContainers(hostname);

        const hosts: string[] = [];

        for(const server of servers) {
            const fields = [server.name, server.host, server.password ?? ""];

            if(fields.some((field) => REDIS_HOSTS_SEPARATORS.test(field))) {
                this.stdoutService.write(`Redis Commander can't show "${server.name}": its name, host or password has a ":" or a ","\n`);
                continue;
            }

            hosts.push([
                server.name,
                server.host,
                server.port ?? REDIS_PORT,
                ...server.password ? [0, server.password] : []
            ].join(":"));
        }

        if(hosts.length === 0) {
            return;
        }

        await this.dockerService.pullImage(REDIS_COMMANDER_IMAGE);

        const container = await this.dockerService.createContainer({
            name: hostname,
            image: REDIS_COMMANDER_IMAGE,
            restart: "always",
            internal: true,
            env: {
                VIRTUAL_HOST: hostname,
                VIRTUAL_PORT: REDIS_COMMANDER_PORT,
                REDIS_HOSTS: hosts.join(",")
            }
        });

        const {
            State: {
                Running
            }
        } = await container.inspect();

        if(!Running) {
            await container.start();
            await this.proxyService.start();

            this.stdoutService.write(`Redis Commander started at http://${hostname}\n`);
        }
    }

    public async stop(): Promise<void> {
        await this.removeContainers(this.settings.hostname);
    }

    protected async removeContainers(hostname: string): Promise<void> {
        await this.dockerService.removeContainer(hostname);

        // With a custom domain the container of the old plugin would keep serving the same host next to this one.
        if(hostname !== REDIS_COMMANDER_HOSTNAME) {
            await this.dockerService.removeContainer(REDIS_COMMANDER_HOSTNAME);
        }
    }
}
