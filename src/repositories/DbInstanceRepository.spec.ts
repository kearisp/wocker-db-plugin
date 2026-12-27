import {describe, it, expect, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import Path from "path";
import {DbTestContext} from "../../test/DbTestContext";
import {DbInstanceRepository} from "./DbInstanceRepository";
import {MariadbInstance} from "../makes/MariadbInstance";
import {PgsqlInstance} from "../makes/PgsqlInstance";
import {DbProvider} from "../types/DbProvider";


describe("DbInstanceRepository", () => {
    let dir: string;

    // A context of its own every time: it reads what is in the file, as a new process would.
    const make = async () => (await DbTestContext.build({dir, pluginDir: dir})).get(DbInstanceRepository);

    const instance = (name: string, extra: Partial<MariadbInstance.Params> = {}) => {
        return new MariadbInstance({name, provider: DbProvider.MARIADB, username: "app", password: "pw", ...extra});
    };

    const readConfig = () => JSON.parse(vol.readFileSync(Path.join(dir, "config.json"), "utf8").toString());

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        vol.mkdirSync(dir, {recursive: true});
    });

    afterEach(() => {
        vol.reset();
    });

    it("saves instances and reads them back from the file", async () => {
        (await make()).save(instance("main", {rootPassword: "root", containerPort: 3307}));

        const repository = await make();

        expect(repository.has("main")).toBe(true);
        expect(repository.has("nope")).toBe(false);
        expect(repository.get("main")).toBeInstanceOf(MariadbInstance);
        expect(repository.get("main")).toMatchObject({
            name: "main",
            username: "app",
            rootPassword: "root",
            containerPort: 3307
        });
        expect(repository.get("nope")).toBeUndefined();
    });

    it("refuses an instance whose name an instance of another provider has", async () => {
        const repository = await make();

        repository.save(instance("main"));

        expect(() => repository.save(new PgsqlInstance({name: "main", provider: DbProvider.PGSQL})))
            .toThrow("Instance \"main\" already exists (MariaDB)");
        expect((await make()).list().map((item) => item.provider)).toEqual([DbProvider.MARIADB]);
    });

    it("writes a flat config with the default instance in front", async () => {
        (await make()).save(instance("main"));

        expect(readConfig()).toEqual({
            default: "main",
            instances: [{
                name: "main",
                provider: "mariadb",
                username: "app",
                password: "pw",
                rootPassword: "pw",
                storage: "filesystem",
                image: "mariadb:11.8"
            }]
        });
        expect(Object.keys(readConfig())).toEqual(["default", "instances"]);
    });

    it("makes the first instance the default one, whatever provider the next ones are of", async () => {
        const repository = await make();

        repository.save(instance("first"));
        repository.save(instance("second"));
        repository.save(new PgsqlInstance({name: "pg", provider: DbProvider.PGSQL}));

        expect((await make()).getDefault()?.name).toBe("first");
        expect((await make()).isDefault((await make()).get("pg")!)).toBe(false);
    });

    it("has no default instance when the one in the config is gone", async () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({default: "gone", instances: []}));

        expect((await make()).getDefault()).toBeUndefined();
    });

    it("writes the image down for an instance that has none in the config, so a new default image does not change it", async () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({
            instances: [{name: "main", provider: "mariadb", storage: "filesystem"}]
        }));

        const repository = await make();

        repository.save(repository.get("main")!);

        expect(readConfig().instances[0].image).toBe("mariadb:11.8");
    });

    it("updates an instance by name without duplicating it", async () => {
        const repository = await make();

        repository.save(instance("main", {image: "mariadb:10"}));
        repository.save(instance("main", {image: "mariadb:11"}));

        expect((await make()).list()).toHaveLength(1);
        expect((await make()).get("main")!.image).toBe("mariadb:11");
    });

    it("filters by name and provider", async () => {
        const repository = await make();

        repository.save(instance("a"));
        repository.save(instance("b"));

        expect(repository.list().map((item) => item.name)).toEqual(["a", "b"]);
        expect(repository.list({name: "b"}).map((item) => item.name)).toEqual(["b"]);
        expect(repository.list({provider: DbProvider.MARIADB})).toHaveLength(2);
        expect(repository.list({provider: "nope" as DbProvider})).toEqual([]);
    });

    it("changes the default instance", async () => {
        const repository = await make();

        repository.save(instance("a"));
        repository.save(instance("b"));
        repository.save(new PgsqlInstance({name: "pg", provider: DbProvider.PGSQL}));
        repository.setDefault("pg");

        expect((await make()).getDefault()?.name).toBe("pg");
        expect(readConfig().default).toBe("pg");
    });

    describe("remove", () => {
        it("removes the instance", async () => {
            const repository = await make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("b")!);

            expect((await make()).list().map((item) => item.name)).toEqual(["a"]);
        });

        it("forgets the default when the default instance is removed", async () => {
            const repository = await make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("a")!);

            expect((await make()).getDefault()).toBeUndefined();
            expect(readConfig()).not.toHaveProperty("default");
        });

        it("keeps the default when another instance is removed", async () => {
            const repository = await make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("b")!);

            expect((await make()).getDefault()?.name).toBe("a");
        });
    });

    describe("import", () => {
        it("adds only the instances that don't exist yet", async () => {
            const repository = await make();

            repository.save(instance("main", {image: "mariadb:11"}));
            repository.import([instance("main", {image: "mariadb:5"}), instance("other")]);

            const fresh = await make();

            expect(fresh.list().map((item) => item.name)).toEqual(["main", "other"]);
            expect(fresh.get("main")!.image).toBe("mariadb:11");
        });

        it("does not make an imported instance the default on its own", async () => {
            (await make()).import([instance("a")]);

            expect((await make()).getDefault()).toBeUndefined();
        });

        it("sets the default instance when there is none yet", async () => {
            (await make()).import([instance("a"), instance("b")], "b");

            expect((await make()).getDefault()?.name).toBe("b");
        });

        it("keeps the default instance that is already set", async () => {
            const repository = await make();

            repository.save(instance("main"));
            repository.import([new PgsqlInstance({name: "other", provider: DbProvider.PGSQL})], "other");

            expect((await make()).getDefault()?.name).toBe("main");
        });

        it("does not know about the admin tool, which is configured separately", async () => {
            (await make()).import([instance("a")]);

            expect(readConfig().admin).toBeUndefined();
        });
    });

    it("fails clearly on an instance of an unknown provider", async () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({
            instances: [{name: "x", provider: "oracle"}]
        }));

        const repository = await make();

        expect(() => repository.list()).toThrow("Instance \"x\" uses an unknown database provider \"oracle\"");
    });

    it("keeps the keys of the config it does not know about", async () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({instances: [], custom: {a: 1}}));

        (await make()).save(instance("main"));

        expect(readConfig().custom).toEqual({a: 1});
        expect(readConfig().instances).toHaveLength(1);
    });
});
