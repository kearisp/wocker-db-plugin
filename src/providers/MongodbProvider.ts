import {
    DockerService,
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
import {DbInstance} from "../makes/DbInstance";
import {MongodbInstance} from "../makes/MongodbInstance";
import {BackupService} from "../services/BackupService";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {askContainerPort, askPassword} from "../prompts";
import {ToolContainer} from "../types/ToolContainer";
import {captureTool} from "../utils/captureTool";
import {discard} from "../utils/discard";
import {runTool} from "../utils/runTool";
import {
    MONGODB_PORT,
    MONGODB_DATA_PATH,
    MONGODB_CONFIG_PATH,
    MONGODB_LEGACY_BACKUPS,
    MONGODB_LEGACY_IMAGE
} from "../env";


@Injectable()
export class MongodbProvider extends DbProviderContract<MongodbInstance> {
    public readonly type: DbProvider = DbProvider.MONGODB;
    public readonly legacyPlugin: string = "mongodb";
    public readonly legacyBackups: string = MONGODB_LEGACY_BACKUPS;
    public readonly adminTool: DbAdminTool = DbAdminTool.MONGO_EXPRESS;

    public constructor(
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

    public make(params: DbInstance.Params): MongodbInstance {
        return new MongodbInstance(params as MongodbInstance.Params);
    }

    public adminServer(instance: MongodbInstance): DbProviderContract.AdminServer {
        return {
            name: instance.name,
            host: instance.host || instance.containerName,
            port: instance.isExternal && instance.port ? instance.port : MONGODB_PORT,
            username: instance.username,
            password: instance.password,
            container: instance.isExternal ? undefined : instance.containerName
        };
    }

    public async create(params: DbProviderContract.CreateParams): Promise<MongodbInstance> {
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

        this.checkStorage(storage);

        if(rootPassword) {
            throw new Error("MongoDB has no separate root password: the user is the root user");
        }

        const props: MongodbInstance.Params = {
            name,
            provider: this.type,
            host,
            port,
            username,
            password,
            image,
            volume,
            containerPort
        };

        // The image creates the root user on the first start, so a local instance can't be without one.
        if(!props.host) {
            if(!props.username) {
                props.username = await promptInput({
                    message: "User",
                    type: "text",
                    required: true
                });
            }

            if(!props.password) {
                props.password = await askPassword("Password");
            }

            if(!props.containerPort) {
                props.containerPort = await askContainerPort(MONGODB_PORT);
            }
        }

        return new MongodbInstance(props);
    }

    public async upgrade(instance: MongodbInstance, params: DbProviderContract.UpgradeParams): Promise<MongodbInstance> {
        this.checkStorage(params.storage);

        // The image takes the password for the root user only when it creates it, on the first start.
        if(params.password) {
            throw new Error("Changing the password of a MongoDB instance is not supported");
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

        return instance;
    }

    public async start(instance: MongodbInstance, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        this.checkStorage(instance.storage);

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            for(const volume of [instance.configVolume, instance.volume]) {
                if(!await this.dockerService.hasVolume(volume)) {
                    await this.dockerService.createVolume(volume);
                }
            }

            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                labels: instance.labels,
                restart: "always",
                internal: true,
                env: {
                    MONGO_INITDB_ROOT_USERNAME: instance.username as string,
                    MONGO_INITDB_ROOT_PASSWORD: instance.password as string
                },
                volumes: [
                    `${instance.configVolume}:${MONGODB_CONFIG_PATH}`,
                    `${instance.volume}:${MONGODB_DATA_PATH}`
                ],
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${MONGODB_PORT}`]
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

    public async stop(instance: MongodbInstance): Promise<void> {
        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: MongodbInstance): Promise<void> {
        if(instance.isExternal) {
            return;
        }

        await this.dockerService.removeContainer(instance.containerName);

        const volumes = [
            {volume: instance.configVolume, defaultVolume: instance.defaultConfigVolume},
            {volume: instance.volume, defaultVolume: instance.defaultVolume}
        ];

        for(const {volume, defaultVolume} of volumes) {
            if(volume !== defaultVolume) {
                this.stdoutService.write(`Deletion of custom volume "${volume}" skipped.\n`);
                continue;
            }

            if(await this.dockerService.hasVolume(volume)) {
                await this.dockerService.rmVolume(volume);
            }
        }
    }

    public async connect(instance: MongodbInstance, options: DbProviderContract.ConnectOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance);

        const exec = await container.exec({
            Cmd: ["mongosh", ...instance.auth, ...options.database ? [options.database] : []],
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

    public async databases(instance: MongodbInstance): Promise<string[]> {
        const output = await this.capture(instance, [
            "mongosh", ...instance.auth, "--quiet",
            "--eval", "db.getMongo().getDBNames().forEach(function(i){print(i)})"
        ]);

        return output.split(/\r?\n/).filter(Boolean);
    }

    public async backup(instance: MongodbInstance, options: DbProviderContract.BackupOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              database = options.database || await this.selectDatabase(instance);

        let filename = options.filename;

        if(!filename) {
            const date = dateFormat(new Date(), "yyyy-MM-dd HH-mm");

            filename = await promptInput({
                message: "File name",
                required: true,
                suffix: ".gz",
                default: date
            });

            filename += ".gz";
        }

        const fs = this.backupService.fs,
              path = this.backupService.path(instance, database, filename);

        fs.mkdir(this.backupService.path(instance, database), {
            recursive: true
        });

        const file = fs.createWriteStream(path);

        let code = 1;

        try {
            // Without a file name the archive goes to the output of the tool, and the log to its error stream.
            code = await runTool(container, {
                cmd: ["mongodump", ...instance.auth, "--db", database, "--archive", "--gzip"]
            }, {
                stdout: file,
                stderr: this.stderrService.stream
            });
        }
        finally {
            await new Promise<void>((resolve) => file.end(resolve));
        }

        if(code !== 0) {
            fs.rm(path, {force: true});

            throw new Error(`Backup failed with exit code ${code}`);
        }

        this.stdoutService.write("Backup created\n");
    }

    public async deleteBackup(instance: MongodbInstance, options: DbProviderContract.DeleteBackupOptions = {}): Promise<void> {
        await this.backupService.delete(instance, options);
    }

    public async restore(instance: MongodbInstance, options: DbProviderContract.RestoreOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              {database, filename} = await this.backupService.pick(instance, options);

        const code = await runTool(container, {
            cmd: [
                "mongorestore", ...instance.auth,
                "--nsInclude", `${database}.*`, "--drop", "--archive", "--gzip"
            ]
        }, {
            stdin: this.backupService.fs.createReadStream(this.backupService.path(instance, database, filename)),
            stdout: discard(),
            stderr: this.stderrService.stream
        });

        if(code !== 0) {
            throw new Error(`Restore failed with exit code ${code}`);
        }

        this.stdoutService.write("Restored\n");
    }

    public fromLegacy(config: unknown): DbProviderContract.Legacy {
        const {
            default: defaultName,
            databases = []
        } = (config || {}) as MongodbProvider.LegacyConfig;

        const instances = databases.map((database) => this.fromLegacyDatabase(database));

        return {
            instances,
            ...defaultName && instances.some((instance) => instance.name === defaultName) ? {
                default: defaultName
            } : {}
        };
    }

    protected fromLegacyDatabase(database: MongodbProvider.LegacyDatabase): MongodbInstance {
        const {
            name,
            image,
            imageName,
            imageVersion,
            username,
            password,
            volume,
            storage,
            configVolume,
            configStorage,
            containerPort
        } = database;

        return new MongodbInstance({
            name,
            provider: this.type,
            username,
            password,
            containerPort,
            image: image || (imageName ? `${imageName}:${imageVersion || "latest"}` : MONGODB_LEGACY_IMAGE),
            // The old config called the volumes "storage" at first.
            volume: volume || storage,
            configVolume: configVolume || configStorage
        });
    }

    protected checkStorage(storage?: StorageType): void {
        if(storage && storage !== StorageType.VOLUME) {
            throw new Error(`MongoDB stores its data in volumes only, not in "${storage}"`);
        }
    }

    protected async selectDatabase(instance: MongodbInstance): Promise<string> {
        return promptSelect({
            message: "Database:",
            required: true,
            options: await this.databases(instance)
        });
    }

    protected async getRunningContainer(instance: MongodbInstance): Promise<ToolContainer> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external, use a MongoDB client of your own for ${instance.host}:${instance.port ?? MONGODB_PORT}`);
        }

        const container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            throw new Error(`Instance "${instance.name}" is not started`);
        }

        return container;
    }

    protected async capture(instance: MongodbInstance, cmd: string[]): Promise<string> {
        return captureTool(await this.getRunningContainer(instance), {cmd});
    }
}

export namespace MongodbProvider {
    export type LegacyDatabase = {
        name: string;
        image?: string;
        imageName?: string;
        imageVersion?: string;
        username?: string;
        password?: string;
        volume?: string;
        storage?: string;
        configVolume?: string;
        configStorage?: string;
        containerPort?: number;
    };

    export type LegacyConfig = {
        default?: string;
        databases?: LegacyDatabase[];
    };
}
