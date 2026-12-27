import {
    DockerService,
    Injectable,
    Optional,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {DbInstance} from "../makes/DbInstance";
import {MemcachedInstance} from "../makes/MemcachedInstance";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {askContainerPort} from "../prompts";
import {MEMCACHED_PORT, MEMCACHED_LEGACY_IMAGE} from "../env";


@Injectable()
export class MemcachedProvider extends DbProviderContract<MemcachedInstance> {
    public readonly type: DbProvider = DbProvider.MEMCACHED;
    public readonly legacyPlugin: string = "memcached";

    public constructor(
        protected readonly dockerService: DockerService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout)
    ) {
        super();
    }

    public make(params: DbInstance.Params): MemcachedInstance {
        return new MemcachedInstance(params);
    }

    public async create(params: DbProviderContract.CreateParams): Promise<MemcachedInstance> {
        const {
            name,
            host,
            port,
            username,
            password,
            rootPassword,
            storage,
            image,
            volume,
            containerPort
        } = params;

        if(host || port) {
            throw new Error("Memcached has no external instances, it runs in a container here");
        }

        if(username || password || rootPassword) {
            throw new Error("Memcached has no users and no passwords");
        }

        this.checkStorage(storage, volume);

        const props: DbInstance.Params = {
            name,
            provider: this.type,
            image,
            containerPort
        };

        if(!props.containerPort) {
            props.containerPort = await askContainerPort(MEMCACHED_PORT);
        }

        return new MemcachedInstance(props);
    }

    public async upgrade(instance: MemcachedInstance, params: DbProviderContract.UpgradeParams): Promise<MemcachedInstance> {
        if(params.password) {
            throw new Error("Memcached has no users and no passwords");
        }

        this.checkStorage(params.storage, params.volume);

        if(params.image) {
            instance.image = params.image;
        }

        if(params.containerPort) {
            instance.containerPort = params.containerPort;
        }

        return instance;
    }

    public async start(instance: MemcachedInstance, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                labels: instance.labels,
                restart: "always",
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${MEMCACHED_PORT}`]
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

    public async stop(instance: MemcachedInstance): Promise<void> {
        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: MemcachedInstance): Promise<void> {
        if(instance.isExternal) {
            return;
        }

        await this.dockerService.removeContainer(instance.containerName);
    }

    public async connect(): Promise<void> {
        return this.unsupported("a client");
    }

    public fromLegacy(config: unknown): DbProviderContract.Legacy {
        const {
            default: defaultName,
            services = []
        } = (config || {}) as MemcachedProvider.LegacyConfig;

        const instances = services.map((service) => this.fromLegacyService(service));

        return {
            instances,
            ...defaultName && instances.some((instance) => instance.name === defaultName) ? {
                default: defaultName
            } : {}
        };
    }

    protected fromLegacyService(service: MemcachedProvider.LegacyService): MemcachedInstance {
        const {
            imageName,
            imageVersion,
            ...rest
        } = service;

        return new MemcachedInstance({
            ...rest,
            provider: this.type,
            image: rest.image || (imageName && imageVersion ? `${imageName}:${imageVersion}` : imageName) || MEMCACHED_LEGACY_IMAGE
        });
    }

    protected checkStorage(storage?: string, volume?: string): void {
        if(storage || volume) {
            throw new Error("Memcached keeps its data in memory, so there is no storage to choose");
        }
    }
}

export namespace MemcachedProvider {
    export type LegacyService = {
        name: string;
        image?: string;
        imageName?: string;
        imageVersion?: string;
    };

    export type LegacyConfig = {
        default?: string;
        services?: LegacyService[];
    };
}
