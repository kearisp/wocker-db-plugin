import {describe, it, expect} from "@jest/globals";
import {PgsqlInstance} from "./PgsqlInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<PgsqlInstance.Params> = {}) => {
    return new PgsqlInstance({name: "main", provider: DbProvider.PGSQL, ...params});
};

describe("PgsqlInstance", () => {
    describe("names that must match the old pgsql plugin", () => {
        it("keeps the container name", () => {
            expect(make().containerName).toBe("pgsql-main.ws");
        });

        it("keeps the default volume name", () => {
            expect(make().defaultVolume).toBe("wocker-pgsql-main");
            expect(make({volume: "custom"}).volume).toBe("custom");
        });
    });

    it("falls back to the default Postgres image", () => {
        expect(make().image).toBe("postgres:18-alpine");
    });

    it("stores a local instance on the filesystem by default", () => {
        expect(make().storage).toBe(StorageType.FILESYSTEM);
    });

    describe("data path", () => {
        it.each([
            ["postgres:18-alpine", "/var/lib/postgresql"],
            ["postgres:18", "/var/lib/postgresql"],
            ["postgres:19.1", "/var/lib/postgresql"],
            ["postgres:17", "/var/lib/postgresql/data"],
            ["postgres:17.5-alpine", "/var/lib/postgresql/data"],
            ["postgres:9.6", "/var/lib/postgresql/data"],
            ["postgres:latest", "/var/lib/postgresql/data"],
            ["postgres:alpine", "/var/lib/postgresql/data"],
            ["postgres", "/var/lib/postgresql/data"]
        ])("of %s is %s", (image, path) => {
            expect(make({image}).dataPath).toBe(path);
        });
    });

    describe("auth", () => {
        it("names the user of a local instance", () => {
            expect(make({username: "app"}).auth).toEqual(["-U", "app"]);
            expect(make().auth).toEqual([]);
        });

        it("adds the host and the port of an external instance", () => {
            expect(make({host: "db.example.com", port: 5433, username: "app"}).auth)
                .toEqual(["-U", "app", "--host", "db.example.com", "--port", "5433"]);
        });

        it("leaves out the port when there is none", () => {
            expect(make({host: "db.example.com", username: "app"}).auth).toEqual(["-U", "app", "--host", "db.example.com"]);
        });

        it("passes the password in the environment", () => {
            expect(make({password: "pw"}).authEnv).toEqual(["PGPASSWORD=pw"]);
            expect(make().authEnv).toEqual([]);
        });
    });

    it("round-trips through toObject", () => {
        const params: PgsqlInstance.Params = {
            name: "main",
            provider: DbProvider.PGSQL,
            username: "app",
            password: "pw",
            host: "db.example.com",
            port: 5433,
            image: "postgres:17",
            containerPort: 5432
        };

        expect(make(params).toObject()).toEqual(params);
    });
});
