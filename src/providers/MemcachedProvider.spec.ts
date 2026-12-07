import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {MemcachedProvider} from "./MemcachedProvider";
import {DbInstance} from "../makes/DbInstance";
import {MemcachedInstance} from "../makes/MemcachedInstance";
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


describe("MemcachedProvider", () => {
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
        rmVolume: jest.fn<(name: string) => Promise<void>>()
    };

    const make = () => new MemcachedProvider(dockerService as any);

    const instance = (params: Partial<DbInstance.Params> = {}) => {
        return new MemcachedInstance({
            name: "main",
            provider: DbProvider.MEMCACHED,
            ...params
        });
    };

    beforeEach(() => {
        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("migrates the old memcached plugin and has no admin tool or backups", () => {
        const provider = make();

        expect(provider.type).toBe("memcached");
        expect(provider.legacyPlugin).toBe("memcached");
        expect(provider.adminTool).toBeUndefined();
        expect(provider.legacyBackups).toBeUndefined();
    });

    describe("start", () => {
        it("creates the container the way the old plugin did: no volume and no environment", async () => {
            await make().start(instance());

            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "memcached-main.ws",
                image: "memcached:1.6-alpine",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "memcached"},
                restart: "always",
                ports: undefined
            });
            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Started main at memcached-main.ws");
        });

        it("uses the image of the instance and exposes the port", async () => {
            await make().start(instance({image: "memcached:1.6", containerPort: 11212}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                image: "memcached:1.6",
                ports: ["11212:11211"]
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);

            dockerService.getContainer.mockResolvedValue(null);

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("memcached-main.ws");
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("does not start a container that is running", async () => {
            dockerService.getContainer.mockResolvedValue(container);
            container.inspect.mockResolvedValue({State: {Running: true}});

            await make().start(instance());

            expect(container.start).not.toHaveBeenCalled();
        });

        it("refuses an external instance", async () => {
            await expect(make().start(instance({host: "cache.example.com"}))).rejects.toThrow("is external");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });
    });

    describe("stop", () => {
        it("removes the container", async () => {
            await make().stop(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("memcached-main.ws");
        });
    });

    describe("destroy", () => {
        it("removes the container and has no data to delete", async () => {
            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("memcached-main.ws");
            expect(dockerService.hasVolume).not.toHaveBeenCalled();
            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });

        it("does not touch an external instance", async () => {
            await make().destroy(instance({host: "cache.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
        });
    });

    describe("create", () => {
        it("asks for the port", async () => {
            prompts.promptConfirm.mockResolvedValue(true);
            prompts.promptInput.mockResolvedValue(11212);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual(expect.objectContaining({
                name: "main",
                provider: "memcached",
                containerPort: 11212
            }));
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Container port:", default: 11211}));
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("does not ask for the storage, the image or a password: there are none", async () => {
            prompts.promptConfirm.mockResolvedValue(false);

            const created = await make().create({name: "main"});

            expect(created.storage).toBeUndefined();
            expect(created.image).toBe("memcached:1.6-alpine");
            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("does not ask for anything that was passed", async () => {
            const created = await make().create({name: "main", image: "memcached:1.6", containerPort: 11212});

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(created.image).toBe("memcached:1.6");
            expect(created.containerPort).toBe(11212);
        });

        it.each([
            ["an external host", {host: "cache.example.com"}, "no external instances"],
            ["a port of an external host", {port: 11211}, "no external instances"],
            ["a user name", {username: "app"}, "no users and no passwords"],
            ["a password", {password: "pw"}, "no users and no passwords"],
            ["a root password", {rootPassword: "pw"}, "no users and no passwords"],
            ["a storage", {storage: StorageType.VOLUME}, "no storage to choose"],
            ["a volume", {volume: "custom"}, "no storage to choose"]
        ])("refuses %s, instead of dropping it unnoticed", async (_what, extra, message) => {
            await expect(make().create({name: "main", containerPort: 11211, ...extra})).rejects.toThrow(message);
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
        });
    });

    describe("upgrade", () => {
        it("changes the image and the exposed port", async () => {
            const upgraded = await make().upgrade(instance(), {image: "memcached:1.6", containerPort: 11212});

            expect(upgraded.image).toBe("memcached:1.6");
            expect(upgraded.containerPort).toBe(11212);
        });

        it("keeps what was not passed", async () => {
            const upgraded = await make().upgrade(instance({containerPort: 11212}), {image: "memcached:1.6"});

            expect(upgraded.containerPort).toBe(11212);
        });

        it("refuses an invalid image, a password, a storage and a volume", async () => {
            await expect(make().upgrade(instance(), {image: "not an image"})).rejects.toThrow("Invalid image");
            await expect(make().upgrade(instance(), {password: "pw"})).rejects.toThrow("no users and no passwords");
            await expect(make().upgrade(instance(), {storage: StorageType.VOLUME})).rejects.toThrow("no storage to choose");
            await expect(make().upgrade(instance(), {volume: "custom"})).rejects.toThrow("no storage to choose");
        });
    });

    describe("what Memcached does not have", () => {
        it.each([
            ["a client", (provider: MemcachedProvider) => provider.connect()],
            ["listing databases", (provider: MemcachedProvider) => provider.databases(instance())],
            ["dump", (provider: MemcachedProvider) => provider.dump(instance())],
            ["backup", (provider: MemcachedProvider) => provider.backup(instance())],
            ["backup", (provider: MemcachedProvider) => provider.deleteBackup(instance())],
            ["restore", (provider: MemcachedProvider) => provider.restore(instance())],
            ["an admin tool", async (provider: MemcachedProvider) => provider.adminServer(instance())]
        ])("%s is not supported", async (action, call) => {
            await expect(call(make())).rejects.toThrow(`Provider "memcached" doesn't support ${action}`);
        });
    });

    describe("fromLegacy", () => {
        it("reads a config of the old plugin, and leaves its admin host out, which it never used", () => {
            const legacy = make().fromLegacy({
                adminHost: "dbadmin-memcached.workspace",
                default: "cache",
                services: [
                    {name: "cache", image: "memcached:1.6"},
                    {name: "plain"}
                ]
            });

            expect(legacy.default).toBe("cache");
            expect(legacy.admin).toBeUndefined();
            expect(legacy.instances.map((item) => item.toObject())).toEqual([
                expect.objectContaining({name: "cache", provider: "memcached", image: "memcached:1.6"}),
                expect.objectContaining({name: "plain", provider: "memcached", image: "memcached:latest"})
            ]);
        });

        it("keeps the container name the old plugin used, and gives the instance no storage", () => {
            const [cache] = make().fromLegacy({services: [{name: "cache"}]}).instances;

            expect(cache.containerName).toBe("memcached-cache.ws");
            expect(cache.storage).toBeUndefined();
            expect(cache.image).toBe("memcached:latest");
        });

        it("understands the deprecated image fields", () => {
            const legacy = make().fromLegacy({
                services: [
                    {name: "a", imageName: "memcached", imageVersion: "1.5"},
                    {name: "b", imageName: "memcached"},
                    {name: "c", image: "memcached:1.6", imageName: "other", imageVersion: "2"}
                ]
            });

            expect(legacy.instances.map((item) => item.image)).toEqual(["memcached:1.5", "memcached", "memcached:1.6"]);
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
