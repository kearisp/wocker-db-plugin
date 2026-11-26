import {
    AppFileSystemService,
    DockerService,
    FileSystem,
    Injectable,
    Optional,
    ReadStreamService,
    StdinService
} from "@wocker/core";
import Path from "path";
import {DbInstance} from "../makes/DbInstance";
import {RedisInstance} from "../makes/RedisInstance";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {askContainerPort, askStorage} from "../prompts";
import {validateName} from "../utils/validateName";
import {
    PLUGINS_DIR,
    REDIS_PORT,
    REDIS_DATA_PATH,
    REDIS_DATABASE_PATTERN,
    REDIS_COMMANDER_HOSTNAME
} from "../env";


type DockerContainer = NonNullable<Awaited<ReturnType<DockerService["getContainer"]>>>;

@Injectable()
export class RedisProvider extends DbProviderContract<RedisInstance> {
    public readonly type: DbProvider = DbProvider.REDIS;
    public readonly legacyPlugin: string = "redis";
    public readonly adminTool: DbAdminTool = DbAdminTool.REDIS_COMMANDER;

    public constructor(
        protected readonly appFs: AppFileSystemService,
        protected readonly dockerService: DockerService,
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin)
    ) {
        super();
    }

    // Unlike the other old plugins, the redis one kept the data of an instance in its own directory,
    // <data dir>/plugins/redis/<instance>, and migrated instances must find it there.
    protected get dataFs(): FileSystem {
        return this.appFs.cd(Path.join(PLUGINS_DIR, this.legacyPlugin));
    }

    public make(params: DbInstance.Params): RedisInstance {
        return new RedisInstance(params as RedisInstance.Params);
    }

    public adminServer(instance: RedisInstance): DbProviderContract.AdminServer {
        return {
            name: instance.name,
            host: instance.host || instance.containerName,
            port: instance.isExternal && instance.port ? instance.port : REDIS_PORT,
            password: instance.password
        };
    }

    public async create(params: DbProviderContract.CreateParams): Promise<RedisInstance> {
        const {
            name,
            host,
            port,
            password,
            storage,
            image,
            volume,
            containerPort
        } = params;

        // Redis has no users (the old plugin only had a password), so the user name and the root password are not kept.
        const props: RedisInstance.Params = {
            name,
            provider: this.type,
            host,
            port,
            password,
            storage,
            image,
            volume,
            containerPort
        };

        if(!props.host) {
            if(!props.storage || !Object.values(StorageType).includes(props.storage)) {
                props.storage = await askStorage();
            }

            if(!props.containerPort) {
                props.containerPort = await askContainerPort(REDIS_PORT);
            }
        }

        return new RedisInstance(props);
    }

    public async upgrade(instance: RedisInstance, params: DbProviderContract.UpgradeParams): Promise<RedisInstance> {
        if(params.storage) {
            if(!Object.values(StorageType).includes(params.storage)) {
                throw new Error("Invalid storage type");
            }

            // The volume setting names the volume or the directory of the storage it was set for.
            if(params.storage !== instance.storage) {
                instance.volume = undefined;
            }

            instance.storage = params.storage;
        }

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

    public async start(instance: RedisInstance, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        const dir = this.getDataDir(instance);

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            await this.dockerService.pullImage(instance.image);

            const volumes: string[] = [];

            switch(instance.storage) {
                case StorageType.VOLUME: {
                    if(!await this.dockerService.hasVolume(instance.volume)) {
                        await this.dockerService.createVolume(instance.volume);
                    }

                    volumes.push(`${instance.volume}:${REDIS_DATA_PATH}`);
                    break;
                }

                case StorageType.FILESYSTEM:
                default: {
                    this.dataFs.mkdir(dir, {
                        recursive: true
                    });

                    volumes.push(`${this.dataFs.path(dir)}:${REDIS_DATA_PATH}`);
                    break;
                }
            }

            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                labels: instance.labels,
                restart: "always",
                internal: true,
                volumes,
                cmd: instance.password
                    ? ["redis-server", "--requirepass", instance.password]
                    : undefined,
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${REDIS_PORT}`]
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

            console.info(`Started ${instance.name} at ${instance.containerName}`);
        }
    }

    public async stop(instance: RedisInstance): Promise<void> {
        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: RedisInstance): Promise<void> {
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

            case StorageType.FILESYSTEM:
            default: {
                this.dataFs.rm(this.getDataDir(instance), {
                    recursive: true,
                    force: true
                });
                break;
            }
        }
    }

    /** Redis databases are numbered, so the database is the number that redis-cli selects with -n */
    public async connect(instance: RedisInstance, options: DbProviderContract.ConnectOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external, connect to ${instance.host}:${instance.port ?? REDIS_PORT} with a Redis client`);
        }

        const database = options.database === undefined ? undefined : `${options.database}`;

        if(database !== undefined && !REDIS_DATABASE_PATTERN.test(database)) {
            throw new Error(`Invalid database "${database}": a Redis database is a number`);
        }

        const container = await this.getRunningContainer(instance);

        const exec = await container.exec({
            Cmd: ["redis-cli", ...database !== undefined ? ["-n", database] : []],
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

    public fromLegacy(config: unknown): DbProviderContract.Legacy {
        const {
            default: defaultName,
            defaultService,
            adminDomain,
            admin,
            services = []
        } = (config || {}) as RedisProvider.LegacyConfig;

        const instances = services.map((service) => this.fromLegacyService(service)),
              defaultInstance = defaultName || defaultService;

        return {
            instances,
            ...defaultInstance && instances.some((instance) => instance.name === defaultInstance) ? {
                default: defaultInstance
            } : {},
            ...admin || adminDomain ? {
                admin: {
                    // The old plugin had the admin tool enabled unless it was switched off.
                    enabled: admin?.enabled ?? true,
                    hostname: admin?.domain || adminDomain || REDIS_COMMANDER_HOSTNAME
                }
            } : {}
        };
    }

    protected fromLegacyService(service: RedisProvider.LegacyService): RedisInstance {
        const {
            imageName,
            imageVersion,
            ...rest
        } = service;

        return new RedisInstance({
            ...rest,
            provider: this.type,
            image: rest.image || (imageName && imageVersion ? `${imageName}:${imageVersion}` : imageName)
        });
    }

    protected async getRunningContainer(instance: RedisInstance): Promise<DockerContainer> {
        const container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            throw new Error(`Instance "${instance.name}" is not started`);
        }

        return container;
    }

    protected getDataDir(instance: RedisInstance): string {
        const valid = validateName(instance.dataDir);

        // The directory is removed recursively on destroy, so never build it from a name that could leave dataFs.
        if(valid !== true) {
            throw new Error(valid);
        }

        return instance.dataDir;
    }
}

export namespace RedisProvider {
    export type LegacyService = {
        name: string;
        host?: string;
        image?: string;
        imageName?: string;
        imageVersion?: string;
        storage?: StorageType;
        volume?: string;
        containerPort?: number;
        password?: string;
    };

    export type LegacyConfig = {
        default?: string;
        defaultService?: string;
        adminDomain?: string;
        admin?: {
            enabled?: boolean;
            domain?: string;
        };
        services?: LegacyService[];
    };
}
