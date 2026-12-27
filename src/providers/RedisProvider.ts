import {
    AppFileSystemService,
    DockerService,
    Injectable,
    Optional,
    ReadStreamService,
    StdinService,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {FileSystem} from "@wocker/helpers";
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
    DB_DIR,
    PLUGINS_DIR,
    REDIS_PORT,
    REDIS_DATA_PATH,
    REDIS_DATABASE_PATTERN,
    REDIS_MIGRATION_MARKER,
    REDIS_MIGRATION_SCRIPT,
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
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin)
    ) {
        super();
    }

    protected get dataFs(): FileSystem {
        return this.appFs.cd(Path.join(DB_DIR, this.type));
    }

    protected get oldDataFs(): FileSystem {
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
                    const dir = this.getDataDir(instance);

                    if(this.hasOldData(dir)) {
                        await this.migrateData(instance, dir);
                    }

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

            this.stdoutService.write(`Started ${instance.name} at ${instance.containerName}\n`);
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
                    this.stdoutService.write(`Deletion of custom volume "${instance.volume}" skipped.\n`);
                    break;
                }

                if(await this.dockerService.hasVolume(instance.volume)) {
                    await this.dockerService.rmVolume(instance.volume);
                }
                break;
            }

            case StorageType.FILESYSTEM:
            default: {
                const dir = this.getDataDir(instance);

                if(this.hasOldData(dir)) {
                    this.oldDataFs.rm(dir, {
                        recursive: true,
                        force: true
                    });
                }

                this.dataFs.rm(dir, {
                    recursive: true,
                    force: true
                });
                break;
            }
        }
    }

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

    // The old location also has config.json of the old plugin, so a file is not a data directory.
    protected hasOldData(dir: string): boolean {
        return this.oldDataFs.exists(dir) && this.oldDataFs.stat(dir).isDirectory();
    }

    protected async migrateData(instance: RedisInstance, dir: string): Promise<void> {
        const oldPath = this.oldDataFs.path(dir),
              newPath = this.dataFs.path(dir),
              containerName = `redis-${dir}-migration.ws`;

        if(this.dataFs.exists(dir)) {
            const files = this.dataFs.readdir(dir);

            if(this.oldDataFs.readdir(dir).length > 0 && files.length > 0 && !files.includes(REDIS_MIGRATION_MARKER)) {
                throw new Error(`Can't move data of "${instance.name}" from ${oldPath}: ${newPath} is not empty`);
            }
        }

        // Redis writes its dump on shutdown, so it has to be stopped before the data is moved.
        await this.dockerService.removeContainer(instance.containerName);

        if(await this.dockerService.getContainer(instance.containerName)) {
            throw new Error(`Can't move data of "${instance.name}": failed to remove container ${instance.containerName}`);
        }

        if(this.oldDataFs.readdir(dir).length > 0) {
            this.stdoutService.write(`Moving data of "${instance.name}" from ${oldPath} to ${newPath}\n`);

            this.dataFs.mkdir(dir, {
                recursive: true
            });

            await this.dockerService.removeContainer(containerName);
            await this.dockerService.pullImage(instance.image);

            // The files belong to the user of the container, so the host user may have no rights to move them.
            const container = await this.dockerService.createContainer({
                name: containerName,
                image: instance.image,
                user: "root",
                entrypoint: ["sh", "-c", REDIS_MIGRATION_SCRIPT],
                internal: true,
                volumes: [
                    `${oldPath}:/old`,
                    `${newPath}:/new`
                ]
            });

            try {
                await container.start();

                const {StatusCode} = await container.wait();

                if(StatusCode !== 0) {
                    const logs = await container.logs({
                        stdout: true,
                        stderr: true
                    });

                    throw new Error(`Failed to move data of "${instance.name}" from ${oldPath} to ${newPath}: ${logs.toString().trim()}`);
                }
            }
            finally {
                await this.dockerService.removeContainer(containerName);
            }
        }

        this.oldDataFs.rm(dir, {
            recursive: true
        });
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
