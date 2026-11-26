import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver, WriteStreamService} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {Duplex, PassThrough} from "stream";
import {MysqlProvider} from "./MysqlProvider";
import {MysqlInstance} from "../makes/MysqlInstance";
import {BackupService} from "../services/BackupService";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


describe("MysqlProvider", () => {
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
        rmVolume: jest.fn<(name: string) => Promise<void>>()
    };

    let stdout: Buffer[],
        stderr: Buffer[];

    // A write stream service that keeps what is written to it
    const output = (target: () => Buffer[]) => {
        const stream = new PassThrough();

        stream.on("data", (chunk: Buffer) => target().push(chunk));

        return new WriteStreamService(stream as any);
    };

    const make = () => {
        const appFs = new FileSystem(appDir, vol as unknown as FileSystemDriver),
              backupService = new BackupService(appFs as any, {fs: new FileSystem(pluginDir, vol as unknown as FileSystemDriver)} as any);

        return new MysqlProvider(
            appFs as any,
            dockerService as any,
            backupService,
            output(() => stdout) as any,
            output(() => stderr) as any,
            stdinService as any
        );
    };

    const stdinService = {isTTY: false};

    const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString();

    const instance = (params: Partial<MysqlInstance.Params> = {}) => {
        return new MysqlInstance({
            name: "main",
            provider: DbProvider.MYSQL,
            username: "app",
            password: "pw",
            rootPassword: "root",
            ...params
        });
    };

    /**
     * A container that runs tools: it records what was run, answers with the given output, error and exit code,
     * and keeps what was written to the stdin of the tool. stdout and stderr come apart, as demuxStream does it.
     */
    const toolContainer = (options: {output?: string; error?: string; exitCode?: number} = {}) => {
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

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        appDir = Path.join(dir, "app");
        pluginDir = Path.join(appDir, "plugins", "db");

        vol.mkdirSync(pluginDir, {recursive: true});

        stdout = [];
        stderr = [];
        stdinService.isTTY = false;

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

    it("is a provider of its own, without an old plugin to migrate", () => {
        const provider = make();

        expect(provider.type).toBe("mysql");
        expect(provider.legacyPlugin).toBeUndefined();
        expect(provider.legacyBackups).toBeUndefined();
        expect(() => provider.fromLegacy({})).toThrow("doesn't support migration from an old plugin");
    });

    it("is served by phpMyAdmin, like MariaDB", () => {
        expect(make().adminTool).toBe("phpmyadmin");
        expect(make().adminServer(instance())).toEqual({
            name: "main",
            host: "mysql-main.ws",
            username: "root",
            password: "root"
        });
    });

    describe("start", () => {
        it("creates the container with the MySQL image and variables, and the data in db/mysql/<name>", async () => {
            await make().start(instance());

            const dataPath = Path.join(appDir, "db", "mysql", "main");

            expect(dockerService.pullImage).toHaveBeenCalledWith("mysql:8.4");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "mysql-main.ws",
                image: "mysql:8.4",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "mysql"},
                restart: "always",
                internal: true,
                env: {
                    MYSQL_USER: "app",
                    MYSQL_PASSWORD: "pw",
                    MYSQL_ROOT_PASSWORD: "root"
                },
                volumes: [`${dataPath}:/var/lib/mysql`],
                ports: undefined
            });
            expect(vol.existsSync(dataPath)).toBe(true);
            expect(container.start).toHaveBeenCalledTimes(1);
        });

        it("does not ask the image to create the root user as a regular one", async () => {
            await make().start(instance({username: "root", password: "pw", rootPassword: undefined}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: {MYSQL_ROOT_PASSWORD: "pw"}
            }));
        });

        it("does not use the MariaDB variables or the MariaDB data directory", async () => {
            await make().start(instance({passwordHash: "hash"} as any));

            const {env} = dockerService.createContainer.mock.calls[0][0];

            expect(Object.keys(env).every((key) => key.startsWith("MYSQL_"))).toBe(true);
            expect(vol.existsSync(Path.join(appDir, "db", "mariadb"))).toBe(false);
        });

        it("uses a named volume and exposes the port", async () => {
            await make().start(instance({storage: StorageType.VOLUME, containerPort: 3307}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-mysql-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-mysql-main:/var/lib/mysql"],
                ports: ["3307:3306"]
            }));
        });

        it("refuses an external instance and a name that could leave the data directory", async () => {
            await expect(make().start(instance({host: "db.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({name: "../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("destroy", () => {
        it("removes only the data directory of its own provider", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "mysql", "main"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "mariadb", "main"), {recursive: true});

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mysql-main.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "mysql", "main"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "mariadb", "main"))).toBe(true);
        });
    });

    describe("clients", () => {
        const backupFile = (...parts: string[]) => Path.join(pluginDir, "backups", "main", "shop", ...parts);

        it("lists the databases with the mysql client and without the password in the arguments", async () => {
            const tool = toolContainer({output: "shop\ninformation_schema\nmysql\nperformance_schema\nsys\nblog\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            expect(await make().databases(instance())).toEqual(["shop", "blog"]);
            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mysql", "-uroot", "--batch", "--skip-column-names", "-e", "SHOW DATABASES;"],
                Env: ["MYSQL_PWD=root"]
            }));
            expect(tool.execs[0].Tty).toBeUndefined();
        });

        it("keeps the databases whose names only look like the system ones", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({output: "app_schema\nMyDatabase\n"}));

            expect(await make().databases(instance())).toEqual(["app_schema", "MyDatabase"]);
        });

        it("keeps the warnings of the client out of the list", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({
                output: "shop\n",
                error: "mysql: [Warning] Using a password on the command line interface can be insecure.\n"
            }));

            expect(await make().databases(instance())).toEqual(["shop"]);
        });

        it("fails with what the client said when it can't list the databases", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({exitCode: 1, error: "Access denied for user 'root'"}));

            await expect(make().databases(instance())).rejects.toThrow("Access denied for user 'root'");
        });

        it("needs a started instance", async () => {
            await expect(make().databases(instance())).rejects.toThrow("is not started");
        });

        it("needs the database when there is no terminal to ask for it", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer());

            await expect(make().dump(instance())).rejects.toThrow("Pass the database (--database)");
            await expect(make().backup(instance(), {filename: "a.sql"})).rejects.toThrow("Pass the database (--database)");
        });

        it("prints a dump without the messages of the tool and without a TTY", async () => {
            const tool = toolContainer({output: "-- dump\n", error: "mysqldump: [Warning] something\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            await make().dump(instance(), {database: "shop"});

            expect(tool.execs[0].Cmd).toEqual(["mysqldump", "-uroot", "shop", "--add-drop-table"]);
            expect(tool.execs[0].Tty).toBeUndefined();
            expect(text(stdout)).toBe("-- dump\n");
            expect(text(stderr)).toBe("mysqldump: [Warning] something\n");
        });

        it("fails when the dump fails", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({exitCode: 2, error: "Unknown database"}));

            await expect(make().dump(instance(), {database: "shop"})).rejects.toThrow("mysqldump failed with exit code 2");
        });

        it("backs up with mysqldump into the directory of this plugin, without the messages of the tool", async () => {
            const tool = toolContainer({output: "-- dump\n", error: "mysqldump: [Warning] something\n"});

            dockerService.getContainer.mockResolvedValue(tool);

            await make().backup(instance(), {database: "shop", filename: "a.sql"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mysqldump", "-uroot", "shop", "--add-drop-table", "--hex-blob"],
                Env: ["MYSQL_PWD=root"]
            }));
            expect(tool.execs[0].Tty).toBeUndefined();
            expect(vol.readFileSync(backupFile("a.sql"), "utf8")).toBe("-- dump\n");
            expect(text(stderr)).toBe("mysqldump: [Warning] something\n");
            expect(console.info).toHaveBeenCalledWith("Backup created");
        });

        it("does not leave a broken file when the backup fails", async () => {
            dockerService.getContainer.mockResolvedValue(toolContainer({output: "-- half", exitCode: 2}));

            await expect(make().backup(instance(), {database: "shop", filename: "a.sql"}))
                .rejects.toThrow("Backup failed with exit code 2");
            expect(vol.existsSync(backupFile("a.sql"))).toBe(false);
        });

        it("feeds the backup to the client and waits for it to finish", async () => {
            const tool = toolContainer();

            vol.mkdirSync(backupFile(), {recursive: true});
            vol.writeFileSync(backupFile("a.sql"), "CREATE TABLE x (id INT);\n");
            dockerService.getContainer.mockResolvedValue(tool);

            await make().restore(instance(), {database: "shop", filename: "a.sql"});

            expect(tool.execs[0]).toEqual(expect.objectContaining({
                Cmd: ["mysql", "-uroot", "shop"],
                Env: ["MYSQL_PWD=root"],
                AttachStdin: true
            }));
            expect(Buffer.concat(tool.stdin).toString()).toBe("CREATE TABLE x (id INT);\n");
            expect(console.info).toHaveBeenCalledWith("Restored");
        });

        it("fails when the restore fails", async () => {
            vol.mkdirSync(backupFile(), {recursive: true});
            vol.writeFileSync(backupFile("a.sql"), "broken");
            dockerService.getContainer.mockResolvedValue(toolContainer({exitCode: 1}));

            await expect(make().restore(instance(), {database: "shop", filename: "a.sql"}))
                .rejects.toThrow("Restore failed with exit code 1");
        });
    });
});
