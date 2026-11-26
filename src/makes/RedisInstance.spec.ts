import {describe, it, expect} from "@jest/globals";
import {RedisInstance} from "./RedisInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<RedisInstance.Params> = {}) => {
    return new RedisInstance({name: "main", provider: DbProvider.REDIS, ...params});
};

describe("RedisInstance", () => {
    describe("names that must match the old redis plugin", () => {
        it("keeps the container name", () => {
            expect(make().containerName).toBe("redis-main.ws");
        });

        it("keeps the default volume name", () => {
            expect(make().defaultVolume).toBe("wocker-redis-main");
            expect(make({volume: "custom"}).volume).toBe("custom");
        });
    });

    it("falls back to the default Redis image", () => {
        expect(make().image).toBe("redis:8.6");
    });

    it("stores a local instance on the filesystem by default", () => {
        expect(make().storage).toBe(StorageType.FILESYSTEM);
    });

    it("keeps an external instance without a storage", () => {
        expect(make({host: "cache.example.com"}).storage).toBeUndefined();
    });

    describe("authEnv", () => {
        it("passes the password in the environment of redis-cli", () => {
            expect(make({password: "pw"}).authEnv).toEqual(["REDISCLI_AUTH=pw"]);
        });

        it("has nothing for an instance without a password", () => {
            expect(make().authEnv).toEqual([]);
        });
    });

    it("round-trips through toObject", () => {
        const params: RedisInstance.Params = {
            name: "main",
            provider: DbProvider.REDIS,
            host: "cache.example.com",
            port: 6380,
            password: "pw",
            image: "redis:7",
            containerPort: 6379
        };

        expect(make(params).toObject()).toEqual(params);
    });
});
