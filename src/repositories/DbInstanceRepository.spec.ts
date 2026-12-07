import {describe, it, expect, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {DbInstanceRepository} from "./DbInstanceRepository";
import {MariadbInstance} from "../makes/MariadbInstance";
import {PgsqlInstance} from "../makes/PgsqlInstance";
import {ElasticProvider} from "../providers/ElasticProvider";
import {MariadbProvider} from "../providers/MariadbProvider";
import {MemcachedProvider} from "../providers/MemcachedProvider";
import {MongodbProvider} from "../providers/MongodbProvider";
import {MysqlProvider} from "../providers/MysqlProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
import {RedisProvider} from "../providers/RedisProvider";
import {DbConfigService} from "../services/DbConfigService";
import {DbProviderRegistry} from "../services/DbProviderRegistry";
import {DbProvider} from "../types/DbProvider";


describe("DbInstanceRepository", () => {
    let dir: string;

    const make = () => {
        const configService = new DbConfigService({fs: new FileSystem(dir, vol as unknown as FileSystemDriver)} as any),
              registry = new DbProviderRegistry(
                  new MariadbProvider({} as any, {} as any, {} as any),
                  new MysqlProvider({} as any, {} as any, {} as any),
                  new PgsqlProvider({} as any, {} as any, {} as any),
                  new RedisProvider({} as any, {} as any),
                  new ElasticProvider({} as any),
                  new MemcachedProvider({} as any),
                  new MongodbProvider({} as any, {} as any)
              );

        return new DbInstanceRepository(configService, registry);
    };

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

    it("saves instances and reads them back from the file", () => {
        make().save(instance("main", {rootPassword: "root", containerPort: 3307}));

        const repository = make();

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

    it("refuses an instance whose name an instance of another provider has", () => {
        const repository = make();

        repository.save(instance("main"));

        expect(() => repository.save(new PgsqlInstance({name: "main", provider: DbProvider.PGSQL})))
            .toThrow("Instance \"main\" already exists (MariaDB)");
        expect(make().list().map((item) => item.provider)).toEqual([DbProvider.MARIADB]);
    });

    it("writes a flat config with the default instance in front", () => {
        make().save(instance("main"));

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

    it("makes the first instance the default one, whatever provider the next ones are of", () => {
        const repository = make();

        repository.save(instance("first"));
        repository.save(instance("second"));
        repository.save(new PgsqlInstance({name: "pg", provider: DbProvider.PGSQL}));

        expect(make().getDefault()?.name).toBe("first");
        expect(make().isDefault(make().get("pg")!)).toBe(false);
    });

    it("has no default instance when the one in the config is gone", () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({default: "gone", instances: []}));

        expect(make().getDefault()).toBeUndefined();
    });

    it("writes the image down for an instance that has none in the config, so a new default image does not change it", () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({
            instances: [{name: "main", provider: "mariadb", storage: "filesystem"}]
        }));

        const repository = make();

        repository.save(repository.get("main")!);

        expect(readConfig().instances[0].image).toBe("mariadb:11.8");
    });

    it("updates an instance by name without duplicating it", () => {
        const repository = make();

        repository.save(instance("main", {image: "mariadb:10"}));
        repository.save(instance("main", {image: "mariadb:11"}));

        expect(make().list()).toHaveLength(1);
        expect(make().get("main")!.image).toBe("mariadb:11");
    });

    it("filters by name and provider", () => {
        const repository = make();

        repository.save(instance("a"));
        repository.save(instance("b"));

        expect(repository.list().map((item) => item.name)).toEqual(["a", "b"]);
        expect(repository.list({name: "b"}).map((item) => item.name)).toEqual(["b"]);
        expect(repository.list({provider: DbProvider.MARIADB})).toHaveLength(2);
        expect(repository.list({provider: "nope" as DbProvider})).toEqual([]);
    });

    it("changes the default instance", () => {
        const repository = make();

        repository.save(instance("a"));
        repository.save(instance("b"));
        repository.save(new PgsqlInstance({name: "pg", provider: DbProvider.PGSQL}));
        repository.setDefault("pg");

        expect(make().getDefault()?.name).toBe("pg");
        expect(readConfig().default).toBe("pg");
    });

    describe("remove", () => {
        it("removes the instance", () => {
            const repository = make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("b")!);

            expect(make().list().map((item) => item.name)).toEqual(["a"]);
        });

        it("forgets the default when the default instance is removed", () => {
            const repository = make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("a")!);

            expect(make().getDefault()).toBeUndefined();
            expect(readConfig()).not.toHaveProperty("default");
        });

        it("keeps the default when another instance is removed", () => {
            const repository = make();

            repository.save(instance("a"));
            repository.save(instance("b"));
            repository.remove(repository.get("b")!);

            expect(make().getDefault()?.name).toBe("a");
        });
    });

    describe("import", () => {
        it("adds only the instances that don't exist yet", () => {
            const repository = make();

            repository.save(instance("main", {image: "mariadb:11"}));
            repository.import([instance("main", {image: "mariadb:5"}), instance("other")]);

            const fresh = make();

            expect(fresh.list().map((item) => item.name)).toEqual(["main", "other"]);
            expect(fresh.get("main")!.image).toBe("mariadb:11");
        });

        it("does not make an imported instance the default on its own", () => {
            make().import([instance("a")]);

            expect(make().getDefault()).toBeUndefined();
        });

        it("sets the default instance when there is none yet", () => {
            make().import([instance("a"), instance("b")], "b");

            expect(make().getDefault()?.name).toBe("b");
        });

        it("keeps the default instance that is already set", () => {
            const repository = make();

            repository.save(instance("main"));
            repository.import([new PgsqlInstance({name: "other", provider: DbProvider.PGSQL})], "other");

            expect(make().getDefault()?.name).toBe("main");
        });

        it("does not know about the admin tool, which is configured separately", () => {
            make().import([instance("a")]);

            expect(readConfig().admin).toBeUndefined();
        });
    });

    it("fails clearly on an instance of an unknown provider", () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({
            instances: [{name: "x", provider: "oracle"}]
        }));

        expect(() => make().list()).toThrow("Instance \"x\" uses an unknown database provider \"oracle\"");
    });

    it("keeps the keys of the config it does not know about", () => {
        vol.writeFileSync(Path.join(dir, "config.json"), JSON.stringify({instances: [], custom: {a: 1}}));

        make().save(instance("main"));

        expect(readConfig().custom).toEqual({a: 1});
        expect(readConfig().instances).toHaveLength(1);
    });
});
