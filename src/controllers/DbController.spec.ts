import {describe, it, expect, jest, beforeEach} from "@jest/globals";
import {Test} from "@wocker/testing";
import {DbController} from "./DbController";
import {DbService} from "../services/DbService";
import {MigrationService} from "../services/MigrationService";
import {StorageType} from "../types/StorageType";


const methods = Object.getOwnPropertyNames(DbController.prototype).filter((method) => method !== "constructor");

const metadata = (key: string, method: string): any[] => {
    return (Reflect as any).getMetadata(key, (DbController.prototype as any)[method]) || [];
};

const commands = (): string[] => {
    return methods.reduce<string[]>((result, method) => result.concat(metadata("command", method)), []);
};

describe("DbController", () => {
    const dbService = {
        connect: jest.fn<(...args: any[]) => Promise<void>>(),
        admin: jest.fn<(...args: any[]) => Promise<void>>(),
        create: jest.fn<(...args: any[]) => Promise<string>>(),
        upgrade: jest.fn<(...args: any[]) => Promise<string>>(),
        destroy: jest.fn<(...args: any[]) => Promise<string>>(),
        use: jest.fn<(...args: any[]) => Promise<string | void>>(),
        start: jest.fn<(...args: any[]) => Promise<void>>(),
        stop: jest.fn<(...args: any[]) => Promise<void>>(),
        list: jest.fn<(...args: any[]) => Promise<string>>(),
        dump: jest.fn<(...args: any[]) => Promise<void>>(),
        backup: jest.fn<(...args: any[]) => Promise<void>>(),
        deleteBackup: jest.fn<(...args: any[]) => Promise<void>>(),
        restore: jest.fn<(...args: any[]) => Promise<void>>(),
        getInstanceNames: jest.fn<(provider?: string) => string[]>(),
        getProviderTypes: jest.fn<() => string[]>(),
        getAdminTools: jest.fn<() => string[]>(),
        getDatabases: jest.fn<(name?: string, provider?: string) => Promise<string[]>>()
    };

    const migrationService = {
        migrate: jest.fn<(options?: unknown) => Promise<string>>()
    };

    let controller: DbController;

    beforeEach(async () => {
        jest.resetAllMocks();

        const context = await Test
            .createTestingModule({
                providers: [
                    DbController,
                    DbService,
                    MigrationService
                ]
            })
            .overrideProvider(DbService).useValue(dbService)
            .overrideProvider(MigrationService).useValue(migrationService)
            .build();

        controller = context.get(DbController);
    });

    describe("commands", () => {
        it("registers the expected commands", () => {
            expect(commands().sort()).toEqual([
                "db [instance]",
                "db:admin [tool]",
                "db:backup [instance]",
                "db:create [instance]",
                "db:destroy <instance>",
                "db:dump [instance]",
                "db:ls",
                "db:migrate",
                "db:restore [instance]",
                "db:start [instance]",
                "db:stop [instance]",
                "db:upgrade [instance]",
                "db:use [instance]"
            ]);
        });

        it("only uses single-colon command names", () => {
            for(const command of commands()) {
                expect(command.split(" ")[0].split(":").length).toBeLessThanOrEqual(2);
            }
        });
    });

    describe("delegation", () => {
        it("opens the client of an instance", async () => {
            await controller.connect("main", "mariadb", "shop");

            expect(dbService.connect).toHaveBeenCalledWith("main", "mariadb", {database: "shop"});
        });

        it("configures an admin tool, which does not belong to a provider", async () => {
            await controller.admin("pgadmin", true, undefined, "a@b.c", "secret", "pma.workspace", true);

            expect(dbService.admin).toHaveBeenCalledWith({
                tool: "pgadmin",
                enable: true,
                disable: undefined,
                login: "a@b.c",
                password: "secret",
                hostname: "pma.workspace",
                skipPassword: true
            });
        });

        it("passes the create options on", async () => {
            dbService.create.mockResolvedValue("created");

            expect(await controller.create("main", "mariadb", "app", "pw", "root", "db.example.com", 5433, StorageType.VOLUME, "mariadb:11", "vol", 3307))
                .toBe("created");
            expect(dbService.create).toHaveBeenCalledWith({
                name: "main",
                provider: "mariadb",
                username: "app",
                password: "pw",
                rootPassword: "root",
                host: "db.example.com",
                port: 5433,
                storage: "volume",
                image: "mariadb:11",
                volume: "vol",
                containerPort: 3307
            });
        });

        it("passes the upgrade options on", async () => {
            await controller.upgrade("main", "mariadb", StorageType.FILESYSTEM, "vol", "mariadb:11", 3307);

            expect(dbService.upgrade).toHaveBeenCalledWith({
                name: "main",
                provider: "mariadb",
                storage: "filesystem",
                volume: "vol",
                image: "mariadb:11",
                containerPort: 3307
            });
        });

        it("passes the new password on", async () => {
            await controller.upgrade("cache", "redis", undefined, undefined, undefined, undefined, "new");

            expect(dbService.upgrade).toHaveBeenCalledWith({name: "cache", provider: "redis", password: "new"});
        });

        it("destroys with the force and yes flags", async () => {
            await controller.destroy("main", "mariadb", true, true);

            expect(dbService.destroy).toHaveBeenCalledWith({name: "main", provider: "mariadb", force: true, yes: true});
        });

        it("sets or shows the default instance", async () => {
            dbService.use.mockResolvedValue("mariadb: main");

            expect(await controller.use(undefined, "mariadb")).toBe("mariadb: main");
            expect(dbService.use).toHaveBeenCalledWith(undefined, "mariadb");
        });

        it("starts and stops", async () => {
            await controller.start("main", "mariadb", true);
            await controller.stop("main", "mariadb");

            expect(dbService.start).toHaveBeenCalledWith({name: "main", provider: "mariadb", restart: true});
            expect(dbService.stop).toHaveBeenCalledWith("main", "mariadb");
        });

        it("lists the instances of a provider", async () => {
            dbService.list.mockResolvedValue("table");

            expect(await controller.list("mariadb")).toBe("table");
            expect(dbService.list).toHaveBeenCalledWith({provider: "mariadb"});
        });

        it("dumps a database", async () => {
            await controller.dump("main", "mariadb", "shop");

            expect(dbService.dump).toHaveBeenCalledWith("main", "mariadb", {database: "shop"});
        });

        it("creates a backup", async () => {
            await controller.backup("main", "mariadb", undefined, undefined, "shop", "a.sql");

            expect(dbService.backup).toHaveBeenCalledWith("main", "mariadb", {database: "shop", filename: "a.sql"});
            expect(dbService.deleteBackup).not.toHaveBeenCalled();
        });

        it("deletes a backup with --delete", async () => {
            await controller.backup("main", "mariadb", true, true, "shop", "a.sql");

            expect(dbService.deleteBackup).toHaveBeenCalledWith("main", "mariadb", {database: "shop", filename: "a.sql", yes: true});
            expect(dbService.backup).not.toHaveBeenCalled();
        });

        it("restores a backup", async () => {
            await controller.restore("main", "mariadb", "shop", "a.sql");

            expect(dbService.restore).toHaveBeenCalledWith("main", "mariadb", {database: "shop", filename: "a.sql"});
        });

        it("migrates, optionally as a dry run and with the backups moved without asking", async () => {
            migrationService.migrate.mockResolvedValue("report");

            expect(await controller.migrate(undefined, true, true)).toBe("report");
            expect(migrationService.migrate).toHaveBeenCalledWith({dryRun: true, moveBackups: true});
        });

        it("migrates one provider only", async () => {
            migrationService.migrate.mockResolvedValue("report");

            await controller.migrate("pgsql");

            expect(migrationService.migrate).toHaveBeenCalledWith({provider: "pgsql", dryRun: undefined, moveBackups: undefined});
        });

        it("leaves the question about the backups to the migration when the flag is not passed", async () => {
            migrationService.migrate.mockResolvedValue("report");

            await controller.migrate();

            expect(migrationService.migrate).toHaveBeenCalledWith({dryRun: undefined, moveBackups: undefined});
        });
    });

    describe("completions", () => {
        it("completes the instance names", () => {
            dbService.getInstanceNames.mockReturnValue(["main"]);

            expect(controller.getInstanceNames("mariadb")).toEqual(["main"]);
            expect(dbService.getInstanceNames).toHaveBeenCalledWith("mariadb");
        });

        it("completes the providers", () => {
            dbService.getProviderTypes.mockReturnValue(["mariadb"]);

            expect(controller.getProviderTypes()).toEqual(["mariadb"]);
        });

        it("completes the admin tools", () => {
            dbService.getAdminTools.mockReturnValue(["phpmyadmin", "pgadmin"]);

            expect(controller.getAdminTools()).toEqual(["phpmyadmin", "pgadmin"]);
        });

        it("completes the databases, and stays quiet when the instance can't be reached", async () => {
            dbService.getDatabases.mockResolvedValueOnce(["shop"]);

            expect(await controller.getDatabases("main", "mariadb")).toEqual(["shop"]);

            dbService.getDatabases.mockRejectedValueOnce(new Error("not started"));

            expect(await controller.getDatabases("main", "mariadb")).toEqual([]);
        });
    });
});
