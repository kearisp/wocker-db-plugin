import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import Path from "path";
import {DbTestContext} from "../../test/DbTestContext";
import {MysqlProvider} from "./MysqlProvider";
import {MysqlInstance} from "../makes/MysqlInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


describe("MysqlProvider", () => {
    let ctx: DbTestContext,
        dockerService: DbTestContext["dockerService"],
        dir: string,
        appDir: string,
        pluginDir: string;

    const make = () => ctx.get(MysqlProvider);

    const instance = (params: Partial<MysqlInstance.Params> = {}) => {
        return new MysqlInstance({
            name: "main",
            provider: DbProvider.MYSQL,
            username: "app",
            password: "pw",
            rootPassword: "root",
            ...params
        });
    };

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

    it("is a provider of its own, without an old plugin to migrate", () => {
        const provider = make();

        expect(provider.type).toBe("mysql");
        expect(provider.legacyPlugin).toBeUndefined();
        expect(provider.legacyBackups).toBeUndefined();
        expect(() => provider.fromLegacy({})).toThrow("doesn't support migration from an old plugin");
    });

    it("is served by phpMyAdmin, like MariaDB", () => {
        expect(make().adminTool).toBe("phpmyadmin");
        expect(make().adminServer(instance())).toEqual({
            name: "main",
            host: "mysql-main.ws",
            username: "root",
            password: "root"
        });
    });

    describe("start", () => {
        it("creates the container with the MySQL image and variables, and the data in db/mysql/<name>", async () => {
            await make().start(instance());

            const dataPath = Path.join(appDir, "db", "mysql", "main");

            expect(dockerService.pullImage).toHaveBeenCalledWith("mysql:8.4");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "mysql-main.ws",
                image: "mysql:8.4",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "mysql"},
                restart: "always",
                internal: true,
                env: {
                    MYSQL_USER: "app",
                    MYSQL_PASSWORD: "pw",
                    MYSQL_ROOT_PASSWORD: "root"
                },
                volumes: [`${dataPath}:/var/lib/mysql`],
                ports: undefined
            });
            expect(vol.existsSync(dataPath)).toBe(true);
            expect(await ctx.status("mysql-main.ws")).toBe("running");
        });

        it("does not ask the image to create the root user as a regular one", async () => {
            await make().start(instance({username: "root", password: "pw", rootPassword: undefined}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: {MYSQL_ROOT_PASSWORD: "pw"}
            }));
        });

        it("does not use the MariaDB variables or the MariaDB data directory", async () => {
            await make().start(instance({passwordHash: "hash"} as any));

            const {env} = dockerService.createContainer.mock.calls[0][0];

            expect(Object.keys(env).every((key) => key.startsWith("MYSQL_"))).toBe(true);
            expect(vol.existsSync(Path.join(appDir, "db", "mariadb"))).toBe(false);
        });

        it("uses a named volume and exposes the port", async () => {
            await make().start(instance({storage: StorageType.VOLUME, containerPort: 3307}));

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-mysql-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                volumes: ["wocker-mysql-main:/var/lib/mysql"],
                ports: ["3307:3306"]
            }));
        });

        it("refuses an external instance and a name that could leave the data directory", async () => {
            await expect(make().start(instance({host: "db.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({name: "../x"}))).rejects.toThrow("is invalid");
        });
    });

    describe("destroy", () => {
        it("removes only the data directory of its own provider", async () => {
            vol.mkdirSync(Path.join(appDir, "db", "mysql", "main"), {recursive: true});
            vol.mkdirSync(Path.join(appDir, "db", "mariadb", "main"), {recursive: true});

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("mysql-main.ws");
            expect(vol.existsSync(Path.join(appDir, "db", "mysql", "main"))).toBe(false);
            expect(vol.existsSync(Path.join(appDir, "db", "mariadb", "main"))).toBe(true);
        });
    });

    describe("clients", () => {
        const backupFile = (...parts: string[]) => Path.join(pluginDir, "backups", "main", "shop", ...parts);

        it("lists the databases with the mysql client and without the password in the arguments", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({stdout: "shop\ninformation_schema\nmysql\nperformance_schema\nsys\nblog\n"});

            expect(await make().databases(instance())).toEqual(["shop", "blog"]);
            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: ["mysql", "-uroot", "--batch", "--skip-column-names", "-e", "SHOW DATABASES;"],
                Env: ["MYSQL_PWD=root"]
            }));
            expect(ctx.exec.calls[0].params.Tty).toBeUndefined();
        });

        it("keeps the databases whose names only look like the system ones", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({stdout: "app_schema\nMyDatabase\n"});

            expect(await make().databases(instance())).toEqual(["app_schema", "MyDatabase"]);
        });

        it("keeps the warnings of the client out of the list", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({
                stdout: "shop\n",
                stderr: "mysql: [Warning] Using a password on the command line interface can be insecure.\n"
            });

            expect(await make().databases(instance())).toEqual(["shop"]);
        });

        it("fails with what the client said when it can't list the databases", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({exitCode: 1, stderr: "Access denied for user 'root'"});

            await expect(make().databases(instance())).rejects.toThrow("Access denied for user 'root'");
        });

        it("needs a started instance", async () => {
            await expect(make().databases(instance())).rejects.toThrow("is not started");
        });

        it("needs the database when there is no terminal to ask for it", async () => {
            await ctx.run("mysql-main.ws");

            await expect(make().dump(instance())).rejects.toThrow("Pass the database (--database)");
            await expect(make().backup(instance(), {filename: "a.sql"})).rejects.toThrow("Pass the database (--database)");
        });

        it("prints a dump without the messages of the tool and without a TTY", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({stdout: "-- dump\n", stderr: "mysqldump: [Warning] something\n"});

            await make().dump(instance(), {database: "shop"});

            expect(ctx.exec.calls[0].params.Cmd).toEqual(["mysqldump", "-uroot", "shop", "--add-drop-table"]);
            expect(ctx.exec.calls[0].params.Tty).toBeUndefined();
            expect(ctx.stdout).toBe("-- dump\n");
            expect(ctx.stderr).toBe("mysqldump: [Warning] something\n");
        });

        it("fails when the dump fails", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({exitCode: 2, stderr: "Unknown database"});

            await expect(make().dump(instance(), {database: "shop"})).rejects.toThrow("mysqldump failed with exit code 2");
        });

        it("backs up with mysqldump into the directory of this plugin, without the messages of the tool", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({stdout: "-- dump\n", stderr: "mysqldump: [Warning] something\n"});

            await make().backup(instance(), {database: "shop", filename: "a.sql"});

            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: ["mysqldump", "-uroot", "shop", "--add-drop-table", "--hex-blob"],
                Env: ["MYSQL_PWD=root"]
            }));
            expect(ctx.exec.calls[0].params.Tty).toBeUndefined();
            expect(vol.readFileSync(backupFile("a.sql"), "utf8")).toBe("-- dump\n");
            expect(ctx.stderr).toBe("mysqldump: [Warning] something\n");
            expect(ctx.stdout).toContain("Backup created\n");
        });

        it("does not leave a broken file when the backup fails", async () => {
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({stdout: "-- half", exitCode: 2});

            await expect(make().backup(instance(), {database: "shop", filename: "a.sql"}))
                .rejects.toThrow("Backup failed with exit code 2");
            expect(vol.existsSync(backupFile("a.sql"))).toBe(false);
        });

        it("feeds the backup to the client and waits for it to finish", async () => {
            vol.mkdirSync(backupFile(), {recursive: true});
            vol.writeFileSync(backupFile("a.sql"), "CREATE TABLE x (id INT);\n");
            await ctx.run("mysql-main.ws");

            await make().restore(instance(), {database: "shop", filename: "a.sql"});

            expect(ctx.exec.calls[0].params).toEqual(expect.objectContaining({
                Cmd: ["mysql", "-uroot", "shop"],
                Env: ["MYSQL_PWD=root"],
                AttachStdin: true
            }));
            expect(ctx.exec.calls[0].stdin.toString()).toBe("CREATE TABLE x (id INT);\n");
            expect(ctx.stdout).toContain("Restored\n");
        });

        it("fails when the restore fails", async () => {
            vol.mkdirSync(backupFile(), {recursive: true});
            vol.writeFileSync(backupFile("a.sql"), "broken");
            await ctx.run("mysql-main.ws");
            ctx.exec.for("mysql-main.ws").reply({exitCode: 1});

            await expect(make().restore(instance(), {database: "shop", filename: "a.sql"}))
                .rejects.toThrow("Restore failed with exit code 1");
        });
    });
});
