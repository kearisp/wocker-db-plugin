import {describe, it, expect} from "@jest/globals";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";
import {InstanceTable} from "./InstanceTable";
import {MariadbInstance} from "./MariadbInstance";


describe("InstanceTable", () => {
    const local = () => new MariadbInstance({
        name: "main",
        provider: DbProvider.MARIADB,
        username: "app",
        storage: StorageType.VOLUME
    });

    const external = () => new MariadbInstance({
        name: "remote",
        provider: DbProvider.MARIADB,
        host: "db.example.com",
        username: "u"
    });

    const rows = (table: InstanceTable) => table.toString().split("\n").filter((line) => line.includes("│"));

    it("has the columns of the instance list", () => {
        const [head] = rows(new InstanceTable());

        for(const label of ["Name", "Provider", "Image", "Host", "User", "External", "Storage", "IP"]) {
            expect(head).toContain(label);
        }
    });

    it("shows a local instance with its container, image, storage and IP", () => {
        const [, row] = rows(new InstanceTable().pushInstance(local(), {isDefault: false, ip: "172.18.0.5"}));

        expect(row).toContain("main");
        expect(row).not.toContain("(default)");
        expect(row).toContain("MariaDB");
        expect(row).toContain("mariadb:11.8");
        expect(row).toContain("mariadb-main.ws");
        expect(row).toContain("app");
        expect(row).toContain("false");
        expect(row).toContain("volume");
        expect(row).toContain("172.18.0.5");
    });

    it("marks the default instance", () => {
        const [, row] = rows(new InstanceTable().pushInstance(local(), {isDefault: true}));

        expect(row).toContain("main (default)");
    });

    it("shows an external instance by its host, without image, storage and IP", () => {
        const [, row] = rows(new InstanceTable().pushInstance(external(), {isDefault: false}));

        expect(row).toContain("db.example.com");
        expect(row).toContain("true");
        expect(row).not.toContain("mariadb:11.8");
        expect(row).not.toContain("filesystem");
        expect(row).toContain("-");
    });
});
