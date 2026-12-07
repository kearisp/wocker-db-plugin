import {Injectable} from "@wocker/core";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProviderContract} from "../types/DbProviderContract";
import {
    ELASTIC_PORT,
    KIBANA_IMAGE,
    KIBANA_PORT,
    KIBANA_HOSTNAME,
    KIBANA_USERNAME,
    KIBANA_SETUP_ATTEMPTS,
    KIBANA_SETUP_DELAY
} from "../env";
import {SingleServerAdminService} from "./SingleServerAdminService";


@Injectable()
export class KibanaService extends SingleServerAdminService {
    public readonly tool: DbAdminTool = DbAdminTool.KIBANA;

    protected readonly title: string = "Kibana";
    protected readonly image: string = KIBANA_IMAGE;
    protected readonly port: string = KIBANA_PORT;
    protected readonly defaultHostname: string = KIBANA_HOSTNAME;

    protected containerEnv(server: DbProviderContract.AdminServer, hostname: string): Record<string, string> {
        return {
            SERVER_NAME: hostname,
            ELASTICSEARCH_HOSTS: `http://${server.host}:${server.port ?? ELASTIC_PORT}`,
            ...server.password ? {
                ELASTICSEARCH_USERNAME: KIBANA_USERNAME,
                ELASTICSEARCH_PASSWORD: server.password
            } : {}
        };
    }

    // Kibana can't use the "elastic" user, and another one can only be set up in a container that runs here.
    protected unusable(server: DbProviderContract.AdminServer): string | undefined {
        if(server.password && !server.container) {
            return `it needs a user other than "${server.username}", and that can only be set up for an instance that runs here`;
        }

        return undefined;
    }

    protected async prepare(server: DbProviderContract.AdminServer): Promise<string | undefined> {
        if(!server.password) {
            return undefined;
        }

        return await this.setupUser(server)
            ? undefined
            : `it did not take the password of "${KIBANA_USERNAME}" in time. Try again once it is up`;
    }

    /**
     * Elasticsearch takes a while to start, so the request is repeated until it is accepted.
     * The values are passed in the environment of the command, so nothing needs escaping.
     */
    protected async setupUser(server: DbProviderContract.AdminServer): Promise<boolean> {
        const container = await this.dockerService.getContainer(server.container as string);

        if(!container) {
            return false;
        }

        console.info(`Waiting for "${server.name}" to set up the user of Kibana...`);

        const exec = await container.exec({
            Cmd: [
                "sh", "-c",
                [
                    "i=0",
                    `while [ $i -lt ${KIBANA_SETUP_ATTEMPTS} ]`,
                    `do curl -sf -u "$ES_AUTH" -X POST -H 'Content-Type: application/json' -d "$ES_BODY" http://localhost:${ELASTIC_PORT}/_security/user/${KIBANA_USERNAME}/_password && exit 0`,
                    `sleep ${KIBANA_SETUP_DELAY}`,
                    "i=$((i+1))",
                    "done",
                    "exit 1"
                ].join("; ")
            ],
            Env: [
                `ES_AUTH=${server.username}:${server.password}`,
                `ES_BODY=${JSON.stringify({password: server.password})}`
            ],
            AttachStdout: true,
            AttachStderr: true
        });

        const stream = await exec.start({
            hijack: true,
            stdin: false
        });

        await new Promise<void>((resolve, reject) => {
            stream.on("end", resolve);
            stream.on("error", reject);
            stream.resume();
        });

        const {ExitCode} = await exec.inspect();

        return ExitCode === 0;
    }
}
