import {
    Injectable,
    ProxyService,
    DockerService,
    FileSystem,
    Optional,
    PluginConfigService,
    ReadStreamService,
    StdinService,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {promptConfirm, promptInput} from "@wocker/prompts";
import {DbAdminTool} from "../types/DbAdminTool";
import {escapePgpass, shellQuote} from "../utils/escape";
import {
    PGSQL_PORT,
    PGSQL_MAINTENANCE_DB,
    PGADMIN_IMAGE,
    PGADMIN_HOSTNAME,
    PGADMIN_DIR,
    PGADMIN_SERVERS_FILE,
    PGADMIN_VOLUME,
    PGADMIN_PASSWORDS_DIR,
    PGADMIN_DEFAULT_EMAIL,
    PGADMIN_DEFAULT_PASSWORD
} from "../env";
import {AdminServerService} from "./AdminServerService";
import {DbAdminService} from "./DbAdminService";
import {DbConfigService} from "./DbConfigService";


@Injectable()
export class PgAdminService extends DbAdminService {
    public readonly tool: DbAdminTool = DbAdminTool.PGADMIN;

    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly proxyService: ProxyService,
        protected readonly pluginConfigService: PluginConfigService,
        protected readonly configService: DbConfigService,
        protected readonly adminServers: AdminServerService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin)
    ) {
        super();
    }

    public get settings(): PgAdminService.Settings {
        const {
            enabled = false,
            hostname = PGADMIN_HOSTNAME,
            email,
            password,
            skipPassword = false
        } = this.configService.config.getAdmin(this.tool);

        return {enabled, hostname, email, password, skipPassword};
    }

    protected get fs(): FileSystem {
        return this.pluginConfigService.fs.cd(PGADMIN_DIR);
    }

    public async configure(params: DbAdminService.ConfigureParams = {}): Promise<void> {
        const {enable, disable} = params;

        if(enable && disable) {
            throw new Error("Pass either --enable or --disable");
        }

        const current = this.settings;

        const interactive = this.stdinService.isTTY &&Object.values(params).every((value) => value === undefined);

        let enabled = enable ? true : disable ? false : current.enabled;

        if(interactive) {
            enabled = await promptConfirm({
                message: "Enable admin?",
                default: current.enabled
            });
        }

        let email = params.login ?? current.email,
            password = params.password ?? current.password,
            skipPassword = params.skipPassword ?? current.skipPassword;

        if(interactive && enabled) {
            email = await promptInput({
                message: "Email",
                type: "text",
                default: current.email || PGADMIN_DEFAULT_EMAIL
            });

            password = await promptInput({
                message: "Password",
                type: "text",
                default: current.password || PGADMIN_DEFAULT_PASSWORD
            });

            skipPassword = await promptConfirm({
                message: "Skip password",
                default: current.skipPassword
            });
        }

        const hostname = params.hostname || current.hostname;

        this.configService.config.setAdmin(this.tool, {
            enabled,
            hostname,
            email,
            password,
            skipPassword
        });
        this.configService.config.save();

        // The container is named after the hostname, so the one with the old name would be left behind.
        if(hostname !== current.hostname) {
            await this.dockerService.removeContainer(current.hostname);
        }

        if(enabled) {
            await this.start();
        }
        else {
            await this.stop();
        }
    }

    public async start(): Promise<void> {
        const {enabled, hostname, email, password, skipPassword} = this.settings;

        if(!enabled) {
            return;
        }

        if(!email || !password) {
            this.stdoutService.write("Can't start admin credentials missed\n");
            return;
        }

        const servers = await this.adminServers.list(this.tool);

        await this.dockerService.removeContainer(hostname);

        if(servers.length === 0) {
            return;
        }

        const fs = this.fs;

        fs.mkdir("", {recursive: true});
        fs.writeJSON(PGADMIN_SERVERS_FILE, {
            Servers: servers.reduce((res, server, index) => {
                return {
                    ...res,
                    [`${index}`]: {
                        Group: "Servers",
                        Name: server.name,
                        Host: server.host,
                        Port: server.port ?? PGSQL_PORT,
                        MaintenanceDB: PGSQL_MAINTENANCE_DB,
                        Username: server.username,
                        PassFile: `${PGADMIN_PASSWORDS_DIR}/${server.name}.pgpass`,
                        SSLMode: "prefer"
                    }
                };
            }, {})
        });

        const passFiles = servers.map((server) => {
            const line = [
                server.host,
                server.port ?? PGSQL_PORT,
                PGSQL_MAINTENANCE_DB,
                server.username || "",
                server.password || ""
            ].map((field) => escapePgpass(`${field}`)).join(":");

            // printf, not echo: whether echo reads a backslash as an escape depends on the shell.
            return `printf '%s\\n' ${shellQuote(line)} > ${PGADMIN_PASSWORDS_DIR}/${server.name}.pgpass`;
        });

        const container = await this.dockerService.createContainer({
            name: hostname,
            image: PGADMIN_IMAGE,
            user: "root:root",
            restart: "always",
            internal: true,
            entrypoint: [
                "/bin/sh", "-c",
                [
                    `mkdir -p ${PGADMIN_PASSWORDS_DIR}`,
                    ...passFiles,
                    `chmod -R 600 ${PGADMIN_PASSWORDS_DIR}/`,
                    `chown -R root:root ${PGADMIN_PASSWORDS_DIR}`,
                    "/entrypoint.sh"
                ].join(";") + ";"
            ],
            volumes: [
                `${PGADMIN_VOLUME}:/var/lib/pgadmin`,
                `${fs.path(PGADMIN_SERVERS_FILE)}:/pgadmin4/servers.json`
            ],
            env: {
                VIRTUAL_HOST: hostname,
                PGADMIN_DEFAULT_EMAIL: email,
                PGADMIN_DEFAULT_PASSWORD: password,
                ...skipPassword ? {
                    PGADMIN_CONFIG_SERVER_MODE: "False",
                    PGADMIN_CONFIG_MASTER_PASSWORD_REQUIRED: "False"
                } : {}
            }
        });

        const {
            State: {
                Running
            }
        } = await container.inspect();

        if(!Running) {
            await container.start();

            try {
                await this.proxyService.start();
            }
            catch {}
        }

        this.stdoutService.write(`Admin started at ${hostname}\n`);

        if(!skipPassword) {
            this.stdoutService.write(`Login: ${email}\n`);
            this.stdoutService.write("Password: ****\n");
        }
        else {
            this.stdoutService.write("Password skipped\n");
        }
    }

    public async stop(): Promise<void> {
        await this.dockerService.removeContainer(this.settings.hostname);
    }
}

export namespace PgAdminService {
    export type Settings = {
        enabled: boolean;
        hostname: string;
        email?: string;
        password?: string;
        skipPassword: boolean;
    };
}
