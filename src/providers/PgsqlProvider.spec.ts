import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {Duplex} from "stream";
import {PgsqlProvider} from "./PgsqlProvider";
import {PgsqlInstance} from "../makes/PgsqlInstance";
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


describe("PgsqlProvider", () => {
    let dir: string,
        appDir: string,
        pluginDir: string;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        pullImage: jest.fn<(tag: string) => Promise<void>>(),
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        hasVolume: jest.fn<(name: string) => Promise<boolean>>(),
        createVolume: jest.fn<(name: string) => Promise<void>>(),
        rmVolume: jest.fn<(name: string) => Promise<void>>(),
        attachStream: jest.fn<(stream: any) => Promise<any>>()
    };

    const make = () => {
        const appFs = new FileSystem(appDir, vol as unknown as FileSystemDriver),
              backupService = new BackupService(appFs as any, {fs: new FileSystem(pluginDir, vol as unknown as FileSystemDriver)} as any);

        return new PgsqlProvider(appFs as any, dockerService as any, backupService);
    };

    const instance = (params: Partial<PgsqlInstance.Params> = {}) => {
        return new PgsqlInstance({
            name: "main",
            provider: DbProvider.PGSQL,
            username: "app",
            password: "pw",
            ...params
        });
    };

    /**
     * A container that runs tools: it records what was run, answers with the given output and exit code,
     * and keeps what was written to the stdin of the tool.
     */
    const toolContainer = (options: {output?: string; error?: string; exitCode?: number} = {}) => {
        const execs: any[] = [],
              stdin: Buffer[] = [];

        return {
            execs,
            stdin,
            start: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
            stop: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
            remove: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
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

    it("migrates the old pgsql plugin and is served by pgAdmin", () => {
        const provider = make();

        expect(provider.type).toBe("pgsql");
        expect(provider.legacyPlugin).toBe("pgsql");
        expect(provider.legacyBackups).toBe("plugins/pgsql/dump");
        expect(provider.adminTool).toBe("pgadmin");
    });

    describe("start", () => {
        it("creates the container the way the old plugin did, with data in db/pgsql/<name>", async () => {
            await make().start(instance());

            const dataPath = Path.join(appDir, "db", "pgsql", "main");

            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "pgsql-main.ws",
                image: "postgres:18-alpine",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "pgsql"},
                restart: "always",
                volumes: [`${dataPath}:/var/lib/postgresql`],
                internal: true,
                env: {
                    POSTGRES_USER: "app",
                    POSTGRES_PASSWORD: "pw"
                },
                ports: undefined
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Started main at pgsql-main.ws");
        });

        it("leaves it to Docker to create the data directory, as the old plugin did", async () => {
            await make().start(instance());

            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "main"))).toBe(false);
            expect(dockerService.pullImage).not.toHaveBeenCalled();
        });

        it("keeps the data of an older Postgres where that image has it", async () => {
            await make().start(instance({image: "postgres:17"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: [`${Path.join(appDir, "db", "pgsql", "main")}:/var/lib/postgresql/data`]
            }));
        });

        it("keeps the container and the data of an instance that was migrated under another name where they were", async () => {
            await make().start(instance({name: "pg-default", containerName: "pgsql-default.ws", volume: "default"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                name: "pgsql-default.ws",
                volumes: [`${Path.join(appDir, "db", "pgsql", "default")}:/var/lib/postgresql`]
            }));

            await make().start(instance({
                name: "pg-default",
                containerName: "pgsql-default.ws",
                storage: StorageType.VOLUME,
                volume: "wocker-pgsql-default"
            }));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-pgsql-default");
        });

        it("uses a named volume and exposes the port", async () => {
            await make().start(instance({storage: StorageType.VOLUME, containerPort: 5433}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-pgsql-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-pgsql-main:/var/lib/postgresql"],
                ports: ["5433:5432"]
            }));
        });

        it("keeps an existing volume and a custom volume name", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().start(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["shared:/var/lib/postgresql"]
            }));
        });

        it("falls back to the credentials of the old plugin", async () => {
            await make().start(instance({username: undefined, password: undefined}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: {POSTGRES_USER: "root", POSTGRES_PASSWORD: "root"}
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();

            dockerService.getContainer.mockResolvedValue(null);

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-main.ws");
        });

        it("refuses an external instance, a name that could leave the data directory and an unknown storage", async () => {
            await expect(make().start(instance({host: "db.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({name: "../x"}))).rejects.toThrow("is invalid");
            await expect(make().start(instance({storage: "tape" as StorageType}))).rejects.toThrow("Unknown storage type \"tape\"");
        });
    });

    describe("destroy", () => {
        it("removes the data directory of the filesystem storage, and only that one", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "main"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "other"), {recursive: true});

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-main.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "main"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "other"))).toBe(true);
        });

        it("removes the data of the directory a renamed instance has, not of one that has its new name", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "default"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "pg-default"), {recursive: true});

            await make().destroy(instance({name: "pg-default", containerName: "pgsql-default.ws", volume: "default"}));

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-default.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "default"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "pg-default"))).toBe(true);
        });

        it("removes the default volume and keeps a custom one", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance({storage: StorageType.VOLUME}));
            await make().destroy(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.rmVolume).toHaveBeenCalledTimes(1);
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-pgsql-main");
        });

        it("does not touch an external instance, and refuses a name that could leave the data directory", async () => {
            await make().destroy(instance({host: "db.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            await expect(make().destroy(instance({name: "../../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("create", () => {
        it("asks for what is missing", async () => {
            prompts.promptInput
                .mockResolvedValueOnce("app")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce(5433);
            prompts.promptSelect.mockResolvedValue(StorageType.VOLUME);
            prompts.promptConfirm.mockResolvedValue(true);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "app",
                password: "secret",
                storage: "volume",
                containerPort: 5433,
                image: "postgres:18-alpine"
            });
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Database user", default: "root"}));
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Database password", minLength: 4}));
        });

        it("does not ask for anything that was passed, and not for the storage of an external instance", async () => {
            const created = await make().create({name: "main", username: "u", password: "pw", host: "db.example.com", port: 5433});

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptSelect).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "u",
                password: "pw",
                host: "db.example.com",
                port: 5433,
                image: "postgres:18-alpine"
            });
        });
    });

    describe("upgrade", () => {
        it("changes the image and the exposed port", async () => {
            const upgraded = await make().upgrade(instance(), {image: "postgres:17", containerPort: 5434});

            expect(upgraded.image).toBe("postgres:17");
            expect(upgraded.containerPort).toBe(5434);
        });

        it("refuses to move the data, which the old plugin could not do either", async () => {
            await expect(make().upgrade(instance(), {storage: StorageType.VOLUME})).rejects.toThrow("Changing the storage");
            await expect(make().upgrade(instance(), {volume: "other"})).rejects.toThrow("Changing the storage");
        });

        it("refuses to change the password, which lives in the database and not in the container", async () => {
            await expect(make().upgrade(instance(), {password: "new"})).rejects.toThrow("Changing the password of a PostgreSQL instance is not supported");
        });
    });

    describe("clients", () => {
        it("lists the databases that are not templates", async () => {
            const tool = toolContainer({output: "app\npostgres\nshop\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            expect(await make().databases(instance())).toEqual(["app", "postgres", "shop"]);
            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: [
                    "psql", "-U", "app", "-At", "-d", "postgres",
                    "-c", "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname"
                ],
                Env: ["PGPASSWORD=pw"]
            }));
        });

        it("fails with what the tool said when it fails", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({error: "FATAL: password authentication failed\n", exitCode: 2}));

            await expect(make().databases(instance())).rejects.toThrow("FATAL: password authentication failed");
        });

        it("needs a started instance", async () => {
            await expect(make().databases(instance())).rejects.toThrow("is not started");
        });

        it("opens psql, in the given database or in the one of the user", async () => {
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

            expect(exec).toHaveBeenNthCalledWith(1, expect.objectContaining({Cmd: ["psql", "-U", "app", "-d", "shop"], Env: ["PGPASSWORD=pw"]}));
            expect(exec).toHaveBeenNthCalledWith(2, expect.objectContaining({Cmd: ["psql", "-U", "app"]}));
            expect(dockerService.attachStream).toHaveBeenCalledTimes(2);
        });

        it("prints a dump to the output", async () => {
            const tool = toolContainer({output: "-- dump\n"}),
                  write = jest.spyOn(process.stdout, "write").mockImplementation(() => true);

            dockerService.getContainer.mockResolvedValue(tool);

            await make().dump(instance(), {database: "shop"});

            expect(tool.execs[0].Cmd).toEqual(["pg_dump", "-U", "app", "-d", "shop"]);
            expect(write).toHaveBeenCalled();
        });
    });

    describe("external instance", () => {
        const external = () => instance({host: "db.example.com", port: 5433});

        it("runs the tools in a temporary container of the host network, and removes it", async () => {
            const tool = toolContainer({output: "shop\n"});

            dockerService.createContainer.mockResolvedValue(tool);

            expect(await make().databases(external())).toEqual(["shop"]);
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "pgsql-main.ws",
                image: "postgres:18-alpine",
                tty: true,
                internal: true,
                cmd: ["sh"],
                networkMode: "host"
            });
            expect(tool.start).toHaveBeenCalledTimes(1);
            expect(tool.execs[0].Cmd).toEqual(expect.arrayContaining(["--host", "db.example.com", "--port", "5433"]));
            expect(tool.stop).toHaveBeenCalledTimes(1);
            expect(tool.remove).toHaveBeenCalledTimes(1);
        });

        it("removes the temporary container when the tool fails", async () => {
            const tool = toolContainer({exitCode: 1, error: "boom"});

            dockerService.createContainer.mockResolvedValue(tool);

            await expect(make().databases(external())).rejects.toThrow("boom");
            expect(tool.remove).toHaveBeenCalledTimes(1);
        });
    });

    describe("backups", () => {
        it("writes a dump into the directory of this plugin", async () => {
            const tool = toolContainer({output: "-- dump\nCREATE TABLE x ();\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            await make().backup(instance(), {database: "shop", filename: "a.sql"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["pg_dump", "-U", "app", "--if-exists", "--no-comments", "-c", "-d", "shop"],
                Env: ["PGPASSWORD=pw"]
            }));
            expect(vol.readFileSync(backupFile("main", "shop", "a.sql"), "utf8")).toBe("-- dump\nCREATE TABLE x ();\n");
            expect(console.info).toHaveBeenCalledWith("Backup created");
            expect(vol.existsSync(Path.join(appDir, "plugins", "pgsql"))).toBe(false);
        });

        it("asks for the database and the file name that were not passed", async () => {
            dockerService.getContainer.mockResolvedValueOnce(toolContainer({output: "shop\n"}));
            dockerService.getContainer.mockResolvedValueOnce(toolContainer({output: "x"}));
            prompts.promptSelect.mockResolvedValue("shop");
            prompts.promptInput.mockResolvedValue("night");

            await make().backup(instance());

            expect(vol.existsSync(backupFile("main", "shop", "night.sql"))).toBe(true);
        });

        it("does not leave a broken file when the dump fails", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({output: "partial", exitCode: 3}));

            await expect(make().backup(instance(), {database: "shop", filename: "a.sql"})).rejects.toThrow("Backup failed with exit code 3");
            expect(vol.existsSync(backupFile("main", "shop", "a.sql"))).toBe(false);
        });

        it("refuses a file name that could leave the backup directory", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer());

            await expect(make().backup(instance(), {database: "shop", filename: "../../x.sql"})).rejects.toThrow("Invalid backup file name");
        });

        it("restores from the directory of this plugin, and stops at the first error", async () => {
            const tool = toolContainer();

            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "SELECT 1;\n");
            dockerService.getContainer.mockResolvedValue(tool);

            await make().restore(instance(), {database: "shop", filename: "a.sql"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["psql", "--set", "ON_ERROR_STOP=on", "-U", "app", "-d", "shop"],
                Env: ["PGPASSWORD=pw"],
                AttachStdin: true
            }));
            expect(Buffer.concat(tool.stdin).toString()).toBe("SELECT 1;\n");
            expect(console.info).toHaveBeenCalledWith("Restored");
        });

        it("fails the restore when the tool does", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "x");
            dockerService.getContainer.mockResolvedValue(toolContainer({exitCode: 3}));

            await expect(make().restore(instance(), {database: "shop", filename: "a.sql"})).rejects.toThrow("Restore failed with exit code 3");
        });

        it("deletes a backup", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "x");

            await make().deleteBackup(instance(), {database: "shop", filename: "a.sql", yes: true});

            expect(vol.existsSync(backupFile("main", "shop", "a.sql"))).toBe(false);
        });
    });

    describe("adminServer", () => {
        it("reaches a local instance through its container, on the default port", () => {
            expect(make().adminServer(instance())).toEqual({
                name: "main",
                host: "pgsql-main.ws",
                port: 5432,
                username: "app",
                password: "pw"
            });
        });

        it("reaches an external instance on its own port", () => {
            expect(make().adminServer(instance({host: "db.example.com", port: 5433}))).toEqual({
                name: "main",
                host: "db.example.com",
                port: 5433,
                username: "app",
                password: "pw"
            });
            expect(make().adminServer(instance({host: "db.example.com"})).port).toBe(5432);
        });
    });

    describe("fromLegacy", () => {
        const provider = new PgsqlProvider({} as any, {} as any, {} as any);

        it("reads a config of the old plugin", () => {
            const legacy = provider.fromLegacy({
                default: "main",
                admin: {enabled: false, email: "a@b.c", password: "secret", skipPassword: true},
                services: [{
                    name: "main",
                    user: "app",
                    password: "pw",
                    storage: "volume",
                    volume: "custom",
                    image: "postgres:17",
                    containerPort: 5433
                }]
            });

            expect(legacy.default).toBe("main");
            expect(legacy.admin).toEqual({enabled: false, email: "a@b.c", password: "secret", skipPassword: true});
            expect(legacy.instances[0].toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "app",
                password: "pw",
                storage: "volume",
                volume: "custom",
                image: "postgres:17",
                containerPort: 5433
            });
        });

        it("keeps the names the old plugin gave to the container and to the volume", () => {
            const [migrated] = provider.fromLegacy({services: [{name: "main"}]}).instances;

            expect(migrated.containerName).toBe("pgsql-main.ws");
            expect(migrated.defaultVolume).toBe("wocker-pgsql-main");
        });

        it("builds the image from the deprecated name and version", () => {
            const [withVersion, withName, none] = provider.fromLegacy({
                services: [
                    {name: "a", imageName: "postgres", imageVersion: "16"},
                    {name: "b", imageName: "postgres"},
                    {name: "c"}
                ]
            }).instances;

            expect(withVersion.image).toBe("postgres:16");
            expect(withName.image).toBe("postgres");
            // The default image of the old plugin is written down, so a later default of this plugin does not change it.
            expect(none.toObject().image).toBe("postgres:18-alpine");
        });

        it("keeps an external service external, with its port", () => {
            const [remote] = provider.fromLegacy({
                services: [{name: "remote", user: "u", password: "p", host: "db.example.com", port: "5433"}]
            }).instances;

            expect(remote.isExternal).toBe(true);
            expect(remote.toObject()).toEqual(expect.objectContaining({host: "db.example.com", port: "5433", username: "u"}));
        });

        it("enables the admin tool unless it was switched off, as the old plugin did", () => {
            expect(provider.fromLegacy({admin: {email: "a@b.c", password: "x"}}).admin).toEqual({
                enabled: true,
                email: "a@b.c",
                password: "x",
                skipPassword: undefined
            });
        });

        it("reads the admin settings from the deprecated keys", () => {
            expect(provider.fromLegacy({adminEmail: "a@b.c", adminPassword: "x", adminSkipPassword: true}).admin).toEqual({
                enabled: true,
                email: "a@b.c",
                password: "x",
                skipPassword: true
            });
        });

        it("has no admin settings when the old config had none", () => {
            expect(provider.fromLegacy({services: [{name: "main"}]}).admin).toBeUndefined();
            expect(provider.fromLegacy({}).instances).toEqual([]);
        });

        it("drops a default that points to a missing service", () => {
            expect(provider.fromLegacy({default: "gone", services: [{name: "main"}]}).default).toBeUndefined();
        });
    });
});
