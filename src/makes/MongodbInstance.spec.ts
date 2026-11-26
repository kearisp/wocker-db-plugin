import {describe, it, expect} from "@jest/globals";
import {MongodbInstance} from "./MongodbInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<MongodbInstance.Params> = {}) => {
    return new MongodbInstance({name: "main", provider: DbProvider.MONGODB, ...params});
};

describe("MongodbInstance", () => {
    describe("names that must match the old mongodb plugin", () => {
        it("keeps the container name", () => {
            expect(make().containerName).toBe("mongodb-main.ws");
        });

        it("keeps the names of the volume of the data and of the one of the configuration", () => {
            expect(make().defaultVolume).toBe("wocker-mongodb-main");
            expect(make().volume).toBe("wocker-mongodb-main");
            expect(make().defaultConfigVolume).toBe("wocker-mongodb-config-main");
            expect(make().configVolume).toBe("wocker-mongodb-config-main");
        });

        it("prefers the stored volumes", () => {
            expect(make({volume: "data"}).volume).toBe("data");
            expect(make({configVolume: "config"}).configVolume).toBe("config");
            expect(make({volume: "data", configVolume: "config"}).defaultConfigVolume).toBe("wocker-mongodb-config-main");
        });
    });

    it("falls back to the default MongoDB image", () => {
        expect(make().image).toBe("mongo:8.0");
    });

    describe("storage", () => {
        it("is a volume for a local instance that has none, not the filesystem like for the other providers", () => {
            expect(make().storage).toBe(StorageType.VOLUME);
        });

        it("is none for an external instance", () => {
            expect(make({host: "mongo.example.com"}).storage).toBeUndefined();
        });
    });

    describe("auth", () => {
        it("logs in against the admin database, where the root user is", () => {
            expect(make({username: "root", password: "pw"}).auth)
                .toEqual(["--username", "root", "--password", "pw", "--authenticationDatabase", "admin"]);
        });

        it("has nothing for an instance without a user", () => {
            expect(make().auth).toEqual([]);
        });
    });

    describe("pinResources", () => {
        it("writes down the volume of the configuration with the volume of the data", () => {
            const instance = make();

            instance.pinResources();
            instance.name = "mongo-main";

            expect(instance.containerName).toBe("mongodb-main.ws");
            expect(instance.volume).toBe("wocker-mongodb-main");
            expect(instance.configVolume).toBe("wocker-mongodb-config-main");
            expect(instance.toObject()).toEqual(expect.objectContaining({
                name: "mongo-main",
                containerName: "mongodb-main.ws",
                volume: "wocker-mongodb-main",
                configVolume: "wocker-mongodb-config-main"
            }));
        });

        it("keeps volumes that were already custom", () => {
            const instance = make({volume: "data", configVolume: "config"});

            instance.pinResources();
            instance.name = "mongo-main";

            expect(instance.volume).toBe("data");
            expect(instance.configVolume).toBe("config");
        });
    });

    it("stores the configuration volume and the port only when they are set", () => {
        expect(make().toObject().configVolume).toBeUndefined();
        expect(make().toObject().port).toBeUndefined();
    });

    it("round-trips through toObject", () => {
        const params: MongodbInstance.Params = {
            name: "main",
            provider: DbProvider.MONGODB,
            username: "root",
            password: "pw",
            storage: StorageType.VOLUME,
            volume: "data",
            configVolume: "config",
            image: "mongo:6",
            containerPort: 27018
        };

        expect(make(params).toObject()).toEqual(params);
    });

    it("round-trips an external instance", () => {
        const params: MongodbInstance.Params = {
            name: "main",
            provider: DbProvider.MONGODB,
            host: "mongo.example.com",
            port: 27018,
            username: "root",
            password: "pw"
        };

        expect(make(params).toObject()).toEqual({...params, image: "mongo:8.0"});
    });
});
