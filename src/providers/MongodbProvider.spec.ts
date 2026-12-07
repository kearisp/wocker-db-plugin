import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {Duplex} from "stream";
import {MongodbProvider} from "./MongodbProvider";
import {MongodbInstance} from "../makes/MongodbInstance";
import {BackupService} from "../services/BackupService";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
    promptSelect: jest.Mock<(...args: any[]) => Promise<any>>;
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("MongodbProvider", () => {
    let dir: string,
        appDir: string,
        pluginDir: string;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        hasVolume: jest.fn<(name: string) => Promise<boolean>>(),
        createVolume: jest.fn<(name: string) => Promise<void>>(),
        rmVolume: jest.fn<(name: string) => Promise<void>>(),
        attachStream: jest.fn<(stream: any) => Promise<any>>()
    };

    const make = () => {
        const backupService = new BackupService(new FileSystem(appDir, vol as unknown as FileSystemDriver) as any, {fs: new FileSystem(pluginDir, vol as unknown as FileSystemDriver)} as any);

        return new MongodbProvider(dockerService as any, backupService);
    };

    const instance = (params: Partial<MongodbInstance.Params> = {}) => {
        return new MongodbInstance({
            name: "main",
            provider: DbProvider.MONGODB,
            username: "root",
            password: "pw",
            ...params
        });
    };

    const AUTH = ["--username", "root", "--password", "pw", "--authenticationDatabase", "admin"];

    /**
     * A container that runs tools: it records what was run, answers with the given output and exit code,
     * and keeps what was written to the stdin of the tool.
     */
    const toolContainer = (options: {output?: string | Buffer; error?: string; exitCode?: number} = {}) => {
        const execs: any[] = [],
              stdin: Buffer[] = [];

        return {
            execs,
            stdin,
            modem: {
                demuxStream: (stream: Duplex, stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream) => {
                    stream.on("data", (chunk: Buffer) => stdout.write(chunk));

                    if(options.error) {
                        stderr.write(options.error);
                    }
                }
            },
            exec: async (params: any) => {
                execs.push(params);

                const stream = new Duplex({
                    read() {},
                    write(chunk, _encoding, callback) {
                        stdin.push(Buffer.from(chunk));
                        callback();
                    },
                    final(callback) {
                        this.push(null);
                        callback();
                    }
                });

                return {
                    start: async () => {
                        if(!params.AttachStdin) {
                            setImmediate(() => {
                                if(options.output) {
                                    stream.push(options.output);
                                }

                                stream.push(null);
                            });
                        }

                        return stream;
                    },
                    inspect: async () => ({ExitCode: options.exitCode ?? 0})
                };
            }
        };
    };

    const backupFile = (...parts: string[]) => Path.join(pluginDir, "backups", ...parts);

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        appDir = Path.join(dir, "app");
        pluginDir = Path.join(appDir, "plugins", "db");

        vol.mkdirSync(pluginDir, {recursive: true});

        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.hasVolume.mockResolvedValue(false);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("migrates the old mongodb plugin and its backups, and is served by mongo-express", () => {
        const provider = make();

        expect(provider.type).toBe("mongodb");
        expect(provider.legacyPlugin).toBe("mongodb");
        expect(provider.legacyBackups).toBe("plugins/mongodb/dump");
        expect(provider.adminTool).toBe("mongo-express");
    });

    describe("adminServer", () => {
        it("connects to a local instance through the container name, with its user, and tells which container it is", () => {
            expect(make().adminServer(instance())).toEqual({
                name: "main",
                host: "mongodb-main.ws",
                port: 27017,
                username: "root",
                password: "pw",
                container: "mongodb-main.ws"
            });
        });

        it("ignores the port that is exposed on the host: the admin tool is in the same network", () => {
            expect(make().adminServer(instance({containerPort: 27018})).port).toBe(27017);
        });

        it("connects to an external instance on its own host and port, which has no container here", () => {
            expect(make().adminServer(instance({host: "mongo.example.com", port: 27018}))).toEqual(expect.objectContaining({
                host: "mongo.example.com",
                port: 27018,
                container: undefined
            }));
        });

        it("uses the default port of an external instance that has none", () => {
            expect(make().adminServer(instance({host: "mongo.example.com"})).port).toBe(27017);
        });
    });

    describe("start", () => {
        it("creates the container the way the old plugin did, with its two volumes", async () => {
            await make().start(instance());

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-mongodb-config-main");
            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-mongodb-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "mongodb-main.ws",
                image: "mongo:8.0",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "mongodb"},
                restart: "always",
                internal: true,
                env: {
                    MONGO_INITDB_ROOT_USERNAME: "root",
                    MONGO_INITDB_ROOT_PASSWORD: "pw"
                },
                volumes: [
                    "wocker-mongodb-config-main:/data/configdb",
                    "wocker-mongodb-main:/data/db"
                ],
                ports: undefined
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Started main at mongodb-main.ws");
        });

        it("uses the volumes, the image and the port of the instance, and keeps the volumes that exist", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().start(instance({volume: "data", configVolume: "config", image: "mongo:6", containerPort: 27018}));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                image: "mongo:6",
                volumes: ["config:/data/configdb", "data:/data/db"],
                ports: ["27018:27017"]
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);

            dockerService.getContainer.mockResolvedValue(null);

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongodb-main.ws");
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("does not start a container that is running", async () => {
            dockerService.getContainer.mockResolvedValue(container);
            container.inspect.mockResolvedValue({State: {Running: true}});

            await make().start(instance());

            expect(container.start).not.toHaveBeenCalled();
        });

        it("keeps the container and the volumes of an instance that was migrated under another name", async () => {
            await make().start(instance({
                name: "mongo-main",
                containerName: "mongodb-main.ws",
                volume: "wocker-mongodb-main",
                configVolume: "wocker-mongodb-config-main"
            }));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                name: "mongodb-main.ws",
                volumes: ["wocker-mongodb-config-main:/data/configdb", "wocker-mongodb-main:/data/db"]
            }));
        });

        it("refuses an external instance and a storage that is not a volume", async () => {
            await expect(make().start(instance({host: "mongo.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({storage: StorageType.FILESYSTEM}))).rejects.toThrow("stores its data in volumes only");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });
    });

    describe("stop", () => {
        it("removes the container and keeps the volumes", async () => {
            await make().stop(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongodb-main.ws");
            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });
    });

    describe("destroy", () => {
        it("removes the container and both default volumes", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongodb-main.ws");
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-mongodb-config-main");
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-mongodb-main");
        });

        it("does not fail when the volumes were never created", async () => {
            await make().destroy(instance());

            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });

        it("keeps a custom volume, and still removes the default one", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance({volume: "shared"}));

            expect(dockerService.rmVolume).toHaveBeenCalledTimes(1);
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-mongodb-config-main");
            expect(console.info).toHaveBeenCalledWith("Deletion of custom volume \"shared\" skipped.");
        });

        it("does not touch an external instance", async () => {
            await make().destroy(instance({host: "mongo.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });
    });

    describe("create", () => {
        it("asks for what is missing: the user, the password and the port", async () => {
            prompts.promptInput
                .mockResolvedValueOnce("root")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce(27018);
            prompts.promptConfirm.mockResolvedValue(true);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual({
                name: "main",
                provider: "mongodb",
                username: "root",
                password: "secret",
                storage: "volume",
                containerPort: 27018,
                image: "mongo:8.0"
            });
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("does not ask for anything that was passed", async () => {
            const created = await make().create({
                name: "main",
                username: "root",
                password: "pw",
                image: "mongo:6",
                containerPort: 27018
            });

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "mongodb",
                username: "root",
                password: "pw",
                storage: "volume",
                image: "mongo:6",
                containerPort: 27018
            });
        });

        it("asks nothing for an external instance and keeps its port", async () => {
            const created = await make().create({name: "main", host: "mongo.example.com", port: 27018, username: "u", password: "p"});

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "mongodb",
                host: "mongo.example.com",
                port: 27018,
                username: "u",
                password: "p",
                image: "mongo:8.0"
            });
        });

        it("refuses a root password, which it has no use for, and a storage that is not a volume", async () => {
            await expect(make().create({name: "main", rootPassword: "root", username: "u", password: "p", containerPort: 27017}))
                .rejects.toThrow("no separate root password");
            await expect(make().create({name: "main", storage: StorageType.FILESYSTEM}))
                .rejects.toThrow("stores its data in volumes only");
        });

        it("refuses passwords that do not match", async () => {
            prompts.promptInput.mockResolvedValueOnce("one").mockResolvedValueOnce("two");

            await expect(make().create({name: "main", username: "root", containerPort: 27017}))
                .rejects.toThrow("Password didn't match");
        });
    });

    describe("upgrade", () => {
        it("changes the image, the volume and the exposed port", async () => {
            const upgraded = await make().upgrade(instance(), {image: "mongo:6", volume: "shared", containerPort: 27018});

            expect(upgraded.image).toBe("mongo:6");
            expect(upgraded.volume).toBe("shared");
            expect(upgraded.containerPort).toBe(27018);
        });

        it("keeps what was not passed", async () => {
            const upgraded = await make().upgrade(instance({containerPort: 27018}), {image: "mongo:6"});

            expect(upgraded.containerPort).toBe(27018);
        });

        it("refuses a password, which the image takes only when it creates the user, a storage and an invalid image", async () => {
            await expect(make().upgrade(instance(), {password: "new"})).rejects.toThrow("Changing the password of a MongoDB instance is not supported");
            await expect(make().upgrade(instance(), {storage: StorageType.FILESYSTEM})).rejects.toThrow("stores its data in volumes only");
            await expect(make().upgrade(instance(), {image: "not an image"})).rejects.toThrow("Invalid image");
        });
    });

    describe("clients", () => {
        it("lists the databases", async () => {
            const tool = toolContainer({output: "admin\nconfig\nshop\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            expect(await make().databases(instance())).toEqual(["admin", "config", "shop"]);
            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mongosh", ...AUTH, "--quiet", "--eval", "db.getMongo().getDBNames().forEach(function(i){print(i)})"]
            }));
        });

        it("fails with what the tool said when it fails", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({error: "MongoServerError: Authentication failed\n", exitCode: 1}));

            await expect(make().databases(instance())).rejects.toThrow("Authentication failed");
        });

        it("needs a started instance", async () => {
            await expect(make().databases(instance())).rejects.toThrow("is not started");
        });

        it("tells where to connect to an external instance", async () => {
            await expect(make().databases(instance({host: "mongo.example.com", port: 27018})))
                .rejects.toThrow("is external, use a MongoDB client of your own for mongo.example.com:27018");
            await expect(make().connect(instance({host: "mongo.example.com"})))
                .rejects.toThrow("mongo.example.com:27017");
        });

        it("opens mongosh logged in against the admin database, in the given database or in the default one", async () => {
            const exec = jest.fn<(params: any) => void>(),
                  tool = {
                      exec: async (params: any) => {
                          exec(params);

                          return {start: async () => "stream"};
                      }
                  };

            dockerService.getContainer.mockResolvedValue(tool);

            await make().connect(instance(), {database: "shop"});
            await make().connect(instance());

            expect(exec).toHaveBeenNthCalledWith(1, expect.objectContaining({Cmd: ["mongosh", ...AUTH, "shop"]}));
            expect(exec).toHaveBeenNthCalledWith(2, expect.objectContaining({Cmd: ["mongosh", ...AUTH]}));
            expect(dockerService.attachStream).toHaveBeenCalledTimes(2);
        });
    });

    describe("backup", () => {
        it("writes the archive that mongodump prints into the directory of this plugin", async () => {
            const tool = toolContainer({output: Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff])});

            dockerService.getContainer.mockResolvedValue(tool);

            await make().backup(instance(), {database: "shop", filename: "a.gz"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mongodump", ...AUTH, "--db", "shop", "--archive", "--gzip"]
            }));
            expect(vol.readFileSync(backupFile("main", "shop", "a.gz"))).toEqual(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff]));
            expect(console.info).toHaveBeenCalledWith("Backup created");
        });

        it("asks for the database among the existing ones, and for the file name, which ends with .gz", async () => {
            prompts.promptSelect.mockResolvedValue("shop");
            prompts.promptInput.mockResolvedValue("backup");

            // The container is looked up for the dump first, and then for the list of the databases.
            const lister = toolContainer({output: "shop\nblog\n"}),
                  dumper = toolContainer({output: "data"});

            dockerService.getContainer.mockResolvedValueOnce(dumper).mockResolvedValueOnce(lister);

            await make().backup(instance());

            expect(prompts.promptSelect).toHaveBeenCalledWith(expect.objectContaining({options: ["shop", "blog"]}));
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({suffix: ".gz"}));
            expect(vol.existsSync(backupFile("main", "shop", "backup.gz"))).toBe(true);
        });

        it("removes the file and fails when the tool does", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({output: "partial", exitCode: 1}));

            await expect(make().backup(instance(), {database: "shop", filename: "a.gz"})).rejects.toThrow("Backup failed with exit code 1");
            expect(vol.existsSync(backupFile("main", "shop", "a.gz"))).toBe(false);
        });

        it("needs a started instance and refuses a file name that could leave the directory", async () => {
            await expect(make().backup(instance(), {database: "shop", filename: "a.gz"})).rejects.toThrow("is not started");

            dockerService.getContainer.mockResolvedValue(toolContainer());

            await expect(make().backup(instance(), {database: "shop", filename: "../a.gz"})).rejects.toThrow("Invalid backup file name");
        });

        it("deletes a backup that was confirmed", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.gz"), "x");

            await make().deleteBackup(instance(), {database: "shop", filename: "a.gz", yes: true});

            expect(vol.existsSync(backupFile("main", "shop", "a.gz"))).toBe(false);
        });
    });

    describe("restore", () => {
        const withBackup = () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.gz"), "archive");
        };

        it("feeds the archive to mongorestore, for the database of the backup only, replacing what is there", async () => {
            withBackup();

            const tool = toolContainer();

            dockerService.getContainer.mockResolvedValue(tool);

            await make().restore(instance(), {database: "shop", filename: "a.gz"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mongorestore", ...AUTH, "--nsInclude", "shop.*", "--drop", "--archive", "--gzip"],
                AttachStdin: true
            }));
            expect(Buffer.concat(tool.stdin).toString()).toBe("archive");
            expect(console.info).toHaveBeenCalledWith("Restored");
        });

        it("asks for the database and the file among the backups that exist", async () => {
            withBackup();
            prompts.promptSelect.mockResolvedValueOnce("shop").mockResolvedValueOnce("a.gz");
            dockerService.getContainer.mockResolvedValue(toolContainer());

            await make().restore(instance());

            expect(prompts.promptSelect).toHaveBeenNthCalledWith(1, expect.objectContaining({options: ["shop"]}));
            expect(prompts.promptSelect).toHaveBeenNthCalledWith(2, expect.objectContaining({options: ["a.gz"]}));
        });

        it("fails when the tool does, and needs a started instance", async () => {
            withBackup();

            await expect(make().restore(instance(), {database: "shop", filename: "a.gz"})).rejects.toThrow("is not started");

            dockerService.getContainer.mockResolvedValue(toolContainer({exitCode: 2}));

            await expect(make().restore(instance(), {database: "shop", filename: "a.gz"})).rejects.toThrow("Restore failed with exit code 2");
        });
    });

    it("has no dump to print", async () => {
        await expect(make().dump(instance())).rejects.toThrow("Provider \"mongodb\" doesn't support dump");
    });

    describe("fromLegacy", () => {
        it("reads a config of the old plugin, whose list is called databases", () => {
            const legacy = make().fromLegacy({
                default: "main",
                admin: {enabled: true, hostname: "mongo-express.workspace"},
                databases: [
                    {
                        name: "main",
                        image: "mongo:6",
                        username: "root",
                        password: "pw",
                        volume: "data",
                        configVolume: "config",
                        containerPort: 27018
                    },
                    {name: "plain", username: "u", password: "p"}
                ]
            });

            expect(legacy.default).toBe("main");
            expect(legacy.admin).toBeUndefined();
            expect(legacy.instances.map((item) => item.toObject())).toEqual([
                {
                    name: "main",
                    provider: "mongodb",
                    image: "mongo:6",
                    username: "root",
                    password: "pw",
                    storage: "volume",
                    volume: "data",
                    configVolume: "config",
                    containerPort: 27018
                },
                {
                    name: "plain",
                    provider: "mongodb",
                    username: "u",
                    password: "p",
                    storage: "volume",
                    // The old plugin ran it with its default image, so that is what it keeps.
                    image: "mongo:latest"
                }
            ]);
        });

        it("keeps the container and the volumes the old plugin used", () => {
            const [main] = make().fromLegacy({databases: [{name: "main", username: "u", password: "p"}]}).instances as MongodbInstance[];

            expect(main.containerName).toBe("mongodb-main.ws");
            expect(main.volume).toBe("wocker-mongodb-main");
            expect(main.configVolume).toBe("wocker-mongodb-config-main");
            expect(main.storage).toBe(StorageType.VOLUME);
            expect(main.image).toBe("mongo:latest");
        });

        it("understands the deprecated names of the volumes and of the image", () => {
            const legacy = make().fromLegacy({
                databases: [
                    {name: "a", username: "u", password: "p", storage: "old-data", configStorage: "old-config"},
                    {name: "b", username: "u", password: "p", imageName: "mongo", imageVersion: "5"},
                    {name: "c", username: "u", password: "p", imageName: "mongo"}
                ]
            });

            const [a, b, c] = legacy.instances as MongodbInstance[];

            expect(a.volume).toBe("old-data");
            expect(a.configVolume).toBe("old-config");
            expect(b.image).toBe("mongo:5");
            expect(c.image).toBe("mongo:latest");
        });

        it("prefers the current names of the volumes", () => {
            const [a] = make().fromLegacy({
                databases: [{name: "a", username: "u", password: "p", storage: "old", volume: "new", configStorage: "old-c", configVolume: "new-c"}]
            }).instances as MongodbInstance[];

            expect(a.volume).toBe("new");
            expect(a.configVolume).toBe("new-c");
        });

        it("drops a default that points to a missing database", () => {
            expect(make().fromLegacy({default: "gone", databases: [{name: "a"}]}).default).toBeUndefined();
        });

        it("reads an empty config", () => {
            expect(make().fromLegacy({})).toEqual({instances: []});
            expect(make().fromLegacy(undefined)).toEqual({instances: []});
        });
    });
});
