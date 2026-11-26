import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import {PassThrough} from "stream";
import Path from "path";
import {MariadbProvider} from "./MariadbProvider";
import {MariadbInstance} from "../makes/MariadbInstance";
import {BackupService} from "../services/BackupService";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


describe("MariadbProvider", () => {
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

    const make = () => {
        const appFs = new FileSystem(appDir, vol as unknown as FileSystemDriver),
              backupService = new BackupService(appFs as any, {fs: new FileSystem(pluginDir, vol as unknown as FileSystemDriver)} as any);

        return {
            backupService,
            provider: new MariadbProvider(appFs, dockerService as any, backupService)
        };
    };

    const instance = (params: Partial<MariadbInstance.Params> = {}) => {
        return new MariadbInstance({
            name: "main",
            provider: DbProvider.MARIADB,
            username: "app",
            password: "pw",
            rootPassword: "root",
            ...params
        });
    };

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
    });

    afterEach(() => {
        vol.reset();
    });

    describe("start", () => {
        it("creates the container the way the old plugin did, with data in db/mariadb/<name>", async () => {
            await make().provider.start(instance());

            const dataPath = Path.join(appDir, "db", "mariadb", "main");

            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "mariadb-main.ws",
                image: "mariadb:11.8",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "mariadb"},
                restart: "always",
                internal: true,
                env: {
                    MARIADB_USER: "app",
                    MARIADB_PASSWORD: "pw",
                    MARIADB_ROOT_PASSWORD: "root"
                },
                volumes: [`${dataPath}:/var/lib/mysql`],
                ports: undefined
            });
            expect(vol.existsSync(dataPath)).toBe(true);
            expect(container.start).toHaveBeenCalledTimes(1);
        });

        it("keeps the container and the data of an instance that was migrated under another name where they were", async () => {
            await make().provider.start(instance({name: "maria-main", containerName: "mariadb-main.ws", volume: "main"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                name: "mariadb-main.ws",
                volumes: [`${Path.join(appDir, "db", "mariadb", "main")}:/var/lib/mysql`]
            }));
            expect(vol.existsSync(Path.join(appDir, "db", "mariadb", "maria-main"))).toBe(false);
        });

        it("uses a named volume for the volume storage", async () => {
            await make().provider.start(instance({storage: StorageType.VOLUME}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-mariadb-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-mariadb-main:/var/lib/mysql"]
            }));
        });

        it("keeps an existing volume and a custom volume name", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().provider.start(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["shared:/var/lib/mysql"]
            }));
        });

        it("exposes the container port", async () => {
            await make().provider.start(instance({containerPort: 3307}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                ports: ["3307:3306"]
            }));
        });

        it("only starts a container that already exists", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().provider.start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);
        });

        it("recreates the container on restart", async () => {
            await make().provider.start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mariadb-main.ws");
        });

        it("refuses an external instance", async () => {
            await expect(make().provider.start(instance({host: "db.example.com"}))).rejects.toThrow("is external");
        });

        it("refuses a name that could leave the data directory", async () => {
            await expect(make().provider.start(instance({name: "../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("upgrade", () => {
        it("forgets the volume setting when the storage changes, as it named the volume or directory of the old one", async () => {
            const renamed = instance({name: "maria-main", storage: StorageType.FILESYSTEM, volume: "main"});

            const upgraded = await make().provider.upgrade(renamed, {storage: StorageType.VOLUME});

            expect(upgraded.storage).toBe(StorageType.VOLUME);
            expect(upgraded.volume).toBe("wocker-mariadb-maria-main");
        });

        it("takes the volume that is passed together with a new storage", async () => {
            const upgraded = await make().provider.upgrade(
                instance({storage: StorageType.FILESYSTEM, volume: "main"}),
                {storage: StorageType.VOLUME, volume: "shared"}
            );

            expect(upgraded.volume).toBe("shared");
        });

        it("keeps the volume setting when the storage stays", async () => {
            const upgraded = await make().provider.upgrade(
                instance({storage: StorageType.FILESYSTEM, volume: "main"}),
                {storage: StorageType.FILESYSTEM}
            );

            expect(upgraded.dataDir).toBe("main");
        });

        it("refuses to change the password, which lives in the database and not in the container", async () => {
            await expect(make().provider.upgrade(instance(), {password: "new"}))
                .rejects.toThrow("Changing the password of a MariaDB instance is not supported");
        });
    });

    describe("destroy", () => {
        it("removes the data directory of the filesystem storage", async () => {
            const dataPath = Path.join(appDir, "db", "mariadb", "main");

            vol.mkdirSync(dataPath, {recursive: true});
            vol.writeFileSync(Path.join(dataPath, "ibdata1"), "x");

            await make().provider.destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mariadb-main.ws");
            expect(vol.existsSync(dataPath)).toBe(false);
        });

        it("leaves the other instances alone", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "mariadb", "main"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "mariadb", "other"), {recursive: true});

            await make().provider.destroy(instance());

            expect(vol.existsSync(Path.join(appDir, "db", "mariadb", "other"))).toBe(true);
        });

        it("removes the default volume", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().provider.destroy(instance({storage: StorageType.VOLUME}));

            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-mariadb-main");
        });

        it("keeps a custom volume", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().provider.destroy(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });

        it("does not touch an external instance", async () => {
            await make().provider.destroy(instance({host: "db.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
        });

        it("refuses a name that could leave the data directory", async () => {
            const victim = Path.join(appDir, "keep");

            vol.mkdirSync(victim, {recursive: true});

            await expect(make().provider.destroy(instance({name: "../../keep"}))).rejects.toThrow("is invalid");
            expect(vol.existsSync(victim)).toBe(true);
        });
    });

    describe("backups", () => {
        const backupDir = () => Path.join(pluginDir, "backups", "main", "shop");

        it("keeps the backups in the directory of this plugin", async () => {
            vol.mkdirSync(backupDir(), {recursive: true});
            vol.writeFileSync(Path.join(backupDir(), "a.sql"), "x");

            await make().provider.deleteBackup(instance(), {database: "shop", filename: "a.sql", yes: true});

            expect(vol.existsSync(Path.join(backupDir(), "a.sql"))).toBe(false);
        });

        it("does not look in the directory of the old plugin", async () => {
            const legacyFile = Path.join(appDir, "plugins", "mariadb", "dump", "main", "shop", "a.sql");

            vol.mkdirSync(Path.dirname(legacyFile), {recursive: true});
            vol.writeFileSync(legacyFile, "x");

            await expect(make().provider.deleteBackup(instance(), {database: "shop", filename: "a.sql", yes: true}))
                .rejects.toThrow("does not exists");
            expect(vol.existsSync(legacyFile)).toBe(true);
        });

        it("fails when the backup does not exist", async () => {
            await expect(make().provider.deleteBackup(instance(), {database: "shop", filename: "nope.sql", yes: true}))
                .rejects.toThrow("does not exists");
        });

        it("refuses a file name that could leave the backup directory", async () => {
            await expect(make().provider.deleteBackup(instance(), {database: "shop", filename: "../../../config.json", yes: true}))
                .rejects.toThrow("Invalid backup file name");
        });

        it("writes a new backup into the directory of this plugin", async () => {
            const stream = new PassThrough(),
                  exec = jest.fn<(params: any) => void>();

            jest.spyOn(console, "info").mockImplementation(() => {});

            dockerService.getContainer.mockResolvedValue({
                modem: {
                    demuxStream: (source: PassThrough, stdout: NodeJS.WritableStream) => {
                        source.on("data", (chunk: Buffer) => stdout.write(chunk));
                    }
                },
                exec: async (params: any) => {
                    exec(params);

                    return {
                        start: async () => stream,
                        inspect: async () => ({ExitCode: 0})
                    };
                }
            });

            const done = make().provider.backup(instance(), {database: "shop", filename: "b.sql"});

            await new Promise((resolve) => setTimeout(resolve, 20));

            // A multibyte character split between two chunks must survive.
            const bytes = Buffer.from("-- привіт\n");

            stream.write(bytes.subarray(0, 8));
            stream.end(bytes.subarray(8));

            await done;

            expect(vol.readFileSync(Path.join(backupDir(), "b.sql"), "utf8")).toBe("-- привіт\n");
            expect(vol.existsSync(Path.join(appDir, "plugins", "mariadb"))).toBe(false);
            expect(exec).toHaveBeenCalledWith({
                Cmd: ["mariadb-dump", "-uroot", "-proot", "shop", "--add-drop-table", "--hex-blob"],
                AttachStdin: false,
                AttachStdout: true,
                AttachStderr: true
            });
        });
    });

    describe("adminServer", () => {
        it("connects to a local instance as root through the container name", () => {
            expect(make().provider.adminServer(instance())).toEqual({
                name: "main",
                host: "mariadb-main.ws",
                username: "root",
                password: "root"
            });
        });

        it("connects to an external instance with its own credentials", () => {
            expect(make().provider.adminServer(instance({host: "db.example.com", username: "u", password: "p"}))).toEqual({
                name: "main",
                host: "db.example.com",
                username: "u",
                password: "p"
            });
        });

        it("is served by phpMyAdmin", () => {
            expect(make().provider.adminTool).toBe("phpmyadmin");
        });
    });

    describe("fromLegacy", () => {
        const {provider} = {provider: new MariadbProvider({} as any, {} as any, {} as any)};

        it("reads a config of the old plugin", () => {
            const legacy = provider.fromLegacy({
                default: "main",
                admin: {enabled: true, hostname: "pma.workspace"},
                services: [{
                    name: "main",
                    username: "app",
                    password: "pw",
                    rootPassword: "root",
                    storage: "filesystem",
                    image: "mariadb:11",
                    containerPort: 3307
                }]
            });

            expect(legacy.default).toBe("main");
            expect(legacy.admin).toEqual({enabled: true, hostname: "pma.workspace"});
            expect(legacy.instances).toHaveLength(1);
            expect((legacy.instances[0] as MariadbInstance).toObject()).toEqual({
                name: "main",
                provider: "mariadb",
                username: "app",
                password: "pw",
                rootPassword: "root",
                storage: "filesystem",
                image: "mariadb:11",
                containerPort: 3307
            });
        });

        it("understands the deprecated service fields", () => {
            const [instance] = provider.fromLegacy({
                services: [{name: "old", user: "legacy", password: "pw", imageName: "mariadb", imageVersion: "10.5"}]
            }).instances as MariadbInstance[];

            expect(instance.username).toBe("legacy");
            expect(instance.image).toBe("mariadb:10.5");
            expect(instance.rootPassword).toBe("pw");
            expect(instance.storage).toBe(StorageType.FILESYSTEM);
        });

        it("resolves a missing image to the latest one, as the old plugin did", () => {
            const [instance] = provider.fromLegacy({services: [{name: "x"}]}).instances as MariadbInstance[];

            expect(instance.toObject().image).toBe("mariadb:latest");
        });

        it("keeps the volume and the container name of a service", () => {
            const [instance] = provider.fromLegacy({
                services: [{name: "main", storage: "volume", volume: "custom"}]
            }).instances as MariadbInstance[];

            expect(instance.volume).toBe("custom");
            expect(instance.containerName).toBe("mariadb-main.ws");
        });

        it("keeps an external service external", () => {
            const [instance] = provider.fromLegacy({
                services: [{name: "remote", host: "db.example.com", username: "u", password: "p"}]
            }).instances as MariadbInstance[];

            expect(instance.isExternal).toBe(true);
            expect(instance.storage).toBeUndefined();
        });

        it("reads the admin settings from the oldest config keys", () => {
            expect(provider.fromLegacy({enableAdmin: true, adminHostname: "pma.workspace"}).admin)
                .toEqual({enabled: true, hostname: "pma.workspace"});
        });

        it("keeps the hostname the old admin container was named after when only the switch is set", () => {
            expect(provider.fromLegacy({admin: {enabled: true}}).admin)
                .toEqual({enabled: true, hostname: "dbadmin-mariadb.workspace"});
        });

        it("has no admin settings when the old config had none", () => {
            expect(provider.fromLegacy({}).admin).toBeUndefined();
            expect(provider.fromLegacy({services: [{name: "main"}]}).default).toBeUndefined();
        });

        it("tells where the old plugin kept its backups", () => {
            expect(provider.legacyBackups).toBe("plugins/mariadb/dump");
        });

        it("drops a default that points to a missing service", () => {
            expect(provider.fromLegacy({default: "gone", services: [{name: "main"}]}).default).toBeUndefined();
        });
    });
});
