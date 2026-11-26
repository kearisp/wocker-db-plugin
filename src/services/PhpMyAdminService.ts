import {
    Injectable,
    ProxyService,
    DockerService,
    FileSystem,
    PluginConfigService
} from "@wocker/core";
import {promptInput} from "@wocker/prompts";
import Crypto from "crypto";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProviderContract} from "../types/DbProviderContract";
import {AdminServerService} from "./AdminServerService";
import {DbAdminService} from "./DbAdminService";
import {DbConfigService} from "./DbConfigService";
import {
    DATA_DIR,
    ADMIN_TYPE_LABEL,
    ADMIN_NAME_LABEL,
    ADMIN_HASH_LABEL,
    ADMIN_TYPE,
    PHPMYADMIN_IMAGE,
    PHPMYADMIN_HOSTNAME,
    PHPMYADMIN_DIR,
    PHPMYADMIN_CONFIG,
    PHPMYADMIN_CONFIG_TEMPLATE,
    PHPMYADMIN_SAVE_DIR,
    PHPMYADMIN_UPLOAD_DIR,
    PHPMYADMIN_CONTAINER_CONFIG,
    PHPMYADMIN_CONTAINER_SAVE_DIR,
    PHPMYADMIN_CONTAINER_UPLOAD_DIR
} from "../env";


/**
 * One phpMyAdmin for every provider that declares it as its admin tool, so databases of several types
 * can be browsed in the same place. It does not belong to any provider.
 */
@Injectable()
export class PhpMyAdminService extends DbAdminService {
    public readonly tool: DbAdminTool = DbAdminTool.PHPMYADMIN;

    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly proxyService: ProxyService,
        protected readonly pluginConfigService: PluginConfigService,
        protected readonly configService: DbConfigService,
        protected readonly adminServers: AdminServerService
    ) {
        super();
    }

    public get settings(): {enabled: boolean; hostname: string} {
        const {
            enabled = false,
            hostname = PHPMYADMIN_HOSTNAME
        } = this.configService.config.getAdmin(this.tool);

        return {enabled, hostname};
    }

    protected get fs(): FileSystem {
        return this.pluginConfigService.fs.cd(PHPMYADMIN_DIR);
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

        if(servers.length === 0) {
            await this.dockerService.removeContainer(hostname);
            return;
        }

        const fs = this.fs;

        fs.mkdir("", {recursive: true});
        fs.mkdir(PHPMYADMIN_SAVE_DIR, {recursive: true});
        fs.mkdir(PHPMYADMIN_UPLOAD_DIR, {recursive: true});
        // phpMyAdmin reads the config on every request and the file is rewritten in place, so a running container
        // picks up the new list of servers without a restart.
        fs.writeFile(PHPMYADMIN_CONFIG, this.serversConfig(servers));

        const env = {
            VIRTUAL_HOST: hostname,
            VIRTUAL_PORT: "80"
        };
        const volumes = [
            `${fs.path(PHPMYADMIN_CONFIG)}:${PHPMYADMIN_CONTAINER_CONFIG}`,
            `${fs.path(PHPMYADMIN_SAVE_DIR)}:${PHPMYADMIN_CONTAINER_SAVE_DIR}`,
            `${fs.path(PHPMYADMIN_UPLOAD_DIR)}:${PHPMYADMIN_CONTAINER_UPLOAD_DIR}`
        ];
        const hash = this.hash({env, volumes});

        const existing = await this.dockerService.getContainer(hostname);

        if(existing) {
            const {Config, State} = await existing.inspect();

            // A container made otherwise (another image, the mounts of the old mariadb plugin) is replaced.
            if(Config?.Labels?.[ADMIN_HASH_LABEL] === hash) {
                if(!State.Running) {
                    await existing.start();
                    await this.proxyService.start();
                }

                return;
            }

            await this.dockerService.removeContainer(hostname);
        }

        await this.dockerService.pullImage(PHPMYADMIN_IMAGE);

        const container = await this.dockerService.createContainer({
            name: hostname,
            image: PHPMYADMIN_IMAGE,
            restart: "always",
            internal: true,
            labels: {
                [ADMIN_TYPE_LABEL]: ADMIN_TYPE,
                [ADMIN_NAME_LABEL]: this.tool,
                [ADMIN_HASH_LABEL]: hash
            },
            env,
            volumes
        });

        await container.start();

        // The web server runs as www-data, and the save directory comes from the host with its owner.
        await this.dockerService.exec(hostname, ["chmod", "-R", "a+rwX", PHPMYADMIN_CONTAINER_SAVE_DIR]);

        await this.proxyService.start();

        console.info(`phpMyAdmin started at http://${hostname}`);
    }

    public async stop(): Promise<void> {
        await this.dockerService.removeContainer(this.settings.hostname);
    }

    protected serversConfig(servers: DbProviderContract.AdminServer[]): string {
        const template = new FileSystem(DATA_DIR).readFile(PHPMYADMIN_CONFIG_TEMPLATE);

        return template.toString() + servers.map((server, index) => {
            const res = [
                index !== 0 ? `$i++;` : "",
                `$cfg['Servers'][$i]['host'] = '${this.escapePhp(server.host)}';`
            ];

            if(server.username && server.password) {
                res.push(`$cfg['Servers'][$i]['auth_type'] = 'config';`);
                res.push(`$cfg['Servers'][$i]['user'] = '${this.escapePhp(server.username)}';`);
                res.push(`$cfg['Servers'][$i]['password'] = '${this.escapePhp(server.password)}';`);
            }
            else if(server.username) {
                res.push(`$cfg['Servers'][$i]['auth_type'] = 'cookie';`);
                res.push(`$cfg['Servers'][$i]['user'] = '${this.escapePhp(server.username)}';`);
            }

            return res.join("\n");
        }).join("\n");
    }

    protected hash(spec: {env: Record<string, string>; volumes: string[]}): string {
        return Crypto.createHash("sha1")
            .update(JSON.stringify({image: PHPMYADMIN_IMAGE, ...spec}))
            .digest("hex");
    }

    protected escapePhp(value: string): string {
        return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    }
}
