import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import {DbTestContext} from "../../test/DbTestContext";
import {MongoExpressService} from "./MongoExpressService";
import {DbConfigService} from "./DbConfigService";
import {MariadbInstance} from "../makes/MariadbInstance";
import {MongodbInstance} from "../makes/MongodbInstance";
import {MongodbProvider} from "../providers/MongodbProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";

jest.mock("@wocker/prompts", () => ({
    ...jest.requireActual<object>("@wocker/prompts"),
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("MongoExpressService", () => {
    let ctx: DbTestContext,
        dockerService: DbTestContext["dockerService"],
        proxyService: DbTestContext["proxyService"],
        dir: string;

    const make = () => ({
        configService: ctx.get(DbConfigService),
        repository: ctx.get(DbInstanceRepository),
        service: ctx.get(MongoExpressService)
    });

    // What a new process would read from the config file.
    const storedSettings = async () => {
        const fresh = await DbTestContext.build({dir});

        return fresh.get(MongoExpressService).settings;
    };

    const PER_INSTANCE = "mongo-express-{name}.workspace",
          FIXED = "mongo-express.workspace";

    const enable = (configService: DbConfigService, hostname = PER_INSTANCE) => {
        configService.config.setAdmin(DbAdminTool.MONGO_EXPRESS, {enabled: true, hostname});
    };

    const add = (repository: DbInstanceRepository, name: string, extra: Partial<MongodbInstance.Params> = {}) => {
        repository.save(new MongodbInstance({name, provider: DbProvider.MONGODB, username: "root", password: "pw", ...extra}));
    };

    const existing = async (...names: string[]) => {
        for(const name of names) {
            await ctx.create(name, {labels: {"wocker.type": "db-admin", "wocker.name": "mongo-express"}});
        }
    };

    const created = () => dockerService.createContainer.mock.calls.map(([params]) => params);
    const env = (index = 0) => created()[index].env as Record<string, string>;

    beforeEach(async () => {
        vol.reset();
        dir = "/wocker";

        jest.resetAllMocks();

        ctx = await DbTestContext.build({dir});
        ({dockerService, proxyService} = ctx);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("is an admin tool called mongo-express, which MongoDB declares as its own", () => {
        expect(make().service.tool).toBe("mongo-express");
        expect(ctx.get(MongodbProvider).adminTool).toBe(make().service.tool);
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
            await ctx.run("mongodb-docs.ws");

            await service.start();

            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts a container for a running instance, which it logs in to as the user of the instance", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "docs");
            await ctx.run("mongodb-docs.ws");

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
            expect(await ctx.status("mongo-express-docs.workspace")).toBe("running");
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(ctx.stdout).toContain("Mongo Express started at http://mongo-express-docs.workspace\n");
        });

        it("escapes the user and the password in the address", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "docs", {username: "us er", password: "p@ss:w/rd?#%"});
            await ctx.run("mongodb-docs.ws");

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
            repository.save(new MariadbInstance({name: "main", provider: DbProvider.MARIADB}));
            add(repository, "docs");
            add(repository, "stopped");
            await ctx.run("mariadb-main.ws", "mongodb-docs.ws");

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["mongo-express-docs.workspace"]);
        });

        describe("a container for every instance", () => {
            it("starts one for each, named after the instance, and the proxy once", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "docs");
                add(repository, "shop");
                await ctx.run("mongodb-docs.ws", "mongodb-shop.ws");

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
                await ctx.run("mongodb-docs.ws");
                await existing("mongo-express-docs.workspace", "mongo-express-destroyed.workspace");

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
                await ctx.run("mongodb-docs.ws", "mongodb-shop.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["mongo-express.workspace"]);
                expect(ctx.stdout).toContain(
                    "Mongo Express shows \"docs\" only: the hostname has no {name}, so there is one container. Not shown: shop\n"
                );
            });
        });
    });

    describe("stop", () => {
        it("removes all its containers", async () => {
            const {service} = make();

            await existing("mongo-express-docs.workspace", "mongo-express-shop.workspace");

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

            expect(await storedSettings()).toEqual({enabled: true, hostname: "mongo-express-{name}.workspace"});
            expect(created().map((params) => params.name)).toEqual(["mongo-express-remote.workspace"]);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);
            await existing("mongo-express-docs.workspace");

            await service.configure({disable: true});

            expect((await storedSettings()).enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("mongo-express-docs.workspace");
        });

        it("asks for the hostname when nothing is passed", async () => {
            prompts.promptInput.mockResolvedValue("asked-{name}.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({default: "mongo-express-{name}.workspace"}));
            expect((await storedSettings()).hostname).toBe("asked-{name}.workspace");
        });
    });
});
