import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {StdinService} from "@wocker/core";
import {vol} from "memfs";
import {DbTestContext} from "../../test/DbTestContext";
import {DbAdminRegistry} from "./DbAdminRegistry";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {DbService} from "./DbService";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";

jest.mock("@wocker/prompts", () => ({
    ...jest.requireActual<object>("@wocker/prompts"),
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
    promptSelect: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("DbService", () => {
    let dir: string;

    const fakeProvider = (type: string, adminTool?: string) => ({
        type,
        adminTool,
        make: (params: any) => ({
            ...params,
            image: "img",
            storage: "filesystem",
            containerName: `${type}-${params.name}.ws`,
            isExternal: !!params.host,
            toObject: () => params
        }),
        create: jest.fn<(params: any) => Promise<any>>(),
        upgrade: jest.fn<(instance: any, params: any) => Promise<any>>(),
        start: jest.fn<(instance: any, options: any) => Promise<void>>(),
        stop: jest.fn<(instance: any) => Promise<void>>(),
        destroy: jest.fn<(instance: any) => Promise<void>>(),
        connect: jest.fn<(instance: any, options: any) => Promise<void>>(),
        databases: jest.fn<(instance: any) => Promise<string[]>>()
    });

    const mariadb = fakeProvider("mariadb", "phpmyadmin"),
          pgsql = fakeProvider("pgsql", "pgadmin"),
          cache = fakeProvider("cache");

    const adminTool = () => ({
        start: jest.fn<() => Promise<void>>(),
        configure: jest.fn<(params: any) => Promise<void>>()
    });

    const phpMyAdmin = adminTool(),
          pgAdmin = adminTool();

    const adminTools: Record<string, ReturnType<typeof adminTool>> = {phpmyadmin: phpMyAdmin, pgadmin: pgAdmin};

    const adminRegistry = {
        has: (tool: string) => tool in adminTools,
        get: (tool: string) => adminTools[tool],
        tools: () => Object.keys(adminTools)
    };

    const providers: Record<string, ReturnType<typeof fakeProvider>> = {mariadb, pgsql, cache};

    const registry = {
        has: (type: string) => type in providers,
        get: (type: string) => {
            if(!(type in providers)) {
                throw new Error(`Database provider "${type}" not found`);
            }

            return providers[type];
        },
        all: () => Object.values(providers)
    };

    const stdinService = {isTTY: false};

    // A context of its own every time: it reads what is in the config file, as a new process would.
    const make = async () => {
        const ctx = await DbTestContext.build({
            dir,
            overrides: [
                [DbProviderRegistry, registry],
                [DbAdminRegistry, adminRegistry],
                [StdinService, stdinService]
            ]
        });

        return {
            ctx,
            repository: ctx.get(DbInstanceRepository),
            service: ctx.get(DbService)
        };
    };

    const add = (repository: DbInstanceRepository, provider: string, name: string, extra: object = {}) => {
        repository.save(providers[provider].make({name, provider, ...extra}) as any);
    };

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        stdinService.isTTY = false;

        jest.resetAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    describe("resolve", () => {
        it("finds an instance by name", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            expect(await service.resolve("main")).toMatchObject({name: "main", provider: "mariadb"});
        });

        it("fails when the instance does not exist", async () => {
            const {service} = await make();

            await expect(service.resolve("nope")).rejects.toThrow("Instance \"nope\" not found");
            await expect(service.resolve("nope", "mariadb")).rejects.toThrow("Instance \"nope\" not found");
        });

        it("checks the provider of a named instance", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            expect(await service.resolve("main", "mariadb")).toMatchObject({provider: "mariadb"});
            await expect(service.resolve("main", "pgsql")).rejects.toThrow("Instance \"main\" is a MariaDB instance, not PostgreSQL");
        });

        it("rejects an unknown provider", async () => {
            await expect((await make()).service.resolve("main", "oracle")).rejects.toThrow("Database provider \"oracle\" not found");
        });

        it("uses the default instance, the first one that was created", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "first");
            add(repository, "pgsql", "second");

            expect(await service.resolve()).toMatchObject({name: "first", provider: "mariadb"});
        });

        it("explains what to do when there is no default instance", async () => {
            await expect((await make()).service.resolve()).rejects.toThrow("No default instance");
        });

        it("uses the default instance when it is of the given provider", async () => {
            const {service, repository} = await make();

            add(repository, "pgsql", "a");
            add(repository, "pgsql", "b");

            expect(await service.resolve(undefined, "pgsql")).toMatchObject({name: "a"});
        });

        it("uses the only instance of the given provider when the default is of another one", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "a");
            add(repository, "pgsql", "b");

            expect(await service.resolve(undefined, "pgsql")).toMatchObject({name: "b", provider: "pgsql"});
        });

        it("says so when the given provider has no instances", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "a");

            await expect(service.resolve(undefined, "pgsql")).rejects.toThrow("No PostgreSQL instances");
        });

        it("needs the name when the provider has several instances and the default is of another one", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "a");
            add(repository, "pgsql", "b");
            add(repository, "pgsql", "c");

            await expect(service.resolve(undefined, "pgsql", false))
                .rejects.toThrow("Pass the instance name: there are several PostgreSQL instances and none of them is the default one");
        });

        it("asks which instance of the provider to use in a terminal", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "a");
            add(repository, "pgsql", "b");
            add(repository, "pgsql", "c");

            stdinService.isTTY = true;
            prompts.promptSelect.mockResolvedValue("c");

            expect(await service.resolve(undefined, "pgsql")).toMatchObject({name: "c", provider: "pgsql"});
            expect(prompts.promptSelect).toHaveBeenCalledWith(expect.objectContaining({options: ["b", "c"]}));
        });
    });

    describe("create", () => {
        it("saves what the provider returns, under a valid free name", async () => {
            const {service, repository} = await make();

            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));

            const message = await service.create({name: "main", provider: "mariadb", username: "app"});

            expect(mariadb.create).toHaveBeenCalledWith({name: "main", username: "app"});
            expect(repository.has("main")).toBe(true);
            expect(message).toBe("Created MariaDB instance \"main\"");
        });

        it("asks for another name when the given one is invalid or taken", async () => {
            const {ctx, service, repository} = await make();

            add(repository, "mariadb", "taken");
            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));
            prompts.promptInput.mockResolvedValue("fresh");

            await service.create({name: "../x", provider: "mariadb"});
            await service.create({name: "taken", provider: "mariadb"});

            expect(prompts.promptInput).toHaveBeenCalledTimes(2);
            expect(mariadb.create).toHaveBeenNthCalledWith(1, {name: "fresh"});
            expect(ctx.stdout).toContain("is invalid");
            expect(ctx.stdout).toContain("Instance \"taken\" already exists (MariaDB)\n");
        });

        it("asks for another name when an instance of another provider has it", async () => {
            const {ctx, service, repository} = await make();

            add(repository, "pgsql", "main");
            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));
            prompts.promptInput.mockResolvedValue("other");

            await service.create({name: "main", provider: "mariadb"});

            expect(ctx.stdout).toContain("Instance \"main\" already exists (PostgreSQL)\n");
            expect(mariadb.create).toHaveBeenCalledWith({name: "other"});
            expect(repository.list().map((i) => [i.provider, i.name])).toEqual([["pgsql", "main"], ["mariadb", "other"]]);
        });

        it("does not let the prompted name be one that another provider has", async () => {
            const {service, repository} = await make();

            add(repository, "pgsql", "main");
            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));
            prompts.promptInput.mockResolvedValue("other");

            await service.create({provider: "mariadb"});

            const {validate} = prompts.promptInput.mock.calls[0][0];

            expect(validate("main")).toBe("Instance \"main\" already exists (PostgreSQL)");
            expect(validate("free")).toBe(true);
        });

        it("rebuilds the admin tool right away only for an external instance", async () => {
            const {service} = await make();

            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));

            await service.create({name: "local", provider: "mariadb"});

            expect(phpMyAdmin.start).not.toHaveBeenCalled();

            await service.create({name: "remote", provider: "mariadb", host: "db.example.com"});

            expect(phpMyAdmin.start).toHaveBeenCalledTimes(1);
        });
    });

    describe("destroy", () => {
        it("refuses to destroy the default instance without --force", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            await expect(service.destroy({name: "main", yes: true})).rejects.toThrow("Can't destroy default instance");
            expect(mariadb.destroy).not.toHaveBeenCalled();
        });

        it("destroys the default instance with --force", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            await service.destroy({name: "main", yes: true, force: true});

            expect(mariadb.destroy).toHaveBeenCalledTimes(1);
            expect((await make()).repository.list()).toEqual([]);
            expect((await make()).repository.getDefault()).toBeUndefined();
        });

        it("destroys another instance and rebuilds the admin tool without it", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");
            add(repository, "mariadb", "other");

            await service.destroy({name: "other", yes: true});

            expect(phpMyAdmin.start).toHaveBeenCalledTimes(1);
            expect((await make()).repository.list().map((i) => i.name)).toEqual(["main"]);
        });

        it("keeps everything when the confirmation is declined", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");
            add(repository, "mariadb", "other");
            prompts.promptConfirm.mockResolvedValue(false);

            await expect(service.destroy({name: "other"})).rejects.toThrow("Aborted");
            expect(mariadb.destroy).not.toHaveBeenCalled();
            expect((await make()).repository.list()).toHaveLength(2);
        });
    });

    describe("use", () => {
        it("makes an instance of any provider the default one", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "a");
            add(repository, "mariadb", "b");
            add(repository, "pgsql", "c");

            await service.use("c");

            expect((await make()).repository.getDefault()?.name).toBe("c");

            await service.use("b");

            expect((await make()).repository.getDefault()?.name).toBe("b");
        });

        it("shows the default instance", async () => {
            const {service, repository} = await make();

            add(repository, "pgsql", "c");
            add(repository, "mariadb", "a");

            expect(await service.use()).toBe("c (PostgreSQL)");
        });

        it("says so when there is no default", async () => {
            expect(await (await make()).service.use()).toBe("No default instance");
        });
    });

    describe("start and stop", () => {
        it("starts the resolved instance and rebuilds the admin tool", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            await service.start({name: "main", restart: true});

            expect(mariadb.start).toHaveBeenCalledWith(expect.objectContaining({name: "main"}), {restart: true});
            expect(phpMyAdmin.start).toHaveBeenCalledTimes(1);
        });

        it("creates an instance first when there are none", async () => {
            const {service, repository} = await make();

            mariadb.create.mockImplementation(async (params) => mariadb.make({...params, provider: "mariadb"}));
            prompts.promptInput.mockResolvedValue("first");

            await service.start({provider: "mariadb"});

            expect(repository.has("first")).toBe(true);
            expect(mariadb.start).toHaveBeenCalledWith(expect.objectContaining({name: "first"}), {restart: undefined});
        });

        it("stops the resolved instance and rebuilds the admin tool", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");

            await service.stop("main");

            expect(mariadb.stop).toHaveBeenCalledWith(expect.objectContaining({name: "main"}));
            expect(phpMyAdmin.start).toHaveBeenCalledTimes(1);
        });

        it("rebuilds the admin tool of the provider, and only that one", async () => {
            const {service, repository} = await make();

            add(repository, "pgsql", "main");

            await service.start({name: "main"});
            await service.stop("main");

            expect(pgAdmin.start).toHaveBeenCalledTimes(2);
            expect(phpMyAdmin.start).not.toHaveBeenCalled();
        });

        it("leaves the admin tools alone for a provider that has none", async () => {
            const {service, repository} = await make();

            add(repository, "cache", "main");

            await service.start({name: "main"});
            await service.stop("main");

            expect(cache.start).toHaveBeenCalledTimes(1);
            expect(cache.stop).toHaveBeenCalledTimes(1);
            expect(phpMyAdmin.start).not.toHaveBeenCalled();
            expect(pgAdmin.start).not.toHaveBeenCalled();
        });
    });

    describe("list", () => {
        it("shows the provider and marks the one default instance", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");
            add(repository, "pgsql", "other");

            const table = await service.list();

            expect(table).toContain("main (default)");
            expect(table).toContain("MariaDB");
            expect(table).toContain("mariadb-main.ws");
            expect(table).not.toContain("other (default)");
        });

        it("filters by provider", async () => {
            const {service, repository} = await make();

            add(repository, "mariadb", "main");
            add(repository, "pgsql", "other");

            const table = await service.list({provider: "pgsql"});

            expect(table).toContain("other");
            expect(table).not.toContain("main");
        });
    });

    it("completes instance names, of one provider when it is given", async () => {
        const {service, repository} = await make();

        add(repository, "mariadb", "main");
        add(repository, "pgsql", "pg");
        add(repository, "pgsql", "other");

        expect(service.getInstanceNames()).toEqual(["main", "pg", "other"]);
        expect(service.getInstanceNames("pgsql")).toEqual(["pg", "other"]);
        expect(service.getInstanceNames("mariadb")).toEqual(["main"]);
    });

    describe("admin", () => {
        it("hands the settings to the admin tool that was named, not to a provider", async () => {
            const {service} = await make();

            await service.admin({tool: "pgadmin", enable: true, login: "a@b.c"});

            expect(pgAdmin.configure).toHaveBeenCalledWith({enable: true, login: "a@b.c"});
            expect(phpMyAdmin.configure).not.toHaveBeenCalled();
        });

        it("needs to know which tool when there are several and no terminal to ask in", async () => {
            await expect((await make()).service.admin({enable: true})).rejects.toThrow("Pass the admin tool (phpmyadmin, pgadmin)");
            expect(phpMyAdmin.configure).not.toHaveBeenCalled();
        });

        it("asks which tool in a terminal", async () => {
            stdinService.isTTY = true;
            prompts.promptSelect.mockResolvedValue("phpmyadmin");

            await (await make()).service.admin({enable: true});

            expect(phpMyAdmin.configure).toHaveBeenCalledWith({enable: true});
        });

        it("does not ask when a tool is the only one", async () => {
            const {service} = await make();

            delete adminTools.pgadmin;

            try {
                await service.admin({enable: true});
            }
            finally {
                adminTools.pgadmin = pgAdmin;
            }

            expect(phpMyAdmin.configure).toHaveBeenCalledWith({enable: true});
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("falls back to asking when the tool that was named does not exist", async () => {
            const {ctx, service} = await make();

            await expect(service.admin({tool: "adminer"})).rejects.toThrow("Pass the admin tool");
            expect(ctx.stdout).toContain("Admin tool \"adminer\" not found\n");
        });

        it("completes the names of the tools", async () => {
            expect((await make()).service.getAdminTools()).toEqual(["phpmyadmin", "pgadmin"]);
        });
    });
});
