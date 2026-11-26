import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {BackupService} from "./BackupService";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
    promptSelect: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("BackupService", () => {
    let appDir: string;

    const provider = {type: "mariadb", legacyBackups: "plugins/mariadb/dump"} as any;
    const instance = (name = "main", providerType = "mariadb") => ({name, provider: providerType}) as any;

    const make = () => {
        return new BackupService(new FileSystem(appDir, vol as unknown as FileSystemDriver) as any, {fs: new FileSystem(Path.join(appDir, "plugins", "db"), vol as unknown as FileSystemDriver)} as any);
    };

    const legacy = (...parts: string[]) => Path.join(appDir, "plugins", "mariadb", "dump", ...parts);
    const backups = (...parts: string[]) => Path.join(appDir, "plugins", "db", "backups", ...parts);

    const write = (path: string, content = "x") => {
        vol.mkdirSync(Path.dirname(path), {recursive: true});
        vol.writeFileSync(path, content);
    };

    beforeEach(() => {
        vol.reset();
        appDir = "/wocker";

        jest.resetAllMocks();
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    describe("path", () => {
        it("lays the backups out as <instance>/<database>/<file>", () => {
            const service = make();

            expect(service.path(instance())).toBe("main");
            expect(service.path(instance(), "shop")).toBe("main/shop");
            expect(service.path(instance(), "shop", "a.sql")).toBe("main/shop/a.sql");
        });

        it("shares the directory between providers that have an instance of the same name", () => {
            expect(make().path(instance("main", "pgsql"), "shop")).toBe(make().path(instance("main", "mariadb"), "shop"));
        });

        it("lives in the directory of this plugin, not in the one of the old plugin", () => {
            expect(make().fs.path()).toBe(Path.join(appDir, "plugins", "db", "backups"));
        });

        it.each(["2026-11-26 12-30.sql", "магазин", "db.v2", "..hidden"])("accepts %s", (name) => {
            expect(make().path(instance(), name, name)).toBe(`main/${name}/${name}`);
        });

        it.each(["..", ".", "../x", "a/b", "a\\b", "a\0b"])("refuses %j as a database or a file name", (name) => {
            expect(() => make().path(instance(), name)).toThrow("Invalid database name");
            expect(() => make().path(instance(), "shop", name)).toThrow("Invalid backup file name");
        });

        it("refuses an instance name that could leave the directory", () => {
            expect(() => make().path(instance("../x"))).toThrow("is invalid");
        });

        it("needs a database to point to a file", () => {
            expect(() => make().path(instance(), undefined, "a.sql")).toThrow("Database is required");
        });
    });

    describe("list", () => {
        it("lists a directory and treats a missing one as empty", () => {
            write(backups("main", "shop", "a.sql"));
            write(backups("main", "shop", "b.sql"));

            expect(make().list("main/shop").sort()).toEqual(["a.sql", "b.sql"]);
            expect(make().list("nope")).toEqual([]);
        });
    });

    describe("pick", () => {
        it("asks for the database and the file among the existing backups", async () => {
            write(backups("main", "shop", "a.sql"));
            write(backups("main", "blog", "b.sql"));
            prompts.promptSelect.mockResolvedValueOnce("shop").mockResolvedValueOnce("a.sql");

            expect(await make().pick(instance())).toEqual({database: "shop", filename: "a.sql"});
            expect(prompts.promptSelect).toHaveBeenNthCalledWith(1, expect.objectContaining({options: ["blog", "shop"]}));
            expect(prompts.promptSelect).toHaveBeenNthCalledWith(2, expect.objectContaining({options: ["a.sql"]}));
        });

        it("does not ask for what was passed", async () => {
            expect(await make().pick(instance(), {database: "shop", filename: "a.sql"})).toEqual({database: "shop", filename: "a.sql"});
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("offers nothing for an instance that has no backups yet", async () => {
            prompts.promptSelect.mockResolvedValue("x");

            await make().pick(instance("fresh"), {filename: "a.sql"});

            expect(prompts.promptSelect).toHaveBeenCalledWith(expect.objectContaining({options: []}));
        });
    });

    describe("delete", () => {
        it("deletes a backup that was confirmed", async () => {
            write(backups("main", "shop", "a.sql"));
            write(backups("main", "shop", "b.sql"));

            await make().delete(instance(), {database: "shop", filename: "a.sql", yes: true});

            expect(vol.existsSync(backups("main", "shop", "a.sql"))).toBe(false);
            expect(vol.existsSync(backups("main", "shop", "b.sql"))).toBe(true);
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
        });

        it("asks for the confirmation, and keeps the file when it is not given", async () => {
            write(backups("main", "shop", "a.sql"));
            prompts.promptConfirm.mockResolvedValue(false);

            await expect(make().delete(instance(), {database: "shop", filename: "a.sql"})).rejects.toThrow("Canceled");
            expect(vol.existsSync(backups("main", "shop", "a.sql"))).toBe(true);
        });

        it("fails when there is no such backup", async () => {
            await expect(make().delete(instance(), {database: "shop", filename: "nope.sql", yes: true})).rejects.toThrow("does not exists");
        });

        it("refuses a name that could leave the directory", async () => {
            await expect(make().delete(instance(), {database: "shop", filename: "../../x", yes: true})).rejects.toThrow("Invalid backup file name");
        });
    });

    describe("legacy", () => {
        it("finds nothing when the old plugin has no backups", () => {
            expect(make().legacy(provider)).toEqual([]);
        });

        it("finds nothing for a provider that has no old backups directory", () => {
            write(legacy("main", "shop", "a.sql"));

            expect(make().legacy({type: "mariadb"} as any)).toEqual([]);
        });

        it("lists the files of the old plugin, without the directories", () => {
            write(legacy("main", "shop", "b.sql"));
            write(legacy("main", "shop", "a.sql"));
            write(legacy("other", "blog", "c.sql"));
            vol.mkdirSync(legacy("empty"), {recursive: true});

            expect(make().legacy(provider)).toEqual([
                "main/shop/a.sql",
                "main/shop/b.sql",
                "other/blog/c.sql"
            ]);
        });
    });

    describe("move", () => {
        it("moves the files into the directory of this plugin, keeping the layout", () => {
            write(legacy("main", "shop", "a.sql"), "one");
            write(legacy("other", "blog", "b.sql"), "two");

            const result = make().move(provider);

            expect(result).toEqual({moved: ["main/shop/a.sql", "other/blog/b.sql"], skipped: []});
            expect(vol.readFileSync(backups("main", "shop", "a.sql"), "utf8")).toBe("one");
            expect(vol.readFileSync(backups("other", "blog", "b.sql"), "utf8")).toBe("two");
            expect(vol.existsSync(legacy("main", "shop", "a.sql"))).toBe(false);
        });

        it("removes the directories that moving left empty, and nothing else of the old plugin", () => {
            write(legacy("main", "shop", "a.sql"));
            write(Path.join(appDir, "plugins", "mariadb", "config.json"), "{}");

            make().move(provider);

            expect(vol.existsSync(legacy())).toBe(false);
            expect(vol.readFileSync(Path.join(appDir, "plugins", "mariadb", "config.json"), "utf8")).toBe("{}");
        });

        it("never overwrites a backup that is already there, and leaves that file where it was", () => {
            write(legacy("main", "shop", "a.sql"), "old");
            write(legacy("main", "shop", "b.sql"), "old b");
            write(backups("main", "shop", "a.sql"), "new");

            const result = make().move(provider);

            expect(result).toEqual({moved: ["main/shop/b.sql"], skipped: ["main/shop/a.sql"]});
            expect(vol.readFileSync(backups("main", "shop", "a.sql"), "utf8")).toBe("new");
            expect(vol.readFileSync(legacy("main", "shop", "a.sql"), "utf8")).toBe("old");
            expect(vol.existsSync(legacy("main", "shop", "b.sql"))).toBe(false);
        });

        it("keeps the old directory while a file in it was not moved", () => {
            write(legacy("main", "shop", "a.sql"));
            write(backups("main", "shop", "a.sql"));

            make().move(provider);

            expect(vol.existsSync(legacy("main", "shop", "a.sql"))).toBe(true);
        });

        it("has nothing to do the second time", () => {
            write(legacy("main", "shop", "a.sql"));

            make().move(provider);

            expect(make().move(provider)).toEqual({moved: [], skipped: []});
            expect(vol.existsSync(backups("main", "shop", "a.sql"))).toBe(true);
        });

        it("tells where the backups go", () => {
            expect(make().target()).toBe(Path.join("plugins", "db", "backups"));
        });

        describe("with renamed instances", () => {
            it("puts the backups of a renamed instance into the directory of its new name, keeping the rest of the layout", () => {
                write(legacy("default", "shop", "a.sql"), "one");
                write(legacy("main", "blog", "b.sql"), "two");

                const result = make().move(provider, new Map([["default", "pg-default"]]));

                expect(result).toEqual({moved: ["default/shop/a.sql", "main/blog/b.sql"], skipped: []});
                expect(vol.readFileSync(backups("pg-default", "shop", "a.sql"), "utf8")).toBe("one");
                expect(vol.readFileSync(backups("main", "blog", "b.sql"), "utf8")).toBe("two");
                expect(vol.existsSync(backups("default"))).toBe(false);
            });

            it("does not mix them with the backups of the instance that has the old name", () => {
                write(backups("default", "shop", "maria.sql"), "maria");
                write(legacy("default", "shop", "pg.sql"), "pg");

                make().move(provider, new Map([["default", "pg-default"]]));

                expect(vol.readdirSync(backups("default", "shop"))).toEqual(["maria.sql"]);
                expect(vol.readdirSync(backups("pg-default", "shop"))).toEqual(["pg.sql"]);
            });

            it("leaves the backups of an instance that stays behind where they are", () => {
                write(legacy("default", "shop", "a.sql"), "one");
                write(legacy("main", "blog", "b.sql"), "two");

                const result = make().move(provider, new Map([["default", null]]));

                expect(result).toEqual({moved: ["main/blog/b.sql"], skipped: []});
                expect(vol.readFileSync(legacy("default", "shop", "a.sql"), "utf8")).toBe("one");
                expect(vol.existsSync(backups("default"))).toBe(false);
            });

            it("never overwrites a backup of the new name either", () => {
                write(legacy("default", "shop", "a.sql"), "old");
                write(backups("pg-default", "shop", "a.sql"), "new");

                const result = make().move(provider, new Map([["default", "pg-default"]]));

                expect(result).toEqual({moved: [], skipped: ["default/shop/a.sql"]});
                expect(vol.readFileSync(backups("pg-default", "shop", "a.sql"), "utf8")).toBe("new");
                expect(vol.readFileSync(legacy("default", "shop", "a.sql"), "utf8")).toBe("old");
            });
        });
    });

    describe("legacy with renamed instances", () => {
        it("does not list the files of an instance that stays behind, and lists the others under their old paths", () => {
            write(legacy("default", "shop", "a.sql"));
            write(legacy("other", "shop", "b.sql"));
            write(legacy("main", "shop", "c.sql"));

            const renames = new Map<string, string | null>([["default", null], ["other", "other-new"]]);

            expect(make().legacy(provider, renames)).toEqual(["main/shop/c.sql", "other/shop/b.sql"]);
            expect(make().legacy(provider)).toHaveLength(3);
        });
    });
});
