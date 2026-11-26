import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import {AdminServerService} from "./AdminServerService";
import {DbConfigService} from "./DbConfigService";
import {MariadbProvider} from "../providers/MariadbProvider";
import {MysqlProvider} from "../providers/MysqlProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";


describe("AdminServerService", () => {
    let dir: string;

    const dockerService = {
        getContainer: jest.fn<(name: string) => Promise<any>>()
    };

    const providers = [
        new MariadbProvider({} as any, {} as any, {} as any),
        new MysqlProvider({} as any, {} as any, {} as any),
        new PgsqlProvider({} as any, {} as any, {} as any)
    ];

    const make = () => {
        const configService = new DbConfigService({fs: new FileSystem(dir, vol as unknown as FileSystemDriver)} as any),
              registry = {
                  has: (type: string) => providers.some((provider) => provider.type === type),
                  get: (type: string) => providers.find((provider) => provider.type === type),
                  all: () => providers
              },
              repository = new DbInstanceRepository(configService, registry as any);

        return {
            repository,
            service: new AdminServerService(dockerService as any, repository, registry as any)
        };
    };

    const add = (repository: DbInstanceRepository, type: DbProvider, name: string, extra: object = {}) => {
        repository.save(providers.find((provider) => provider.type === type)!.make({name, provider: type, ...extra}));
    };

    const containers = (states: Record<string, boolean>) => {
        dockerService.getContainer.mockImplementation(async (name) => {
            return name in states ? {inspect: async () => ({State: {Running: states[name]}})} : null;
        });
    };

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";

        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
    });

    afterEach(() => {
        vol.reset();
    });

    it("collects the running instances of every provider of the tool, which is how one phpMyAdmin serves several types", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "maria", {rootPassword: "m"});
        add(repository, DbProvider.MYSQL, "my", {rootPassword: "y"});
        containers({"mariadb-maria.ws": true, "mysql-my.ws": true});

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.host)).toEqual([
            "mariadb-maria.ws",
            "mysql-my.ws"
        ]);
    });

    it("keeps the providers of other tools out", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "maria");
        add(repository, DbProvider.PGSQL, "pg");
        containers({"mariadb-maria.ws": true, "pgsql-pg.ws": true});

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["maria"]);
        expect((await service.list(DbAdminTool.PGADMIN)).map((server) => server.name)).toEqual(["pg"]);
    });

    it("lists the running instances first, and the external ones after them", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "remote", {host: "db.example.com", username: "u", password: "p"});
        add(repository, DbProvider.MARIADB, "local");
        containers({"mariadb-local.ws": true});

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["local", "remote"]);
    });

    it("skips an instance that has no container or whose container is not running", async () => {
        const {service, repository} = make();

        add(repository, DbProvider.MARIADB, "gone");
        add(repository, DbProvider.MARIADB, "stopped");
        add(repository, DbProvider.MARIADB, "up");
        containers({"mariadb-stopped.ws": false, "mariadb-up.ws": true});

        expect((await service.list(DbAdminTool.PHPMYADMIN)).map((server) => server.name)).toEqual(["up"]);
    });

    it("has nothing to list without instances", async () => {
        expect(await make().service.list(DbAdminTool.PHPMYADMIN)).toEqual([]);
    });
});
