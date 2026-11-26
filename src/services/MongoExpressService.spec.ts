import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {MongoExpressService} from "./MongoExpressService";
import {AdminServerService} from "./AdminServerService";
import {DbConfigService} from "./DbConfigService";
import {MongodbInstance} from "../makes/MongodbInstance";
import {MongodbProvider} from "../providers/MongodbProvider";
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


describe("MongoExpressService", () => {
    let dir: string;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        listContainer: jest.fn<(params: any) => Promise<any[]>>(),
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        pullImage: jest.fn<(tag: string) => Promise<void>>()
    };

    const proxyService = {
        start: jest.fn<() => Promise<void>>()
    };

    const mongodbProvider = new MongodbProvider({} as any, {} as any);

    // Another provider that is served by a different admin tool and must not show up in mongo-express.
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

    const providers = [mariadbProvider, mongodbProvider];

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
            service: new MongoExpressService(
                dockerService as any,
                proxyService as any,
                configService,
                new AdminServerService(dockerService as any, repository, registry as any)
            )
        };
    };

    const PER_INSTANCE = "mongo-express-{name}.workspace",
          FIXED = "mongo-express.workspace";

    const enable = (configService: DbConfigService, hostname = PER_INSTANCE) => {
        configService.config.setAdmin(DbAdminTool.MONGO_EXPRESS, {enabled: true, hostname});
    };

    const add = (repository: DbInstanceRepository, name: string, extra: Partial<MongodbInstance.Params> = {}) => {
        repository.save(new MongodbInstance({name, provider: DbProvider.MONGODB, username: "root", password: "pw", ...extra}));
    };

    // The containers of the instances, which are not the ones of the admin tool.
    const running = (...names: string[]) => {
        const instanceContainer = {inspect: async () => ({State: {Running: true}})};

        dockerService.getContainer.mockImplementation(async (name) => names.includes(name) ? instanceContainer : null);
    };

    const existing = (...names: string[]) => {
        dockerService.listContainer.mockResolvedValue(names.map((name) => ({Names: [`/${name}`]})));
    };

    const created = () => dockerService.createContainer.mock.calls.map(([params]) => params);
    const env = (index = 0) => created()[index].env as Record<string, string>;

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";

        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.listContainer.mockResolvedValue([]);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("is an admin tool called mongo-express, which MongoDB declares as its own", () => {
        expect(make().service.tool).toBe("mongo-express");
        expect(mongodbProvider.adminTool).toBe(make().service.tool);
    });

    describe("settings", () => {
        it("is disabled by default and has a hostname for every instance", () => {
            expect(make().service.settings).toEqual({enabled: false, hostname: "mongo-express-{name}.workspace"});
        });

        it("reads the stored settings", () => {
            const {service, configService} = make();

            enable(configService, "me.workspace");

            expect(service.settings).toEqual({enabled: true, hostname: "me.workspace"});
        });
    });

    describe("start", () => {
        it("does nothing while it is disabled", async () => {
            const {service, repository} = make();

            add(repository, "docs");
            running("mongodb-docs.ws");

            await service.start();

            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts a container for a running instance, which it logs in to as the user of the instance", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "docs");
            running("mongodb-docs.ws");

            await service.start();

            expect(dockerService.pullImage).toHaveBeenCalledWith("mongo-express:latest");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "mongo-express-docs.workspace",
                image: "mongo-express:latest",
                restart: "always",
                internal: true,
                labels: {"wocker.type": "db-admin", "wocker.name": "mongo-express", "wocker.hash": expect.any(String)},
                env: {
                    VIRTUAL_HOST: "mongo-express-docs.workspace",
                    VIRTUAL_PORT: "8081",
                    ME_CONFIG_BASICAUTH: "false",
                    ME_CONFIG_MONGODB_ENABLE_ADMIN: "true",
                    ME_CONFIG_MONGODB_URL: "mongodb://root:pw@mongodb-docs.ws:27017"
                }
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Mongo Express started at http://mongo-express-docs.workspace");
        });

        it("escapes the user and the password in the address", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "docs", {username: "us er", password: "p@ss:w/rd?#%"});
            running("mongodb-docs.ws");

            await service.start();

            expect(env().ME_CONFIG_MONGODB_URL).toBe("mongodb://us%20er:p%40ss%3Aw%2Frd%3F%23%25@mongodb-docs.ws:27017");
        });

        it("connects to an external instance on its own host and port, with or without a user", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "mongo.example.com", port: 27018});
            add(repository, "open", {host: "open.example.com", username: undefined, password: undefined});
            add(repository, "named", {host: "named.example.com", password: undefined});

            await service.start();

            expect(created().map((params) => params.env.ME_CONFIG_MONGODB_URL)).toEqual([
                "mongodb://root:pw@mongo.example.com:27018",
                "mongodb://open.example.com:27017",
                "mongodb://root@named.example.com:27017"
            ]);
        });

        it("shows the instances of MongoDB only, and skips the ones that are not running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            repository.save(mariadbProvider.make({name: "main", provider: "mariadb"}) as any);
            add(repository, "docs");
            add(repository, "stopped");
            running("mariadb-main.ws", "mongodb-docs.ws");

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["mongo-express-docs.workspace"]);
        });

        describe("a container for every instance", () => {
            it("starts one for each, named after the instance, and the proxy once", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "docs");
                add(repository, "shop");
                running("mongodb-docs.ws", "mongodb-shop.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual([
                    "mongo-express-docs.workspace",
                    "mongo-express-shop.workspace"
                ]);
                expect(created().map((params) => params.env.ME_CONFIG_MONGODB_URL)).toEqual([
                    "mongodb://root:pw@mongodb-docs.ws:27017",
                    "mongodb://root:pw@mongodb-shop.ws:27017"
                ]);
                expect(dockerService.pullImage).toHaveBeenCalledTimes(1);
                expect(proxyService.start).toHaveBeenCalledTimes(1);
            });

            it("removes the containers of the previous run, also of the instances that are gone", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "docs");
                running("mongodb-docs.ws");
                existing("mongo-express-docs.workspace", "mongo-express-destroyed.workspace");

                await service.start();

                expect(dockerService.listContainer).toHaveBeenCalledWith({
                    all: true,
                    label: {"wocker.type": "db-admin", "wocker.name": "mongo-express"}
                });
                expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-docs.workspace");
                expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-destroyed.workspace");
                expect(created().map((params) => params.name)).toEqual(["mongo-express-docs.workspace"]);
            });
        });

        describe("a hostname without the placeholder", () => {
            it("shows the first instance only, and says which are left out", async () => {
                const {service, configService, repository} = make();

                enable(configService, FIXED);
                add(repository, "docs");
                add(repository, "shop");
                running("mongodb-docs.ws", "mongodb-shop.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["mongo-express.workspace"]);
                expect(console.info).toHaveBeenCalledWith(
                    "Mongo Express shows \"docs\" only: the hostname has no {name}, so there is one container. Not shown: shop"
                );
            });
        });
    });

    describe("stop", () => {
        it("removes all its containers", async () => {
            const {service} = make();

            existing("mongo-express-docs.workspace", "mongo-express-shop.workspace");

            await service.stop();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-docs.workspace");
            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-shop.workspace");
        });
    });

    describe("configure", () => {
        it("stores the settings and starts the tool when it gets enabled", async () => {
            const {service, repository} = make();

            add(repository, "remote", {host: "mongo.example.com"});

            await service.configure({enable: true});

            expect(make().service.settings).toEqual({enabled: true, hostname: "mongo-express-{name}.workspace"});
            expect(created().map((params) => params.name)).toEqual(["mongo-express-remote.workspace"]);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);
            existing("mongo-express-docs.workspace");

            await service.configure({disable: true});

            expect(make().service.settings.enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-docs.workspace");
        });

        it("asks for the hostname when nothing is passed", async () => {
            prompts.promptInput.mockResolvedValue("asked-{name}.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({default: "mongo-express-{name}.workspace"}));
            expect(make().service.settings.hostname).toBe("asked-{name}.workspace");
        });
    });
});
