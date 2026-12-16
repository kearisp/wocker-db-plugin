import {
    DockerService,
    Injectable,
    Optional,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {DbInstance} from "../makes/DbInstance";
import {ElasticInstance} from "../makes/ElasticInstance";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {askContainerPort} from "../prompts";
import {
    ELASTIC_PORT,
    ELASTIC_DATA_PATH,
    ELASTIC_JAVA_OPTS,
    ELASTIC_USERNAME
} from "../env";


/**
 * It does not migrate the old elastic plugin: that one never left beta, so it has no legacyPlugin.
 */
@Injectable()
export class ElasticProvider extends DbProviderContract<ElasticInstance> {
    public readonly type: DbProvider = DbProvider.ELASTIC;
    public readonly adminTool: DbAdminTool = DbAdminTool.KIBANA;

    public constructor(
        protected readonly dockerService: DockerService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout)
    ) {
        super();
    }

    public make(params: DbInstance.Params): ElasticInstance {
        return new ElasticInstance(params as ElasticInstance.Params);
    }

    public adminServer(instance: ElasticInstance): DbProviderContract.AdminServer {
        return {
            name: instance.name,
            host: instance.host || instance.containerName,
            port: instance.isExternal && instance.port ? instance.port : ELASTIC_PORT,
            username: instance.hasAuth ? ELASTIC_USERNAME : undefined,
            password: instance.password,
            container: instance.isExternal ? undefined : instance.containerName
        };
    }

    public async create(params: DbProviderContract.CreateParams): Promise<ElasticInstance> {
        const {
            name,
            host,
            port,
            username,
            password,
            storage,
            image,
            volume,
            containerPort
        } = params;

        this.checkStorage(storage);

        if(username && username !== ELASTIC_USERNAME) {
            throw new Error(`Only the built-in "${ELASTIC_USERNAME}" user can be set up here, --password is its password`);
        }

        const props: ElasticInstance.Params = {
            name,
            provider: this.type,
            host,
            port,
            password,
            image,
            volume,
            containerPort
        };

        if(!props.host && !props.containerPort) {
            props.containerPort = await askContainerPort(ELASTIC_PORT);
        }

        return new ElasticInstance(props);
    }

    public async upgrade(instance: ElasticInstance, params: DbProviderContract.UpgradeParams): Promise<ElasticInstance> {
        this.checkStorage(params.storage);

        if(params.volume) {
            instance.volume = params.volume;
        }

        if(params.image) {
            instance.image = params.image;
        }

        if(params.containerPort) {
            instance.containerPort = params.containerPort;
        }

        if(params.password) {
            instance.password = params.password;
        }

        return instance;
    }

    public async start(instance: ElasticInstance, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        this.checkStorage(instance.storage);

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            if(!await this.dockerService.hasVolume(instance.volume)) {
                await this.dockerService.createVolume(instance.volume);
            }

            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                labels: instance.labels,
                restart: "always",
                ulimits: {
                    memlock: {
                        hard: -1,
                        soft: -1
                    }
                },
                env: {
                    "node.name": "elasticsearch",
                    "cluster.name": "elasticsearch",
                    "discovery.type": "single-node",
                    "bootstrap.memory_lock": "false",
                    ES_JAVA_OPTS: ELASTIC_JAVA_OPTS,
                    "xpack.security.enabled": instance.hasAuth ? "true" : "false",
                    ...instance.hasAuth ? {
                        "xpack.security.http.ssl.enabled": "false",
                        ELASTIC_PASSWORD: instance.password as string
                    } : {}
                },
                volumes: [
                    `${instance.volume}:${ELASTIC_DATA_PATH}`
                ],
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${ELASTIC_PORT}`]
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

            this.stdoutService.write(`Started ${instance.name} at ${instance.containerName}\n`);
        }
    }

    public async stop(instance: ElasticInstance): Promise<void> {
        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: ElasticInstance): Promise<void> {
        if(instance.isExternal) {
            return;
        }

        await this.dockerService.removeContainer(instance.containerName);

        if(instance.volume !== instance.defaultVolume) {
            this.stdoutService.write(`Deletion of custom volume "${instance.volume}" skipped.\n`);
            return;
        }

        if(await this.dockerService.hasVolume(instance.volume)) {
            await this.dockerService.rmVolume(instance.volume);
        }
    }

    public async connect(): Promise<void> {
        return this.unsupported("a client");
    }

    protected checkStorage(storage?: StorageType): void {
        if(storage && storage !== StorageType.VOLUME) {
            throw new Error(`Elasticsearch stores its data in a volume only, not in "${storage}"`);
        }
    }
}
