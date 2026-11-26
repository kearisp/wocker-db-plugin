import {describe, it, expect} from "@jest/globals";
import {ElasticInstance} from "./ElasticInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<ElasticInstance.Params> = {}) => {
    return new ElasticInstance({name: "main", provider: DbProvider.ELASTIC, ...params});
};

describe("ElasticInstance", () => {
    describe("names", () => {
        it("names the container like the other providers do", () => {
            expect(make().containerName).toBe("elastic-main.ws");
        });

        it("names the default volume after the provider and the instance", () => {
            expect(make().defaultVolume).toBe("wocker-elastic-main");
            expect(make().volume).toBe("wocker-elastic-main");
            expect(make({volume: "custom"}).volume).toBe("custom");
        });
    });

    it("falls back to the default Elasticsearch image", () => {
        expect(make().image).toBe("docker.elastic.co/elasticsearch/elasticsearch:8.15.3");
    });

    describe("storage", () => {
        it("is a volume for a local instance that has none, not the filesystem like for the other providers", () => {
            expect(make().storage).toBe(StorageType.VOLUME);
        });

        it("is left as it is when it is set", () => {
            expect(make({storage: StorageType.FILESYSTEM}).storage).toBe(StorageType.FILESYSTEM);
        });

        it("is none for an external instance", () => {
            expect(make({host: "es.example.com"}).storage).toBeUndefined();
        });
    });

    describe("hasAuth", () => {
        it("is on when there is a password", () => {
            expect(make({password: "pw"}).hasAuth).toBe(true);
        });

        it("is off without a password", () => {
            expect(make().hasAuth).toBe(false);
        });
    });

    it("round-trips through toObject", () => {
        const params: ElasticInstance.Params = {
            name: "main",
            provider: DbProvider.ELASTIC,
            host: "es.example.com",
            port: 9201,
            password: "pw",
            image: "docker.elastic.co/elasticsearch/elasticsearch:7.17.0",
            containerPort: 9200
        };

        expect(make(params).toObject()).toEqual(params);
    });

    it("stores a local instance with its volume", () => {
        expect(make({password: "pw"}).toObject()).toEqual({
            name: "main",
            provider: "elastic",
            password: "pw",
            storage: "volume",
            image: "docker.elastic.co/elasticsearch/elasticsearch:8.15.3"
        });
    });
});
