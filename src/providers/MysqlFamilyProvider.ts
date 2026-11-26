import {
    AppFileSystemService,
    DockerService,
    FileSystem,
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
import Path from "path";
import {DbInstance} from "../makes/DbInstance";
import {MysqlFamilyInstance} from "../makes/MysqlFamilyInstance";
import {BackupService} from "../services/BackupService";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {askContainerPort, askPassword, askStorage} from "../prompts";
import {ToolContainer} from "../types/ToolContainer";
import {captureTool} from "../utils/captureTool";
import {runTool} from "../utils/runTool";
import {validateName} from "../utils/validateName";
import {
    DB_DIR,
    MYSQL_PORT,
    MYSQL_DATA_PATH,
    MYSQL_SYSTEM_DATABASES
} from "../env";


@Injectable()
export abstract class MysqlFamilyProvider<I extends MysqlFamilyInstance> extends DbProviderContract<I> {
    public readonly adminTool: DbAdminTool = DbAdminTool.PHPMYADMIN;

    protected abstract readonly client: string;
    protected abstract readonly dumpClient: string;

    public constructor(
        protected readonly appFs: AppFileSystemService,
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

    protected abstract makeInstance(params: MysqlFamilyInstance.Params): I;
    protected abstract containerEnv(instance: I): Record<string, string>;

    // Instance data goes to <data dir>/db/<provider>/<instance>, where the old plugins kept it.
    protected get dataFs(): FileSystem {
        return this.appFs.cd(Path.join(DB_DIR, this.type));
    }

    public make(params: DbInstance.Params): I {
        return this.makeInstance(params as MysqlFamilyInstance.Params);
    }

    public adminServer(instance: I): DbProviderContract.AdminServer {
        return {
            name: instance.name,
            host: instance.host || instance.containerName,
            username: instance.isExternal ? instance.username : "root",
            password: instance.isExternal ? instance.password : instance.rootPassword
        };
    }

    public async create(params: DbProviderContract.CreateParams): Promise<I> {
        const props: MysqlFamilyInstance.Params = {
            ...params,
            provider: this.type
        };

        if(!props.username) {
            props.username = await promptInput({
                message: "User",
                required: true
            });
        }

        if(!props.password) {
            props.password = await askPassword("Password");
        }

        if(!props.host) {
            if(!props.rootPassword && props.username !== "root") {
                props.rootPassword = await askPassword("Root password");
            }

            if(!props.storage || !Object.values(StorageType).includes(props.storage)) {
                props.storage = await askStorage();
            }

            if(!props.containerPort) {
                props.containerPort = await askContainerPort(MYSQL_PORT);
            }
        }

        return this.make(props);
    }

    public async upgrade(instance: I, params: DbProviderContract.UpgradeParams): Promise<I> {
        // The user already exists in the database, so the setting would only stop the instance from connecting.
        if(params.password) {
            throw new Error(`Changing the password of a ${DbProvider.label(this.type)} instance is not supported`);
        }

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

        return instance;
    }

    public async start(instance: I, options: DbProviderContract.StartOptions = {}): Promise<void> {
        if(instance.isExternal) {
            throw new Error(`Instance "${instance.name}" is external`);
        }

        this.getDataDir(instance);

        await this.dockerService.pullImage(instance.image);

        if(options.restart) {
            await this.dockerService.removeContainer(instance.containerName);
        }

        let container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            console.info(`Starting ${instance.name} service...`);

            const volumes: string[] = [];

            switch(instance.storage) {
                case StorageType.VOLUME: {
                    if(!await this.dockerService.hasVolume(instance.volume)) {
                        await this.dockerService.createVolume(instance.volume);
                    }

                    volumes.push(`${instance.volume}:${MYSQL_DATA_PATH}`);
                    break;
                }

                case StorageType.FILESYSTEM:
                default: {
                    const dir = this.getDataDir(instance);

                    if(!this.dataFs.exists(dir)) {
                        this.dataFs.mkdir(dir, {
                            recursive: true
                        });
                    }

                    volumes.push(`${this.dataFs.path(dir)}:${MYSQL_DATA_PATH}`);
                    break;
                }
            }

            container = await this.dockerService.createContainer({
                name: instance.containerName,
                image: instance.image,
                restart: "always",
                internal: true,
                labels: instance.labels,
                env: this.containerEnv(instance),
                volumes,
                ports: instance.containerPort
                    ? [`${instance.containerPort}:${MYSQL_PORT}`]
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
        }
    }

    public async stop(instance: I): Promise<void> {
        console.info(`${DbProvider.label(this.type)} stopping...`);

        await this.dockerService.removeContainer(instance.containerName);
    }

    public async destroy(instance: I): Promise<void> {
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

    public async connect(instance: I, options: DbProviderContract.ConnectOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              database = options.database || await this.selectDatabase(instance);

        const env = this.authEnv(instance);

        const exec = await container.exec({
            Cmd: [this.client, ...instance.auth, database],
            ...env ? {Env: env} : {},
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

    public async databases(instance: I): Promise<string[]> {
        const output = await captureTool(await this.getRunningContainer(instance), {
            cmd: [this.client, ...instance.auth, "--batch", "--skip-column-names", "-e", "SHOW DATABASES;"],
            env: this.authEnv(instance)
        });

        return output.split(/\r?\n/).filter((database) => {
            return !!database && !MYSQL_SYSTEM_DATABASES.includes(database);
        });
    }

    public async dump(instance: I, options: DbProviderContract.DumpOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              database = options.database || await this.selectDatabase(instance);

        const code = await runTool(container, {
            cmd: [this.dumpClient, ...instance.auth, database, "--add-drop-table"],
            env: this.authEnv(instance)
        }, {
            stdout: this.stdoutService.stream,
            stderr: this.stderrService.stream
        });

        if(code !== 0) {
            throw new Error(`${this.dumpClient} failed with exit code ${code}`);
        }
    }

    public async backup(instance: I, options: DbProviderContract.BackupOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              database = options.database || await this.selectDatabase(instance);

        let filename = options.filename;

        if(!filename) {
            const date = dateFormat(new Date(), "yyyy-MM-dd HH-mm");

            filename = await promptInput({
                message: "File",
                default: date,
                suffix: ".sql"
            });
            filename += ".sql";
        }

        const fs = this.backupService.fs,
              path = this.backupService.path(instance, database, filename);

        fs.mkdir(this.backupService.path(instance, database), {
            recursive: true
        });

        const file = fs.createWriteStream(path);

        let code = 1;

        try {
            code = await runTool(container, {
                cmd: [this.dumpClient, ...instance.auth, database, "--add-drop-table", "--hex-blob"],
                env: this.authEnv(instance)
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

        console.info("Backup created");
    }

    public async deleteBackup(instance: I, options: DbProviderContract.DeleteBackupOptions = {}): Promise<void> {
        await this.backupService.delete(instance, options);
    }

    public async restore(instance: I, options: DbProviderContract.RestoreOptions = {}): Promise<void> {
        const container = await this.getRunningContainer(instance),
              {database, filename} = await this.backupService.pick(instance, options);

        const code = await runTool(container, {
            cmd: [this.client, ...instance.auth, database],
            env: this.authEnv(instance)
        }, {
            stdin: this.backupService.fs.createReadStream(this.backupService.path(instance, database, filename)),
            stdout: this.stdoutService.stream,
            stderr: this.stderrService.stream
        });

        if(code !== 0) {
            throw new Error(`Restore failed with exit code ${code}`);
        }

        console.info("Restored");
    }

    protected authEnv(instance: I): string[] | undefined {
        return instance.authEnv.length > 0 ? instance.authEnv : undefined;
    }

    protected async selectDatabase(instance: I): Promise<string> {
        if(!this.stdinService.isTTY) {
            throw new Error("Pass the database (--database): there is no terminal to ask for it");
        }

        return promptSelect({
            message: "Database:",
            required: true,
            options: await this.databases(instance)
        });
    }

    protected async getRunningContainer(instance: I): Promise<ToolContainer> {
        const container = await this.dockerService.getContainer(instance.containerName);

        if(!container) {
            throw new Error(`Instance "${instance.name}" is not started`);
        }

        return container;
    }

    protected getDataDir(instance: I): string {
        const valid = validateName(instance.dataDir);

        // The directory is removed recursively on destroy, so never build it from a name that could leave dataFs.
        if(valid !== true) {
            throw new Error(valid);
        }

        return instance.dataDir;
    }
}
