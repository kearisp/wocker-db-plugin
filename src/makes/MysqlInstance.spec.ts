import {describe, it, expect} from "@jest/globals";
import {MysqlInstance} from "./MysqlInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


const make = (params: Partial<MysqlInstance.Params> = {}) => {
    return new MysqlInstance({name: "main", provider: DbProvider.MYSQL, ...params});
};

describe("MysqlInstance", () => {
    it("is named after its provider, apart from the MariaDB instance of the same name", () => {
        const instance = make();

        expect(instance.containerName).toBe("mysql-main.ws");
        expect(instance.defaultVolume).toBe("wocker-mysql-main");
        expect(instance.volume).toBe("wocker-mysql-main");
    });

    it("falls back to the default MySQL image", () => {
        expect(make().image).toBe("mysql:8.4");
    });

    it("stores a local instance on the filesystem by default", () => {
        expect(make().storage).toBe(StorageType.FILESYSTEM);
        expect(make({host: "db.example.com"}).storage).toBeUndefined();
    });

    it("uses the password as the root password when there is none", () => {
        expect(make({password: "pw"}).rootPassword).toBe("pw");
        expect(make({password: "pw", rootPassword: "root"}).rootPassword).toBe("root");
    });

    describe("auth", () => {
        it("signs in as root to a local instance", () => {
            expect(make({username: "app", rootPassword: "root"}).auth).toEqual(["-uroot"]);
        });

        it("signs in with the own user to an external instance", () => {
            expect(make({host: "db.example.com", username: "app", password: "pw"}).auth).toEqual(["-uapp"]);
        });

        it("passes the password in the environment, not in the arguments", () => {
            expect(make({rootPassword: "root"}).authEnv).toEqual(["MYSQL_PWD=root"]);
            expect(make({host: "db.example.com", username: "app", password: "pw"}).authEnv).toEqual(["MYSQL_PWD=pw"]);
            expect(make({rootPassword: "s3cret"}).auth.join(" ")).not.toContain("s3cret");
        });

        it("has no environment without a password", () => {
            expect(make().authEnv).toEqual([]);
        });
    });

    it("round-trips through toObject, without a password hash that MySQL does not have", () => {
        const params: MysqlInstance.Params = {
            name: "main",
            provider: DbProvider.MYSQL,
            username: "app",
            password: "pw",
            rootPassword: "root",
            storage: StorageType.VOLUME,
            volume: "custom",
            image: "mysql:8.4",
            containerPort: 3307
        };

        expect(make(params).toObject()).toEqual(params);
    });
});
