import {describe, it, expect} from "@jest/globals";
import {Image} from "@wocker/helpers";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {ElasticProvider} from "../providers/ElasticProvider";
import {MariadbProvider} from "../providers/MariadbProvider";
import {MemcachedProvider} from "../providers/MemcachedProvider";
import {MongodbProvider} from "../providers/MongodbProvider";
import {MysqlProvider} from "../providers/MysqlProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
import {RedisProvider} from "../providers/RedisProvider";
import {DbProvider} from "../types/DbProvider";


describe("DbProviderRegistry", () => {
    const registry = new DbProviderRegistry(
        new MariadbProvider({} as any, {} as any, {} as any),
        new MysqlProvider({} as any, {} as any, {} as any),
        new PgsqlProvider({} as any, {} as any, {} as any),
        new RedisProvider({} as any, {} as any),
        new ElasticProvider({} as any),
        new MemcachedProvider({} as any),
        new MongodbProvider({} as any, {} as any)
    );

    it("has a provider for every type", () => {
        expect(registry.all().map((provider) => provider.type).sort()).toEqual([...DbProvider.values()].sort());
    });

    // "latest" moves to a new major version on its own, and a database does not always start on the data of an older one.
    it.each(DbProvider.values())("gives a %s instance a default image pinned to a version", (type) => {
        const {image} = registry.get(type).make({name: "main", provider: type}),
              {tag} = Image.parse(image);

        expect(tag).toBeTruthy();
        expect(tag).not.toBe("latest");
    });
});
