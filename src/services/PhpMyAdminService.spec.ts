import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import Path from "path";
import {DbTestContext} from "../../test/DbTestContext";
import {PhpMyAdminService} from "./PhpMyAdminService";
import {DbConfigService} from "./DbConfigService";
import {DbProviderRegistry} from "./DbProviderRegistry";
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


describe("PhpMyAdminService", () => {
    let ctx: DbTestContext,
        dockerService: DbTestContext["dockerService"],
        proxyService: DbTestContext["proxyService"],
        dir: string;

    const make = () => ({
        configService: ctx.get(DbConfigService),
        repository: ctx.get(DbInstanceRepository),
        service: ctx.get(PhpMyAdminService)
    });

    // What a new process would read from the config file.
    const storedSettings = async () => {
        const fresh = await DbTestContext.build({dir});

        return fresh.get(PhpMyAdminService).settings;
    };

    const enable = (configService: DbConfigService, hostname = "pma.workspace") => {
        configService.config.setAdmin(DbAdminTool.PHPMYADMIN, {enabled: true, hostname});
    };

    const add = (repository: DbInstanceRepository, type: string, name: string, extra: object = {}) => {
        repository.save(ctx.get(DbProviderRegistry).get(type).make({name, provider: type as DbProvider, ...extra}));
    };

    const adminConfig = () => vol.readFileSync(Path.join(dir, "plugins", "db", "phpmyadmin", "config.user.inc.php"), "utf8");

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

    describe("settings", () => {
        it("is disabled by default and has its own default hostname", () => {
            expect(make().service.settings).toEqual({enabled: false, hostname: "phpmyadmin.workspace"});
        });

        it("reads the stored settings", () => {
            const {service, configService} = make();

            enable(configService);

            expect(service.settings).toEqual({enabled: true, hostname: "pma.workspace"});
        });
    });

    describe("start", () => {
        it("does nothing while it is disabled", async () => {
            const {service, repository} = make();

            add(repository, "mariadb", "main");
            await ctx.run("mariadb-main.ws");

            await service.start();

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts the container with its files in the directory of this plugin", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "main", {rootPassword: "root"});
            await ctx.run("mariadb-main.ws");

            await service.start();

            const pmaDir = Path.join(dir, "plugins", "db", "phpmyadmin");

            expect(dockerService.pullImage).toHaveBeenCalledWith("phpmyadmin/phpmyadmin:latest");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "pma.workspace",
                image: "phpmyadmin/phpmyadmin:latest",
                restart: "always",
                internal: true,
                labels: {
                    "wocker.type": "db-admin",
                    "wocker.name": "phpmyadmin",
                    "wocker.hash": expect.stringMatching(/^[0-9a-f]{40}$/)
                },
                env: {
                    VIRTUAL_HOST: "pma.workspace",
                    VIRTUAL_PORT: "80"
                },
                volumes: [
                    `${Path.join(pmaDir, "config.user.inc.php")}:/etc/phpmyadmin/config.user.inc.php`,
                    `${Path.join(pmaDir, "save")}:/etc/phpmyadmin/save`,
                    `${Path.join(pmaDir, "upload")}:/etc/phpmyadmin/upload`
                ]
            });
            expect(await ctx.status("pma.workspace")).toBe("running");
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(vol.existsSync(Path.join(dir, "plugins", "mariadb"))).toBe(false);
        });

        it("shows databases of several types in one admin tool", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "main", {rootPassword: "maria-root"});
            add(repository, "mysql", "legacy", {rootPassword: "mysql-root"});
            add(repository, "pgsql", "pg");
            await ctx.run("mariadb-main.ws", "mysql-legacy.ws", "pgsql-pg.ws");

            await service.start();

            const config = adminConfig();

            expect(config).toContain("$cfg['Servers'][$i]['host'] = 'mariadb-main.ws';");
            expect(config).toContain("$cfg['Servers'][$i]['password'] = 'maria-root';");
            expect(config).toContain("$i++;\n$cfg['Servers'][$i]['host'] = 'mysql-legacy.ws';");
            expect(config).toContain("$cfg['Servers'][$i]['password'] = 'mysql-root';");
            expect(config).not.toContain("pgsql-pg.ws");
        });

        it("lists the running instances first, then the external ones, and skips the stopped ones", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});
            add(repository, "mariadb", "stopped", {rootPassword: "x"});
            add(repository, "mariadb", "main", {rootPassword: "root"});
            await ctx.run("mariadb-main.ws");

            await service.start();

            const config = adminConfig();

            expect(config.indexOf("mariadb-main.ws")).toBeGreaterThan(-1);
            expect(config.indexOf("mariadb-main.ws")).toBeLessThan(config.indexOf("db.example.com"));
            expect(config).not.toContain("mariadb-stopped.ws");
        });

        it("skips an instance whose container exists but is not running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "main", {rootPassword: "root"});
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});
            await ctx.create("mariadb-main.ws");

            await service.start();

            expect(adminConfig()).not.toContain("mariadb-main.ws");
            expect(adminConfig()).toContain("db.example.com");
        });

        it("keeps the template settings and escapes what is put into the PHP config", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p'q\\r"});

            await service.start();

            expect(adminConfig()).toContain("$cfg['DefaultLang']");
            expect(adminConfig()).toContain("$cfg['Servers'][$i]['password'] = 'p\\'q\\\\r';");
        });

        it("falls back to the login form when an external instance has no password", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u"});

            await service.start();

            expect(adminConfig()).toContain("$cfg['Servers'][$i]['auth_type'] = 'cookie';");
            expect(adminConfig()).not.toContain("['password']");
        });

        it("starts for external instances alone", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});

            await service.start();

            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("removes the container when there is nothing to show", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "main");

            await service.start();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pma.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("gives the web server access to the save directory without installing anything", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});

            await service.start();

            expect(dockerService.exec).toHaveBeenCalledTimes(1);
            expect(dockerService.exec).toHaveBeenCalledWith("pma.workspace", ["chmod", "-R", "a+rwX", "/etc/phpmyadmin/save"]);
        });

        describe("with a container that is already there", () => {
            const existing = async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});

                await service.start();

                jest.clearAllMocks();

                return {service, repository, id: (await ctx.container("pma.workspace"))?.id};
            };

            it("keeps a running one and only rewrites the list of servers", async () => {
                const {service, repository, id} = await existing();

                add(repository, "mariadb", "other", {host: "other.example.com", username: "u", password: "p"});

                await service.start();

                expect(dockerService.removeContainer).not.toHaveBeenCalled();
                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect(dockerService.pullImage).not.toHaveBeenCalled();
                expect(dockerService.exec).not.toHaveBeenCalled();
                expect((await ctx.container("pma.workspace"))?.id).toBe(id);
                expect(adminConfig()).toContain("other.example.com");
            });

            it("starts a stopped one instead of making a new one", async () => {
                const {service, id} = await existing();

                await (await ctx.container("pma.workspace"))?.stop();
                await service.start();

                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect((await ctx.container("pma.workspace"))?.id).toBe(id);
                expect(await ctx.status("pma.workspace")).toBe("running");
                expect(proxyService.start).toHaveBeenCalledTimes(1);
            });

            it("replaces one that was made otherwise, like the container of the old mariadb plugin", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});
                await ctx.run("pma.workspace");

                await service.start();

                expect(dockerService.removeContainer).toHaveBeenCalledWith("pma.workspace");
                expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe("stop", () => {
        it("removes the container", async () => {
            const {service, configService} = make();

            enable(configService);

            await service.stop();

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pma.workspace");
        });
    });

    describe("configure", () => {
        it("stores the settings and starts the tool when it gets enabled", async () => {
            const {service, repository} = make();

            add(repository, "mariadb", "remote", {host: "db.example.com", username: "u", password: "p"});

            await service.configure({hostname: "pma.workspace", enable: true});

            expect(await storedSettings()).toEqual({enabled: true, hostname: "pma.workspace"});
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);

            await service.configure({disable: true});

            expect((await storedSettings()).enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("pma.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("removes the container that has the old hostname when the hostname changes", async () => {
            const {service, configService} = make();

            enable(configService, "old.workspace");

            await service.configure({hostname: "new.workspace"});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("old.workspace");
            expect(await storedSettings()).toEqual({enabled: true, hostname: "new.workspace"});
        });

        it("asks for the hostname when nothing is passed", async () => {
            prompts.promptInput.mockResolvedValue("asked.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({default: "phpmyadmin.workspace"}));
            expect((await storedSettings()).hostname).toBe("asked.workspace");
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
