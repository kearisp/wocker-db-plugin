import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import Path from "path";
import {DbTestContext} from "../../test/DbTestContext";
import {PgsqlProvider} from "./PgsqlProvider";
import {PgsqlInstance} from "../makes/PgsqlInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";

jest.mock("@wocker/prompts", () => ({
    ...jest.requireActual<object>("@wocker/prompts"),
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


describe("PgsqlProvider", () => {
    let ctx: DbTestContext,
        dockerService: DbTestContext["dockerService"],
        dir: string,
        appDir: string,
        pluginDir: string;

    const make = () => ctx.get(PgsqlProvider);

    const instance = (params: Partial<PgsqlInstance.Params> = {}) => {
        return new PgsqlInstance({
            name: "main",
            provider: DbProvider.PGSQL,
            username: "app",
            password: "pw",
            ...params
        });
    };

    const backupFile = (...parts: string[]) => Path.join(pluginDir, "backups", ...parts);

    beforeEach(async () => {
        vol.reset();
        dir = "/wocker";
        appDir = Path.join(dir, "app");
        pluginDir = Path.join(appDir, "plugins", "db");

        vol.mkdirSync(pluginDir, {recursive: true});

        jest.resetAllMocks();

        ctx = await DbTestContext.build({dir: appDir});
        dockerService = ctx.dockerService;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("migrates the old pgsql plugin and is served by pgAdmin", () => {
        const provider = make();

        expect(provider.type).toBe("pgsql");
        expect(provider.legacyPlugin).toBe("pgsql");
        expect(provider.legacyBackups).toBe("plugins/pgsql/dump");
        expect(provider.adminTool).toBe("pgadmin");
    });

    describe("start", () => {
        it("creates the container the way the old plugin did, with data in db/pgsql/<name>", async () => {
            await make().start(instance());

            const dataPath = Path.join(appDir, "db", "pgsql", "main");

            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "pgsql-main.ws",
                image: "postgres:18-alpine",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "pgsql"},
                restart: "always",
                volumes: [`${dataPath}:/var/lib/postgresql`],
                internal: true,
                env: {
                    POSTGRES_USER: "app",
                    POSTGRES_PASSWORD: "pw"
                },
                ports: undefined
            });
            expect(await ctx.status("pgsql-main.ws")).toBe("running");
            expect(ctx.stdout).toContain("Started main at pgsql-main.ws\n");
        });

        it("leaves it to Docker to create the data directory, as the old plugin did", async () => {
            await make().start(instance());

            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "main"))).toBe(false);
            expect(dockerService.pullImage).not.toHaveBeenCalled();
        });

        it("keeps the data of an older Postgres where that image has it", async () => {
            await make().start(instance({image: "postgres:17"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: [`${Path.join(appDir, "db", "pgsql", "main")}:/var/lib/postgresql/data`]
            }));
        });

        it("keeps the container and the data of an instance that was migrated under another name where they were", async () => {
            await make().start(instance({name: "pg-default", containerName: "pgsql-default.ws", volume: "default"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                name: "pgsql-default.ws",
                volumes: [`${Path.join(appDir, "db", "pgsql", "default")}:/var/lib/postgresql`]
            }));

            await make().start(instance({
                name: "pg-default",
                containerName: "pgsql-default.ws",
                storage: StorageType.VOLUME,
                volume: "wocker-pgsql-default"
            }), {restart: true});

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-pgsql-default");
        });

        it("uses a named volume and exposes the port", async () => {
            await make().start(instance({storage: StorageType.VOLUME, containerPort: 5433}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-pgsql-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-pgsql-main:/var/lib/postgresql"],
                ports: ["5433:5432"]
            }));
        });

        it("keeps an existing volume and a custom volume name", async () => {
            await ctx.createVolumes("shared");

            await make().start(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["shared:/var/lib/postgresql"]
            }));
        });

        it("falls back to the credentials of the old plugin", async () => {
            await make().start(instance({username: undefined, password: undefined}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: {POSTGRES_USER: "root", POSTGRES_PASSWORD: "root"}
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            const {id} = await ctx.create("pgsql-main.ws");

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(await ctx.status("pgsql-main.ws")).toBe("running");

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-main.ws");
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
            expect(await ctx.status("pgsql-main.ws")).toBe("running");
            expect((await ctx.container("pgsql-main.ws"))?.id).not.toBe(id);
        });

        it("refuses an external instance, a name that could leave the data directory and an unknown storage", async () => {
            await expect(make().start(instance({host: "db.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({name: "../x"}))).rejects.toThrow("is invalid");
            await expect(make().start(instance({storage: "tape" as StorageType}))).rejects.toThrow("Unknown storage type \"tape\"");
        });
    });

    describe("destroy", () => {
        it("removes the data directory of the filesystem storage, and only that one", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "main"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "other"), {recursive: true});

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-main.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "main"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "other"))).toBe(true);
        });

        it("removes the data of the directory a renamed instance has, not of one that has its new name", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "default"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "pgsql", "pg-default"), {recursive: true});

            await make().destroy(instance({name: "pg-default", containerName: "pgsql-default.ws", volume: "default"}));

            expect(dockerService.removeContainer).toHaveBeenCalledWith("pgsql-default.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "default"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "pgsql", "pg-default"))).toBe(true);
        });

        it("removes the default volume and keeps a custom one", async () => {
            await ctx.createVolumes("shared");
            await ctx.create("pgsql-main.ws", {volumes: ["wocker-pgsql-main:/data"]});

            await make().destroy(instance({storage: StorageType.VOLUME}));
            await make().destroy(instance({storage: StorageType.VOLUME, volume: "shared"}));

            expect(dockerService.rmVolume).toHaveBeenCalledTimes(1);
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-pgsql-main");
            expect(await ctx.volumes()).toEqual(["shared"]);
        });

        it("does not touch an external instance, and refuses a name that could leave the data directory", async () => {
            await make().destroy(instance({host: "db.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            await expect(make().destroy(instance({name: "../../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("create", () => {
        it("asks for what is missing", async () => {
            prompts.promptInput
                .mockResolvedValueOnce("app")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce("secret")
                .mockResolvedValueOnce(5433);
            prompts.promptSelect.mockResolvedValue(StorageType.VOLUME);
            prompts.promptConfirm.mockResolvedValue(true);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "app",
                password: "secret",
                storage: "volume",
                containerPort: 5433,
                image: "postgres:18-alpine"
            });
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Database user", default: "root"}));
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Database password", minLength: 4}));
        });

        it("does not ask for anything that was passed, and not for the storage of an external instance", async () => {
            const created = await make().create({name: "main", username: "u", password: "pw", host: "db.example.com", port: 5433});

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptSelect).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "u",
                password: "pw",
                host: "db.example.com",
                port: 5433,
                image: "postgres:18-alpine"
            });
        });
    });

    describe("upgrade", () => {
        it("changes the image and the exposed port", async () => {
            const upgraded = await make().upgrade(instance(), {image: "postgres:17", containerPort: 5434});

            expect(upgraded.image).toBe("postgres:17");
            expect(upgraded.containerPort).toBe(5434);
        });

        it("refuses to move the data, which the old plugin could not do either", async () => {
            await expect(make().upgrade(instance(), {storage: StorageType.VOLUME})).rejects.toThrow("Changing the storage");
            await expect(make().upgrade(instance(), {volume: "other"})).rejects.toThrow("Changing the storage");
        });

        it("refuses to change the password, which lives in the database and not in the container", async () => {
            await expect(make().upgrade(instance(), {password: "new"})).rejects.toThrow("Changing the password of a PostgreSQL instance is not supported");
        });
    });

    describe("clients", () => {
        it("lists the databases that are not templates", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stdout: "app\npostgres\nshop\n"});

            expect(await make().databases(instance())).toEqual(["app", "postgres", "shop"]);
            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: [
                    "psql", "-U", "app", "-At", "-d", "postgres",
                    "-c", "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname"
                ],
                Env: ["PGPASSWORD=pw"]
            }));
        });

        it("fails with what the tool said when it fails", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stderr: "FATAL: password authentication failed\n", exitCode: 2});

            await expect(make().databases(instance())).rejects.toThrow("FATAL: password authentication failed");
        });

        it("needs a started instance", async () => {
            await expect(make().databases(instance())).rejects.toThrow("is not started");
        });

        it("opens psql, in the given database or in the one of the user", async () => {
            await ctx.run("pgsql-main.ws");

            await make().connect(instance(), {database: "shop"});
            await make().connect(instance());

            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({Cmd: ["psql", "-U", "app", "-d", "shop"], Env: ["PGPASSWORD=pw"]}));
            expect(ctx.exec.calls[1].params).toEqual(expect.objectContaining({Cmd: ["psql", "-U", "app"]}));
            expect(dockerService.attachStream).toHaveBeenCalledTimes(2);
        });

        it("prints a dump to the output", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stdout: "-- dump\n"});

            await make().dump(instance(), {database: "shop"});

            expect(ctx.exec.calls[0].params.Cmd).toEqual(["pg_dump", "-U", "app", "-d", "shop"]);
            expect(ctx.stdout).toContain("-- dump\n");
        });
    });

    describe("external instance", () => {
        const external = () => instance({host: "db.example.com", port: 5433});

        it("runs the tools in a temporary container of the host network, and removes it", async () => {
            ctx.exec.for("pgsql-main.ws").reply({stdout: "shop\n"});

            expect(await make().databases(external())).toEqual(["shop"]);
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "pgsql-main.ws",
                image: "postgres:18-alpine",
                tty: true,
                internal: true,
                cmd: ["sh"],
                networkMode: "host"
            });
            expect(ctx.exec.calls[0].params.Cmd).toEqual(expect.arrayContaining(["--host", "db.example.com", "--port", "5433"]));
            expect(await ctx.container("pgsql-main.ws")).toBeNull();
        });

        it("removes the temporary container when the tool fails", async () => {
            ctx.exec.for("pgsql-main.ws").reply({exitCode: 1, stderr: "boom"});

            await expect(make().databases(external())).rejects.toThrow("boom");
            expect(await ctx.container("pgsql-main.ws")).toBeNull();
        });
    });

    describe("backups", () => {
        it("writes a dump into the directory of this plugin", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stdout: "-- dump\nCREATE TABLE x ();\n"});

            await make().backup(instance(), {database: "shop", filename: "a.sql"});

            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: ["pg_dump", "-U", "app", "--if-exists", "--no-comments", "-c", "-d", "shop"],
                Env: ["PGPASSWORD=pw"]
            }));
            expect(vol.readFileSync(backupFile("main", "shop", "a.sql"), "utf8")).toBe("-- dump\nCREATE TABLE x ();\n");
            expect(ctx.stdout).toContain("Backup created\n");
            expect(vol.existsSync(Path.join(appDir, "plugins", "pgsql"))).toBe(false);
        });

        it("asks for the database and the file name that were not passed", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stdout: "shop\n"}, {stdout: "x"});
            prompts.promptSelect.mockResolvedValue("shop");
            prompts.promptInput.mockResolvedValue("night");

            await make().backup(instance());

            expect(vol.existsSync(backupFile("main", "shop", "night.sql"))).toBe(true);
        });

        it("does not leave a broken file when the dump fails", async () => {
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({stdout: "partial", exitCode: 3});

            await expect(make().backup(instance(), {database: "shop", filename: "a.sql"})).rejects.toThrow("Backup failed with exit code 3");
            expect(vol.existsSync(backupFile("main", "shop", "a.sql"))).toBe(false);
        });

        it("refuses a file name that could leave the backup directory", async () => {
            await ctx.run("pgsql-main.ws");

            await expect(make().backup(instance(), {database: "shop", filename: "../../x.sql"})).rejects.toThrow("Invalid backup file name");
        });

        it("restores from the directory of this plugin, and stops at the first error", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "SELECT 1;\n");
            await ctx.run("pgsql-main.ws");

            await make().restore(instance(), {database: "shop", filename: "a.sql"});

            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: ["psql", "--set", "ON_ERROR_STOP=on", "-U", "app", "-d", "shop"],
                Env: ["PGPASSWORD=pw"],
                AttachStdin: true
            }));
            expect(ctx.exec.calls[0].stdin.toString()).toBe("SELECT 1;\n");
            expect(ctx.stdout).toContain("Restored\n");
        });

        it("fails the restore when the tool does", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "x");
            await ctx.run("pgsql-main.ws");
            ctx.exec.for("pgsql-main.ws").reply({exitCode: 3});

            await expect(make().restore(instance(), {database: "shop", filename: "a.sql"})).rejects.toThrow("Restore failed with exit code 3");
        });

        it("deletes a backup", async () => {
            vol.mkdirSync(backupFile("main", "shop"), {recursive: true});
            vol.writeFileSync(backupFile("main", "shop", "a.sql"), "x");

            await make().deleteBackup(instance(), {database: "shop", filename: "a.sql", yes: true});

            expect(vol.existsSync(backupFile("main", "shop", "a.sql"))).toBe(false);
        });
    });

    describe("adminServer", () => {
        it("reaches a local instance through its container, on the default port", () => {
            expect(make().adminServer(instance())).toEqual({
                name: "main",
                host: "pgsql-main.ws",
                port: 5432,
                username: "app",
                password: "pw"
            });
        });

        it("reaches an external instance on its own port", () => {
            expect(make().adminServer(instance({host: "db.example.com", port: 5433}))).toEqual({
                name: "main",
                host: "db.example.com",
                port: 5433,
                username: "app",
                password: "pw"
            });
            expect(make().adminServer(instance({host: "db.example.com"})).port).toBe(5432);
        });
    });

    describe("fromLegacy", () => {
        let provider: PgsqlProvider;

        beforeEach(() => {
            provider = make();
        });

        it("reads a config of the old plugin", () => {
            const legacy = provider.fromLegacy({
                default: "main",
                admin: {enabled: false, email: "a@b.c", password: "secret", skipPassword: true},
                services: [{
                    name: "main",
                    user: "app",
                    password: "pw",
                    storage: "volume",
                    volume: "custom",
                    image: "postgres:17",
                    containerPort: 5433
                }]
            });

            expect(legacy.default).toBe("main");
            expect(legacy.admin).toEqual({enabled: false, email: "a@b.c", password: "secret", skipPassword: true});
            expect(legacy.instances[0].toObject()).toEqual({
                name: "main",
                provider: "pgsql",
                username: "app",
                password: "pw",
                storage: "volume",
                volume: "custom",
                image: "postgres:17",
                containerPort: 5433
            });
        });

        it("keeps the names the old plugin gave to the container and to the volume", () => {
            const [migrated] = provider.fromLegacy({services: [{name: "main"}]}).instances;

            expect(migrated.containerName).toBe("pgsql-main.ws");
            expect(migrated.defaultVolume).toBe("wocker-pgsql-main");
        });

        it("builds the image from the deprecated name and version", () => {
            const [withVersion, withName, none] = provider.fromLegacy({
                services: [
                    {name: "a", imageName: "postgres", imageVersion: "16"},
                    {name: "b", imageName: "postgres"},
                    {name: "c"}
                ]
            }).instances;

            expect(withVersion.image).toBe("postgres:16");
            expect(withName.image).toBe("postgres");
            // The default image of the old plugin is written down, so a later default of this plugin does not change it.
            expect(none.toObject().image).toBe("postgres:18-alpine");
        });

        it("keeps an external service external, with its port", () => {
            const [remote] = provider.fromLegacy({
                services: [{name: "remote", user: "u", password: "p", host: "db.example.com", port: "5433"}]
            }).instances;

            expect(remote.isExternal).toBe(true);
            expect(remote.toObject()).toEqual(expect.objectContaining({host: "db.example.com", port: "5433", username: "u"}));
        });

        it("enables the admin tool unless it was switched off, as the old plugin did", () => {
            expect(provider.fromLegacy({admin: {email: "a@b.c", password: "x"}}).admin).toEqual({
                enabled: true,
                email: "a@b.c",
                password: "x",
                skipPassword: undefined
            });
        });

        it("reads the admin settings from the deprecated keys", () => {
            expect(provider.fromLegacy({adminEmail: "a@b.c", adminPassword: "x", adminSkipPassword: true}).admin).toEqual({
                enabled: true,
                email: "a@b.c",
                password: "x",
                skipPassword: true
            });
        });

        it("has no admin settings when the old config had none", () => {
            expect(provider.fromLegacy({services: [{name: "main"}]}).admin).toBeUndefined();
            expect(provider.fromLegacy({}).instances).toEqual([]);
        });

        it("drops a default that points to a missing service", () => {
            expect(provider.fromLegacy({default: "gone", services: [{name: "main"}]}).default).toBeUndefined();
        });
    });
});
