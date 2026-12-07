import {describe, it, expect} from "@jest/globals";
import {MemcachedInstance} from "./MemcachedInstance";
import {DbInstance} from "./DbInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<DbInstance.Params> = {}) => {
    return new MemcachedInstance({name: "main", provider: DbProvider.MEMCACHED, ...params});
};

describe("MemcachedInstance", () => {
    describe("names that must match the old memcached plugin", () => {
        it("keeps the container name", () => {
            expect(make().containerName).toBe("memcached-main.ws");
        });
    });

    it("falls back to the default Memcached image", () => {
        expect(make().image).toBe("memcached:1.6-alpine");
    });

    describe("storage", () => {
        it("has none: it is memory only, not the filesystem like for the other providers", () => {
            expect(make().storage).toBeUndefined();
            expect(make().toObject().storage).toBeUndefined();
        });

        it("drops a storage and a volume that are passed", () => {
            const instance = make({storage: StorageType.VOLUME, volume: "custom"});

            expect(instance.storage).toBeUndefined();
            expect(instance.toObject().storage).toBeUndefined();
            expect(instance.toObject().volume).toBeUndefined();
        });
    });

    it("round-trips through toObject", () => {
        const params: DbInstance.Params = {
            name: "main",
            provider: DbProvider.MEMCACHED,
            image: "memcached:1.6",
            containerPort: 11211
        };

        expect(make(params).toObject()).toEqual(params);
    });
});
