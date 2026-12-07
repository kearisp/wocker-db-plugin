import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {execFileSync} from "child_process";
import {vol} from "memfs";
import Path from "path";
import {PgAdminService} from "./PgAdminService";
import {AdminServerService} from "./AdminServerService";
import {DbConfigService} from "./DbConfigService";
import {MariadbProvider} from "../providers/MariadbProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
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
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("PgAdminService", () => {
    let dir: string;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>()
    };

    const proxyService = {
        start: jest.fn<() => Promise<void>>()
    };

    const mariadb = new MariadbProvider({} as any, {} as any, {} as any),
          pgsql = new PgsqlProvider({} as any, {} as any, {} as any);

    const make = () => {
        const configService = new DbConfigService({fs: new FileSystem(Path.join(dir, "plugins", "db"), vol as unknown as FileSystemDriver)} as any),
              providers = [mariadb, pgsql],
              registry = {
                  has: (type: string) => providers.some((provider) => provider.type === type),
                  get: (type: string) => providers.find((provider) => provider.type === type),
                  all: () => providers
              },
              repository = new DbInstanceRepository(configService, registry as any);

        return {
            configService,
            repository,
            service: new PgAdminService(
                dockerService as any,
                proxyService as any,
                {fs: new FileSystem(Path.join(dir, "plugins", "db"), vol as unknown as FileSystemDriver)} as any,
                configService,
                new AdminServerService(dockerService as any, repository, registry as any),
                stdinService as any
            )
        };
    };

    const stdinService = {isTTY: false};

    const enable = (configService: DbConfigService, settings: object = {}) => {
        configService.config.setAdmin(DbAdminTool.PGADMIN, {
            enabled: true,
            email: "admin@pgsql.ws",
            password: "adminpass",
            ...settings
        });
    };

    const add = (repository: DbInstanceRepository, type: "pgsql" | "mariadb", name: string, extra: object = {}) => {
        const provider = type === "pgsql" ? pgsql : mariadb;

        repository.save(provider.make({name, provider: type as DbProvider, ...extra}));
    };

    const running = (...names: string[]) => {
        const instanceContainer = {inspect: async () => ({State: {Running: true}})};

        dockerService.getContainer.mockImplementation(async (name) => names.includes(name) ? instanceContainer : null);
    };

    const serversFile = () => JSON.parse(vol.readFileSync(Path.join(dir, "plugins", "db", "pgadmin", "servers.json"), "utf8").toString());
    const entrypoint = (): string => dockerService.createContainer.mock.calls[0][0].entrypoint[2];

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        stdinService.isTTY = false;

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

    describe("settings", () => {
        it("is disabled by default and keeps the container name of the old plugin", () => {
            expect(make().service.settings).toEqual({
                enabled: false,
                hostname: "dbadmin-pgsql.workspace",
                email: undefined,
                password: undefined,
                skipPassword: false
            });
        });
    });

    describe("start", () => {
        it("does nothing while it is disabled", async () => {
            const {service, repository} = make();

            add(repository, "pgsql", "pg");
            running("pgsql-pg.ws");

            await service.start();

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("does not start without the login of the tool", async () => {
            const {service, configService, repository} = make();

            enable(configService, {email: undefined, password: undefined});
            add(repository, "pgsql", "pg");
            running("pgsql-pg.ws");

            await service.start();

            expect(console.info).toHaveBeenCalledWith("Can't start admin credentials missed");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts the container the way the old plugin did", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "pgsql", "pg", {username: "app", password: "pw"});
            running("pgsql-pg.ws");

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("dbadmin-pgsql.workspace");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "dbadmin-pgsql.workspace",
                image: "dpage/pgadmin4:latest",
                user: "root:root",
                restart: "always",
                internal: true,
                entrypoint: ["/bin/sh", "-c", expect.stringContaining("/entrypoint.sh;")],
                volumes: [
                    "wocker-pgadmin:/var/lib/pgadmin",
                    `${Path.join(dir, "plugins", "db", "pgadmin", "servers.json")}:/pgadmin4/servers.json`
                ],
                env: {
                    VIRTUAL_HOST: "dbadmin-pgsql.workspace",
                    PGADMIN_DEFAULT_EMAIL: "admin@pgsql.ws",
                    PGADMIN_DEFAULT_PASSWORD: "adminpass"
                }
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Login: admin@pgsql.ws");
        });

        it("lists the running instances and the external ones, and no other provider", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "pgsql", "pg", {username: "app", password: "pw"});
            add(repository, "pgsql", "stopped", {username: "app", password: "pw"});
            add(repository, "pgsql", "remote", {host: "db.example.com", port: 5433, username: "u", password: "p"});
            add(repository, "mariadb", "maria", {rootPassword: "x"});
            running("pgsql-pg.ws", "mariadb-maria.ws");

            await service.start();

            expect(serversFile()).toEqual({
                Servers: {
                    0: {
                        Group: "Servers",
                        Name: "pg",
                        Host: "pgsql-pg.ws",
                        Port: 5432,
                        MaintenanceDB: "postgres",
                        Username: "app",
                        PassFile: "/var/lib/pgadmin/storage/passwords/pg.pgpass",
                        SSLMode: "prefer"
                    },
                    1: {
                        Group: "Servers",
                        Name: "remote",
                        Host: "db.example.com",
                        Port: 5433,
                        MaintenanceDB: "postgres",
                        Username: "u",
                        PassFile: "/var/lib/pgadmin/storage/passwords/remote.pgpass",
                        SSLMode: "prefer"
                    }
                }
            });
        });

        it("hands the passwords to the container through pgpass files", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "pgsql", "pg", {username: "app", password: "pw"});
            add(repository, "pgsql", "remote", {host: "db.example.com", port: 5433, username: "u", password: "p"});
            running("pgsql-pg.ws");

            await service.start();

            expect(entrypoint()).toContain("printf '%s\\n' 'pgsql-pg.ws:5432:postgres:app:pw' > /var/lib/pgadmin/storage/passwords/pg.pgpass");
            expect(entrypoint()).toContain("printf '%s\\n' 'db.example.com:5433:postgres:u:p' > /var/lib/pgadmin/storage/passwords/remote.pgpass");
            expect(entrypoint()).toContain("chmod -R 600 /var/lib/pgadmin/storage/passwords/");
            expect(entrypoint().endsWith("/entrypoint.sh;")).toBe(true);
        });

        it("writes a password that has special characters so that the shell and pgpass read it back", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "pgsql", "remote", {host: "db.example.com", username: "u", password: "p'a:s\\s $(id)"});

            await service.start();

            const script = entrypoint().replace(/;chmod[\s\S]*$/, ""),
                  line = script.split(";").find((part) => part.startsWith("printf"))!,
                  written = execFileSync("sh", ["-c", line.replace(/ > .*$/, "")]).toString().trim();

            expect(written).toBe("db.example.com:5432:postgres:u:p'a\\:s\\\\s $(id)");
        });

        it("skips the password questions of pgAdmin when it is asked to", async () => {
            const {service, configService, repository} = make();

            enable(configService, {skipPassword: true});
            add(repository, "pgsql", "remote", {host: "db.example.com", username: "u", password: "p"});

            await service.start();

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: expect.objectContaining({
                    PGADMIN_CONFIG_SERVER_MODE: "False",
                    PGADMIN_CONFIG_MASTER_PASSWORD_REQUIRED: "False"
                })
            }));
            expect(console.info).toHaveBeenCalledWith("Password skipped");
        });

        it("removes the container when there is nothing to show", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "pgsql", "pg");

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("dbadmin-pgsql.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });
    });

    describe("stop", () => {
        it("removes the container", async () => {
            const {service, configService} = make();

            enable(configService, {hostname: "pga.workspace"});

            await service.stop();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pga.workspace");
        });
    });

    describe("configure", () => {
        const read = () => make().service.settings;

        it("stores the options that were passed, without asking", async () => {
            await make().service.configure({enable: true, login: "a@b.c", password: "secret", skipPassword: true});

            expect(read()).toEqual({
                enabled: true,
                hostname: "dbadmin-pgsql.workspace",
                email: "a@b.c",
                password: "secret",
                skipPassword: true
            });
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(prompts.promptInput).not.toHaveBeenCalled();
        });

        it("keeps what was not passed", async () => {
            const {service, configService} = make();

            enable(configService, {skipPassword: true});
            configService.config.save();

            await service.configure({login: "other@b.c"});

            expect(read()).toEqual({
                enabled: true,
                hostname: "dbadmin-pgsql.workspace",
                email: "other@b.c",
                password: "adminpass",
                skipPassword: true
            });
        });

        it("asks for everything one by one when nothing was passed in a terminal", async () => {
            stdinService.isTTY = true;
            prompts.promptConfirm
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(true);
            prompts.promptInput
                .mockResolvedValueOnce("asked@b.c")
                .mockResolvedValueOnce("asked");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Email", default: "root@pgsql.ws"}));
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Password", default: "toor"}));
            expect(read()).toEqual({
                enabled: true,
                hostname: "dbadmin-pgsql.workspace",
                email: "asked@b.c",
                password: "asked",
                skipPassword: true
            });
        });

        it("does not ask for the login when the answer is that it stays disabled", async () => {
            stdinService.isTTY = true;
            prompts.promptConfirm.mockResolvedValueOnce(false);

            await make().service.configure();

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(read().enabled).toBe(false);
        });

        it("starts the tool when it gets enabled, and stops it when it gets disabled", async () => {
            const {service, repository} = make();

            add(repository, "pgsql", "remote", {host: "db.example.com", username: "u", password: "p"});

            await service.configure({enable: true, login: "a@b.c", password: "secret"});

            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);

            dockerService.removeContainer.mockClear();

            await service.configure({disable: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("dbadmin-pgsql.workspace");
            expect(read().enabled).toBe(false);
        });

        it("removes the container that has the old hostname when the hostname changes", async () => {
            const {service, configService} = make();

            enable(configService);
            configService.config.save();

            await service.configure({hostname: "pga.workspace"});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("dbadmin-pgsql.workspace");
            expect(read().hostname).toBe("pga.workspace");
        });

        it("refuses to enable and disable at once", async () => {
            await expect(make().service.configure({enable: true, disable: true})).rejects.toThrow("Pass either --enable or --disable");
        });
    });
});
