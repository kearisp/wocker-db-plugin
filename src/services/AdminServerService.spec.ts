import {describe, it, expect, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import {DbTestContext} from "../../test/DbTestContext";
import {AdminServerService} from "./AdminServerService";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";


describe("AdminServerService", () => {
    let ctx: DbTestContext;

    const make = () => ({
        repository: ctx.get(DbInstanceRepository),
        service: ctx.get(AdminServerService)
    });

    const add = (repository: DbInstanceRepository, type: DbProvider, name: string, extra: object = {}) => {
        repository.save(ctx.get(DbProviderRegistry).get(type).make({name, provider: type, ...extra}));
    };

    beforeEach(async () => {
        vol.reset();

        ctx = await DbTestContext.build({dir: "/wocker"});
    });

    afterEach(() => {
        vol.reset();
    });

    it("collects the running instances of every provider of the tool, which is how one phpMyAdmin serves several types", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "maria", {rootPassword: "m"});
        add(repository, DbProvider.MYSQL, "my", {rootPassword: "y"});
        await ctx.run("mariadb-maria.ws", "mysql-my.ws");

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.host)).toEqual([
            "mariadb-maria.ws",
            "mysql-my.ws"
        ]);
    });

    it("keeps the providers of other tools out", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "maria");
        add(repository, DbProvider.PGSQL, "pg");
        await ctx.run("mariadb-maria.ws", "pgsql-pg.ws");

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["maria"]);
        expect((await service.list(DbAdminTool.PGADMIN)).map((server) => server.name)).toEqual(["pg"]);
    });

    it("lists the running instances first, and the external ones after them", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "remote", {host: "db.example.com", username: "u", password: "p"});
        add(repository, DbProvider.MARIADB, "local");
        await ctx.run("mariadb-local.ws");

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["local", "remote"]);
    });

    it("skips an instance that has no container or whose container is not running", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "gone");
        add(repository, DbProvider.MARIADB, "stopped");
        add(repository, DbProvider.MARIADB, "up");
        await ctx.create("mariadb-stopped.ws");
        await ctx.run("mariadb-up.ws");

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["up"]);
    });

    it("has nothing to list without instances", async () => {
        expect(await make().service.list(DbAdminTool.PHPMYADMIN)).toEqual([]);
    });
});
