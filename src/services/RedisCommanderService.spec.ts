import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {RedisCommanderService} from "./RedisCommanderService";
import {AdminServerService} from "./AdminServerService";
import {DbConfigService} from "./DbConfigService";
import {RedisInstance} from "../makes/RedisInstance";
import {RedisProvider} from "../providers/RedisProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("RedisCommanderService", () => {
    let dir: string;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        pullImage: jest.fn<(tag: string) => Promise<void>>()
    };

    const proxyService = {
        start: jest.fn<() => Promise<void>>()
    };

    const redisProvider = new RedisProvider({} as any, {} as any);

    // Another provider that is served by a different admin tool and must not show up in Redis Commander.
    const mariadbProvider = {
        type: "mariadb",
        adminTool: DbAdminTool.PHPMYADMIN,
        make: (params: any) => ({
            ...params,
            containerName: `mariadb-${params.name}.ws`,
            isExternal: !!params.host,
            toObject: () => params
        }),
        adminServer: (instance: any) => ({name: instance.name, host: instance.containerName})
    };

    const providers = [mariadbProvider, redisProvider];

    const make = () => {
        const configService = new DbConfigService({fs: new FileSystem(Path.join(dir, "plugins", "db"), vol as unknown as FileSystemDriver)} as any),
              registry = {
                  has: (type: string) => providers.some((provider) => provider.type === type),
                  get: (type: string) => providers.find((provider) => provider.type === type),
                  all: () => providers
              },
              repository = new DbInstanceRepository(configService, registry as any);

        return {
            configService,
            repository,
            service: new RedisCommanderService(
                dockerService as any,
                proxyService as any,
                configService,
                new AdminServerService(dockerService as any, repository, registry as any)
            )
        };
    };

    const enable = (configService: DbConfigService, hostname = "commander.workspace") => {
        configService.config.setAdmin(DbAdminTool.REDIS_COMMANDER, {enabled: true, hostname});
    };

    const add = (repository: DbInstanceRepository, name: string, extra: Partial<RedisInstance.Params> = {}) => {
        repository.save(new RedisInstance({name, provider: DbProvider.REDIS, ...extra}));
    };

    // The containers of the instances, which are not the one of the admin tool.
    const running = (...names: string[]) => {
        const instanceContainer = {inspect: async () => ({State: {Running: true}})};

        dockerService.getContainer.mockImplementation(async (name) => names.includes(name) ? instanceContainer : null);
    };

    const hosts = () => dockerService.createContainer.mock.calls[0][0].env.REDIS_HOSTS as string;

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";

        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("is an admin tool called redis-commander, which Redis declares as its own", () => {
        expect(make().service.tool).toBe("redis-commander");
        expect(redisProvider.adminTool).toBe(make().service.tool);
    });

    describe("settings", () => {
        it("is disabled by default and has the hostname of the old plugin", () => {
            expect(make().service.settings).toEqual({enabled: false, hostname: "redis-commander.workspace"});
        });

        it("reads the stored settings", () => {
            const {service, configService} = make();

            enable(configService);

            expect(service.settings).toEqual({enabled: true, hostname: "commander.workspace"});
        });
    });

    describe("start", () => {
        it("does nothing while it is disabled", async () => {
            const {service, repository} = make();

            add(repository, "cache");
            running("redis-cache.ws");

            await service.start();

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts the container for the running instances", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "cache");
            running("redis-cache.ws");

            await service.start();

            expect(dockerService.pullImage).toHaveBeenCalledWith("rediscommander/redis-commander:latest");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "commander.workspace",
                image: "rediscommander/redis-commander:latest",
                restart: "always",
                internal: true,
                env: {
                    VIRTUAL_HOST: "commander.workspace",
                    VIRTUAL_PORT: "8081",
                    REDIS_HOSTS: "cache:redis-cache.ws:6379"
                }
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Redis Commander started at http://commander.workspace");
        });

        it("removes the container of the previous run before it creates a new one", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "cache");
            running("redis-cache.ws");

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("commander.workspace");
            expect(dockerService.removeContainer.mock.invocationCallOrder[0])
                .toBeLessThan(dockerService.createContainer.mock.invocationCallOrder[0]);
        });

        it("passes the password and the port of an instance", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "cache", {password: "pw"});
            add(repository, "remote", {host: "cache.example.com", port: 6380, password: "secret"});
            add(repository, "plain", {host: "plain.example.com"});
            running("redis-cache.ws");

            await service.start();

            expect(hosts()).toBe([
                "cache:redis-cache.ws:6379:0:pw",
                "remote:cache.example.com:6380:0:secret",
                "plain:plain.example.com:6379"
            ].join(","));
        });

        it("lists the running instances first, then the external ones, and skips the stopped ones", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "cache.example.com"});
            add(repository, "stopped");
            add(repository, "cache");
            running("redis-cache.ws");

            await service.start();

            expect(hosts()).toBe("cache:redis-cache.ws:6379,remote:cache.example.com:6379");
        });

        it("skips an instance whose container exists but is not running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "cache");
            add(repository, "remote", {host: "cache.example.com"});
            dockerService.getContainer.mockImplementation(async (name) => {
                return name === "redis-cache.ws" ? {inspect: async () => ({State: {Running: false}})} : null;
            });

            await service.start();

            expect(hosts()).toBe("remote:cache.example.com:6379");
        });

        it("shows the instances of Redis only", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            repository.save(mariadbProvider.make({name: "main", provider: "mariadb"}) as any);
            add(repository, "cache");
            running("mariadb-main.ws", "redis-cache.ws");

            await service.start();

            expect(hosts()).toBe("cache:redis-cache.ws:6379");
        });

        it("starts for external instances alone", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "cache.example.com"});

            await service.start();

            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("removes the container when there is nothing to show", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "cache");

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("commander.workspace");
            expect(dockerService.pullImage).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it.each([
            ["password", {host: "bad.example.com", password: "a:b"}],
            ["password", {host: "bad.example.com", password: "a,b"}],
            ["host", {host: "::1"}]
        ])("leaves out an instance whose %s would break the list, and says so", async (_what, extra) => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "bad", extra);
            add(repository, "good", {host: "good.example.com"});

            await service.start();

            expect(hosts()).toBe("good:good.example.com:6379");
            expect(console.info).toHaveBeenCalledWith(expect.stringContaining("can't show \"bad\""));
        });

        it("does not start a second time a container that is running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "cache.example.com"});
            container.inspect.mockResolvedValue({State: {Running: true}});

            await service.start();

            expect(container.start).not.toHaveBeenCalled();
            expect(proxyService.start).not.toHaveBeenCalled();
        });

        it("also removes the container of the old plugin when the hostname is not the default one", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "cache.example.com"});

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("commander.workspace");
            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-commander.workspace");
        });

        it("removes the container of the default hostname once", async () => {
            const {service, configService, repository} = make();

            enable(configService, "redis-commander.workspace");
            add(repository, "remote", {host: "cache.example.com"});

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledTimes(1);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-commander.workspace");
        });
    });

    describe("stop", () => {
        it("removes the container", async () => {
            const {service, configService} = make();

            enable(configService);

            await service.stop();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("commander.workspace");
            expect(dockerService.removeContainer).toHaveBeenCalledWith("redis-commander.workspace");
        });
    });

    describe("configure", () => {
        it("stores the settings and starts the tool when it gets enabled", async () => {
            const {service, repository} = make();

            add(repository, "remote", {host: "cache.example.com"});

            await service.configure({hostname: "commander.workspace", enable: true});

            expect(make().service.settings).toEqual({enabled: true, hostname: "commander.workspace"});
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);

            await service.configure({disable: true});

            expect(make().service.settings.enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("commander.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("removes the container that has the old hostname when the hostname changes", async () => {
            const {service, configService} = make();

            enable(configService, "old.workspace");

            await service.configure({hostname: "new.workspace"});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("old.workspace");
            expect(make().service.settings).toEqual({enabled: true, hostname: "new.workspace"});
        });

        it("asks for the hostname when nothing is passed", async () => {
            prompts.promptInput.mockResolvedValue("asked.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({default: "redis-commander.workspace"}));
            expect(make().service.settings.hostname).toBe("asked.workspace");
        });

        it("does not ask when it is only switched", async () => {
            await make().service.configure({enable: true});

            expect(prompts.promptInput).not.toHaveBeenCalled();
        });

        it("refuses to enable and disable at once", async () => {
            await expect(make().service.configure({enable: true, disable: true})).rejects.toThrow("Pass either --enable or --disable");
        });
    });
});
