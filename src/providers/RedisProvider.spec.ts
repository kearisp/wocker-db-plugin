import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {RedisProvider} from "./RedisProvider";
import {RedisInstance} from "../makes/RedisInstance";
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


describe("RedisProvider", () => {
    let dir: string,
        appDir: string;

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

    const make = () => new RedisProvider(new FileSystem(appDir, vol as unknown as FileSystemDriver) as any, dockerService as any);

    const instance = (params: Partial<RedisInstance.Params> = {}) => {
        return new RedisInstance({
            name: "main",
            provider: DbProvider.REDIS,
            ...params
        });
    };

    // Where the old redis plugin kept the data of an instance
    const dataDir = (name = "main") => Path.join(appDir, "plugins", "redis", name);

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        appDir = Path.join(dir, "app");

        vol.mkdirSync(appDir, {recursive: true});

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

    it("migrates the old redis plugin, is served by Redis Commander and has no backups", () => {
        const provider = make();

        expect(provider.type).toBe("redis");
        expect(provider.legacyPlugin).toBe("redis");
        expect(provider.adminTool).toBe("redis-commander");
        expect(provider.legacyBackups).toBeUndefined();
    });

    describe("adminServer", () => {
        it("connects to a local instance through the container name", () => {
            expect(make().adminServer(instance({password: "pw"}))).toEqual({
                name: "main",
                host: "redis-main.ws",
                port: 6379,
                password: "pw"
            });
        });

        it("ignores the port that is exposed on the host: the admin tool is in the same network", () => {
            expect(make().adminServer(instance({containerPort: 6380})).port).toBe(6379);
        });

        it("connects to an external instance on its own host and port", () => {
            expect(make().adminServer(instance({host: "cache.example.com", port: 6380, password: "pw"}))).toEqual({
                name: "main",
                host: "cache.example.com",
                port: 6380,
                password: "pw"
            });
        });

        it("uses the default port of an external instance that has none", () => {
            expect(make().adminServer(instance({host: "cache.example.com"})).port).toBe(6379);
        });
    });

    describe("start", () => {
        it("creates the container the way the old plugin did, with data in plugins/redis/<name>", async () => {
            await make().start(instance());

            expect(dockerService.pullImage).toHaveBeenCalledWith("redis:8.6");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "redis-main.ws",
                image: "redis:8.6",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "redis"},
                restart: "always",
                internal: true,
                volumes: [`${dataDir()}:/data`],
                cmd: undefined,
                ports: undefined
            });
            expect(vol.existsSync(dataDir())).toBe(true);
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Started main at redis-main.ws");
        });

        it("protects the server with the password", async () => {
            await make().start(instance({password: "pw"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                cmd: ["redis-server", "--requirepass", "pw"]
            }));
        });

        it("keeps the container and the data of an instance that was migrated under another name where they were", async () => {
            await make().start(instance({name: "redis-cache", containerName: "redis-cache.ws", volume: "cache"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                name: "redis-cache.ws",
                volumes: [`${dataDir("cache")}:/data`]
            }));
            expect(vol.existsSync(dataDir("redis-cache"))).toBe(false);
        });

        it("uses a named volume and exposes the port", async () => {
            await make().start(instance({storage: StorageType.VOLUME, containerPort: 6380}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-redis-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-redis-main:/data"],
                ports: ["6380:6379"]
            }));
            expect(vol.existsSync(dataDir())).toBe(false);
        });

        it("keeps an existing volume and a custom volume name", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().start(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["shared:/data"]
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(dockerService.pullImage).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);

            dockerService.getContainer.mockResolvedValue(null);

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-main.ws");
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("does not start a container that is running", async () => {
            dockerService.getContainer.mockResolvedValue(container);
            container.inspect.mockResolvedValue({State: {Running: true}});

            await make().start(instance());

            expect(container.start).not.toHaveBeenCalled();
        });

        it("refuses an external instance and a name that could leave the data directory", async () => {
            await expect(make().start(instance({host: "cache.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({name: "../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("stop", () => {
        it("removes the container and keeps the data", async () => {
            vol.mkdirSync(dataDir(), {recursive: true});

            await make().stop(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-main.ws");
            expect(vol.existsSync(dataDir())).toBe(true);
        });
    });

    describe("destroy", () => {
        it("removes the data directory of the filesystem storage, and only that one", async () => {
            vol.mkdirSync(dataDir(), {recursive: true});
            vol.mkdirSync(dataDir("other"), {recursive: true});

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-main.ws");
            expect(vol.existsSync(dataDir())).toBe(false);
            expect(vol.existsSync(dataDir("other"))).toBe(true);
        });

        it("removes the default volume and keeps a custom one", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance({storage: StorageType.VOLUME}));
            await make().destroy(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.rmVolume).toHaveBeenCalledTimes(1);
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-redis-main");
        });

        it("does not touch an external instance, and refuses a name that could leave the data directory", async () => {
            await make().destroy(instance({host: "cache.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            await expect(make().destroy(instance({name: "../../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("create", () => {
        it("asks for the storage and the port", async () => {
            prompts.promptSelect.mockResolvedValue(StorageType.VOLUME);
            prompts.promptConfirm.mockResolvedValue(true);
            prompts.promptInput.mockResolvedValue(6380);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual({
                name: "main",
                provider: "redis",
                storage: "volume",
                containerPort: 6380,
                image: "redis:8.6"
            });
            expect(prompts.promptInput).toHaveBeenCalledTimes(1);
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Container port:", default: 6379}));
        });

        it("does not ask for the password: it is optional", async () => {
            prompts.promptSelect.mockResolvedValue(StorageType.FILESYSTEM);
            prompts.promptConfirm.mockResolvedValue(false);

            const created = await make().create({name: "main"});

            expect(created.password).toBeUndefined();
            expect(prompts.promptInput).not.toHaveBeenCalled();
        });

        it("does not ask for anything that was passed", async () => {
            const created = await make().create({
                name: "main",
                password: "pw",
                storage: StorageType.FILESYSTEM,
                containerPort: 6380,
                image: "redis:7"
            });

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptSelect).not.toHaveBeenCalled();
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "redis",
                password: "pw",
                storage: "filesystem",
                containerPort: 6380,
                image: "redis:7"
            });
        });

        it("does not ask for the storage of an external instance and keeps its port", async () => {
            const created = await make().create({name: "main", host: "cache.example.com", port: 6380, password: "pw"});

            expect(prompts.promptSelect).not.toHaveBeenCalled();
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "redis",
                host: "cache.example.com",
                port: 6380,
                password: "pw",
                image: "redis:8.6"
            });
        });

        it("has no user: it drops the user name and the root password", async () => {
            const created = await make().create({
                name: "main",
                username: "u",
                rootPassword: "root",
                storage: StorageType.FILESYSTEM,
                containerPort: 6379
            });

            expect(created.username).toBeUndefined();
            expect(created.toObject()).not.toHaveProperty("rootPassword");
        });
    });

    describe("upgrade", () => {
        it("changes the image, the exposed port, the storage, the volume and the password", async () => {
            const upgraded = await make().upgrade(instance(), {
                image: "redis:7",
                containerPort: 6380,
                storage: StorageType.VOLUME,
                volume: "shared",
                password: "new"
            });

            expect(upgraded.image).toBe("redis:7");
            expect(upgraded.containerPort).toBe(6380);
            expect(upgraded.storage).toBe(StorageType.VOLUME);
            expect(upgraded.volume).toBe("shared");
            expect(upgraded.password).toBe("new");
        });

        it("forgets the volume setting when the storage changes, as it named the volume or directory of the old one", async () => {
            const upgraded = await make().upgrade(
                instance({name: "redis-cache", storage: StorageType.FILESYSTEM, volume: "cache"}),
                {storage: StorageType.VOLUME}
            );

            expect(upgraded.volume).toBe("wocker-redis-redis-cache");
        });

        it("keeps what was not passed", async () => {
            const upgraded = await make().upgrade(instance({password: "pw", containerPort: 6380}), {image: "redis:7"});

            expect(upgraded.password).toBe("pw");
            expect(upgraded.containerPort).toBe(6380);
        });

        it("refuses an unknown storage and an invalid image", async () => {
            await expect(make().upgrade(instance(), {storage: "tape" as StorageType})).rejects.toThrow("Invalid storage type");
            await expect(make().upgrade(instance(), {image: "not an image"})).rejects.toThrow("Invalid image");
        });
    });

    describe("connect", () => {
        const tool = () => {
            const exec = jest.fn<(params: any) => void>(),
                  start = jest.fn<(params: any) => void>();

            return {
                exec,
                start,
                container: {
                    exec: async (params: any) => {
                        exec(params);

                        return {
                            start: async (options: any) => {
                                start(options);

                                return "stream";
                            }
                        };
                    }
                }
            };
        };

        it("opens redis-cli with the password in the environment", async () => {
            const {container, exec, start} = tool();

            dockerService.getContainer.mockResolvedValue(container);

            await make().connect(instance({password: "pw"}));

            expect(dockerService.getContainer).toHaveBeenCalledWith("redis-main.ws");
            expect(exec).toHaveBeenCalledWith(expect.objectContaining({
                Cmd: ["redis-cli"],
                Env: ["REDISCLI_AUTH=pw"],
                AttachStdin: true,
                AttachStdout: true,
                AttachStderr: true
            }));
            expect(start).toHaveBeenCalledWith(expect.objectContaining({hijack: true, stdin: true}));
            expect(dockerService.attachStream).toHaveBeenCalledWith("stream");
        });

        it("selects the database with -n", async () => {
            const {container, exec} = tool();

            dockerService.getContainer.mockResolvedValue(container);

            await make().connect(instance(), {database: "3"});
            await make().connect(instance(), {database: 0 as any});

            expect(exec).toHaveBeenNthCalledWith(1, expect.objectContaining({Cmd: ["redis-cli", "-n", "3"], Env: []}));
            expect(exec).toHaveBeenNthCalledWith(2, expect.objectContaining({Cmd: ["redis-cli", "-n", "0"]}));
        });

        it("refuses a database that is not a number", async () => {
            const {container, exec} = tool();

            dockerService.getContainer.mockResolvedValue(container);

            await expect(make().connect(instance(), {database: "shop"})).rejects.toThrow("a Redis database is a number");
            await expect(make().connect(instance(), {database: "-1"})).rejects.toThrow("a Redis database is a number");
            expect(exec).not.toHaveBeenCalled();
        });

        it("needs a started instance", async () => {
            await expect(make().connect(instance())).rejects.toThrow("is not started");
        });

        it("tells where to connect to an external instance", async () => {
            await expect(make().connect(instance({host: "cache.example.com", port: 6380})))
                .rejects.toThrow("connect to cache.example.com:6380 with a Redis client");
            await expect(make().connect(instance({host: "cache.example.com"})))
                .rejects.toThrow("connect to cache.example.com:6379 with a Redis client");
        });
    });

    describe("what Redis does not have", () => {
        it.each([
            ["databases", (provider: RedisProvider) => provider.databases(instance())],
            ["dump", (provider: RedisProvider) => provider.dump(instance())],
            ["backup", (provider: RedisProvider) => provider.backup(instance())],
            ["backup", (provider: RedisProvider) => provider.deleteBackup(instance())],
            ["restore", (provider: RedisProvider) => provider.restore(instance())]
        ])("%s is not supported", async (action, call) => {
            await expect(call(make())).rejects.toThrow(`Provider "redis" doesn't support ${action === "databases" ? "listing databases" : action}`);
        });
    });

    describe("fromLegacy", () => {
        it("reads a config of the old plugin", () => {
            const legacy = make().fromLegacy({
                default: "cache",
                admin: {enabled: true, domain: "commander.workspace"},
                services: [
                    {name: "cache", image: "redis:7", storage: "volume", volume: "my-redis", containerPort: 6380, password: "pw"},
                    {name: "remote", host: "cache.example.com"}
                ]
            });

            expect(legacy.default).toBe("cache");
            expect(legacy.instances.map((item) => item.toObject())).toEqual([
                {
                    name: "cache",
                    provider: "redis",
                    image: "redis:7",
                    storage: "volume",
                    volume: "my-redis",
                    containerPort: 6380,
                    password: "pw"
                },
                {
                    name: "remote",
                    provider: "redis",
                    host: "cache.example.com",
                    image: "redis:8.6"
                }
            ]);
        });

        it("reads the admin settings, whose domain is now called a hostname", () => {
            expect(make().fromLegacy({admin: {enabled: true, domain: "commander.workspace"}, services: [{name: "cache"}]}).admin)
                .toEqual({enabled: true, hostname: "commander.workspace"});
            expect(make().fromLegacy({admin: {enabled: false, domain: "commander.workspace"}}).admin)
                .toEqual({enabled: false, hostname: "commander.workspace"});
        });

        it("has the admin tool enabled unless the old plugin switched it off, and with its default hostname", () => {
            expect(make().fromLegacy({admin: {}}).admin).toEqual({enabled: true, hostname: "redis-commander.workspace"});
            expect(make().fromLegacy({admin: {domain: "commander.workspace"}}).admin)
                .toEqual({enabled: true, hostname: "commander.workspace"});
        });

        it("reads the domain from the deprecated key, which the new one wins over", () => {
            expect(make().fromLegacy({adminDomain: "old.workspace"}).admin).toEqual({enabled: true, hostname: "old.workspace"});
            expect(make().fromLegacy({adminDomain: "old.workspace", admin: {domain: "new.workspace"}}).admin)
                .toEqual({enabled: true, hostname: "new.workspace"});
        });

        it("has no admin settings when the old config had none", () => {
            expect(make().fromLegacy({services: [{name: "cache"}]}).admin).toBeUndefined();
        });

        it("keeps the container name, the volume and the data directory the old plugin used", () => {
            const [cache] = make().fromLegacy({services: [{name: "cache"}]}).instances;

            expect(cache.containerName).toBe("redis-cache.ws");
            expect(cache.volume).toBe("wocker-redis-cache");
            expect(cache.storage).toBe(StorageType.FILESYSTEM);
        });

        it("understands the deprecated image and default fields", () => {
            const legacy = make().fromLegacy({
                defaultService: "b",
                services: [
                    {name: "a", imageName: "redis", imageVersion: "6"},
                    {name: "b", imageName: "redis"}
                ]
            });

            expect(legacy.default).toBe("b");
            expect(legacy.instances.map((item) => item.image)).toEqual(["redis:6", "redis"]);
        });

        it("prefers the current default field over the deprecated one", () => {
            const legacy = make().fromLegacy({default: "a", defaultService: "b", services: [{name: "a"}, {name: "b"}]});

            expect(legacy.default).toBe("a");
        });

        it("drops a default that points to a missing service", () => {
            expect(make().fromLegacy({default: "gone", services: [{name: "a"}]}).default).toBeUndefined();
        });

        it("reads an empty config", () => {
            expect(make().fromLegacy({})).toEqual({instances: []});
            expect(make().fromLegacy(undefined)).toEqual({instances: []});
        });
    });
});
