import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {
    ApplicationContext,
    Global,
    Module,
    FILE_SYSTEM_DRIVER_KEY,
    PLUGIN_DIR_KEY,
    WOCKER_DATA_DIR_KEY
} from "@wocker/core";
import {Test} from "@wocker/testing";
import {vol} from "memfs";
import Path from "path";
import DbPlugin from "./index";


const dockerService = {
    getContainer: jest.fn<(name: string) => Promise<any>>(),
    listContainer: jest.fn<(params?: any) => Promise<any[]>>(),
    removeContainer: jest.fn<(name: string) => Promise<void>>()
};

// Stands in for the docker and proxy modules of ws, which a plugin gets from the host.
@Global()
@Module({
    providers: [
        {
            provide: "DOCKER_SERVICE",
            useValue: dockerService
        },
        {
            provide: "PROXY_SERVICE",
            useValue: {
                start: async () => undefined
            }
        }
    ],
    exports: ["DOCKER_SERVICE", "PROXY_SERVICE"]
})
class HostModule {}

describe("DbPlugin", () => {
    let dir: string,
        context: ApplicationContext;

    const configPath = () => Path.join(dir, "plugins", "db", "config.json");

    const readConfig = () => JSON.parse(vol.readFileSync(configPath(), "utf8").toString());

    const ws = (args: string[]) => context.run(["node", "ws", ...args]);

    const writeLegacy = (config: unknown, plugin = "mariadb") => {
        vol.mkdirSync(Path.join(dir, "plugins", plugin), {recursive: true});
        vol.writeFileSync(Path.join(dir, "plugins", plugin, "config.json"), JSON.stringify(config));
    };

    beforeEach(async () => {
        vol.reset();
        dir = "/wocker";

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.listContainer.mockResolvedValue([]);
        jest.spyOn(console, "info").mockImplementation(() => {});

        context = await Test
            .createTestingModule({
                imports: [
                    HostModule,
                    {
                        module: DbPlugin,
                        providers: [
                            {
                                provide: PLUGIN_DIR_KEY,
                                useValue: Path.join(dir, "plugins", "db")
                            }
                        ]
                    }
                ]
            })
            .overrideProvider(FILE_SYSTEM_DRIVER_KEY).useValue(vol)
            .overrideProvider(WOCKER_DATA_DIR_KEY).useValue(dir)
            .build();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("runs a command through the real DI container and CLI", async () => {
        expect(await ws(["db:ls"])).toContain("Provider");
    });

    it("migrates the config of the old mariadb plugin and shows it in the list", async () => {
        writeLegacy({
            default: "main",
            services: [
                {name: "main", username: "app", password: "pw", rootPassword: "root"},
                {name: "other", username: "app", password: "pw"}
            ]
        });

        expect(await ws(["db:migrate"])).toContain("Migrated 2 instances");

        const table = await ws(["db:ls"]);

        expect(table).toContain("main (default)");
        expect(table).toContain("mariadb-main.ws");
        expect(table).toContain("mariadb-other.ws");
        expect(readConfig().default).toBe("main");
    });

    it("migrates nothing on a dry run", async () => {
        writeLegacy({services: [{name: "main"}]});

        expect(await ws(["db:migrate", "--dry-run"])).toContain("Dry run");
        expect(vol.existsSync(configPath())).toBe(false);
    });

    it("reads the default instance and filters the list by provider", async () => {
        writeLegacy({default: "main", services: [{name: "main"}]});

        await ws(["db:migrate"]);

        expect(await ws(["db:use"])).toBe("main (MariaDB)");
        expect(await ws(["db:ls", "-p", "mariadb"])).toContain("main (default)");
        expect(await ws(["db:ls", "--provider", "mariadb"])).toContain("main (default)");
    });

    it("sets the default instance", async () => {
        writeLegacy({default: "main", services: [{name: "main"}, {name: "other"}]});

        await ws(["db:migrate"]);
        await ws(["db:use", "other"]);

        expect(await ws(["db:use"])).toBe("other (MariaDB)");
    });

    describe("backups of the old plugin", () => {
        const oldBackup = () => Path.join(dir, "plugins", "mariadb", "dump", "main", "shop", "a.sql");
        const newBackup = () => Path.join(dir, "plugins", "db", "backups", "main", "shop", "a.sql");

        beforeEach(() => {
            writeLegacy({services: [{name: "main"}]});
            vol.mkdirSync(Path.dirname(oldBackup()), {recursive: true});
            vol.writeFileSync(oldBackup(), "dump");
        });

        it("are moved into the directory of this plugin with --move-backups", async () => {
            expect(await ws(["db:migrate", "--move-backups"])).toContain("moved 1 files");

            expect(vol.readFileSync(newBackup(), "utf8")).toBe("dump");
            expect(vol.existsSync(oldBackup())).toBe(false);
        });

        it("stay where they are when there is no terminal to ask in and the flag is not passed", async () => {
            expect(await ws(["db:migrate"])).toContain("pass --move-backups");

            expect(vol.existsSync(oldBackup())).toBe(true);
            expect(vol.existsSync(newBackup())).toBe(false);
        });

        it("are not touched by a dry run", async () => {
            await ws(["db:migrate", "--dry-run", "--move-backups"]);

            expect(vol.existsSync(oldBackup())).toBe(true);
        });
    });

    describe("admin tool", () => {
        const readAdmin = () => readConfig().admin;

        it("is configured without a provider", async () => {
            await ws(["db:admin", "phpmyadmin", "--hostname", "pma.workspace", "--enable"]);

            expect(readAdmin()).toEqual({
                phpmyadmin: {enabled: true, hostname: "pma.workspace"}
            });
        });

        it("removes its container when it is disabled", async () => {
            await ws(["db:admin", "phpmyadmin", "--disable"]);

            expect(dockerService.removeContainer).toHaveBeenCalledWith("phpmyadmin.workspace");
            expect(readAdmin().phpmyadmin.enabled).toBe(false);
        });

        it("configures pgAdmin with its own login", async () => {
            await ws(["db:admin", "pgadmin", "--enable", "--login", "a@b.c", "--password", "secret"]);

            expect(readAdmin()).toEqual({
                pgadmin: {
                    enabled: true,
                    hostname: "dbadmin-pgsql.workspace",
                    email: "a@b.c",
                    password: "secret",
                    skipPassword: false
                }
            });
        });

        it("keeps the settings of the tools apart", async () => {
            await ws(["db:admin", "phpmyadmin", "--enable"]);
            await ws(["db:admin", "pgadmin", "--disable"]);

            expect(readAdmin().phpmyadmin.enabled).toBe(true);
            expect(readAdmin().pgadmin.enabled).toBe(false);
        });

        it("asks for the tool when there are several and there is no terminal to ask in", async () => {
            await expect(ws(["db:admin", "--enable"])).rejects.toThrow("Pass the admin tool (phpmyadmin, pgadmin, redis-commander, kibana, mongo-express)");
        });

        it("configures Kibana and mongo-express with a hostname for every instance by default", async () => {
            await ws(["db:admin", "kibana", "--enable"]);
            await ws(["db:admin", "mongo-express", "--enable"]);

            expect(readAdmin()).toEqual({
                kibana: {enabled: true, hostname: "kibana-{name}.workspace"},
                "mongo-express": {enabled: true, hostname: "mongo-express-{name}.workspace"}
            });
        });

        it("configures Redis Commander with the hostname of the old plugin by default", async () => {
            await ws(["db:admin", "redis-commander", "--enable"]);

            expect(readAdmin()).toEqual({
                "redis-commander": {enabled: true, hostname: "redis-commander.workspace"}
            });
        });
    });

    describe("providers", () => {
        it("lists the providers", async () => {
            expect(await ws(["db:ls", "--provider", "mysql"])).toContain("Provider");
        });

        it("rejects an unknown provider", async () => {
            await expect(ws(["db:ls", "--provider", "oracle"])).rejects.toThrow("Database provider \"oracle\" not found");
        });

        it("migrates the old pgsql plugin next to the old mariadb one", async () => {
            writeLegacy({default: "main", services: [{name: "main", username: "app", password: "pw", rootPassword: "root"}]});
            writeLegacy({
                default: "pg",
                admin: {enabled: true, email: "a@b.c", password: "secret"},
                services: [{name: "pg", user: "app", password: "pw", storage: "volume", port: 5433}]
            }, "pgsql");

            const report = await ws(["db:migrate"]);

            expect(report).toContain("MariaDB (plugins/mariadb/config.json)");
            expect(report).toContain("PostgreSQL (plugins/pgsql/config.json)");
            expect(report).toContain("Migrated 2 instances");
            expect(report).not.toContain("MySQL");

            const config = readConfig();

            expect(config.instances.find((i: any) => i.provider === "pgsql")).toEqual({
                name: "pg",
                provider: "pgsql",
                username: "app",
                password: "pw",
                storage: "volume",
                // The old plugin ran it with its default image, so that is what it keeps.
                image: "postgres:18-alpine",
                port: 5433
            });
            expect(config.admin.pgadmin).toEqual({enabled: true, email: "a@b.c", password: "secret"});
            expect(await ws(["db:use"])).toBe("main (MariaDB)");
            expect(report).toContain("default: pg was the default of the old plugin, the default instance stays main");

            const table = await ws(["db:ls"]);

            expect(table).toContain("mariadb-main.ws");
            expect(table).toContain("pgsql-pg.ws");
            expect(table).toContain("PostgreSQL");
        });

        describe("redis", () => {
            const dataDir = (name: string) => Path.join(dir, "plugins", "redis", name);

            it("migrates the old redis plugin together with the settings of Redis Commander", async () => {
                writeLegacy({
                    default: "cache",
                    admin: {enabled: true, domain: "commander.workspace"},
                    services: [
                        {name: "cache", image: "redis:8.6.2", storage: "filesystem", password: "pw"},
                        {name: "remote", host: "cache.example.com"}
                    ]
                }, "redis");

                const report = await ws(["db:migrate"]);

                expect(report).toContain("Redis (plugins/redis/config.json)");
                expect(report).toContain("admin: redis-commander enabled, commander.workspace");
                expect(report).toContain("Migrated 2 instances");

                const config = readConfig();

                expect(config.instances.map((i: any) => i.name)).toEqual(["cache", "remote"]);
                expect(config.default).toBe("cache");
                expect(config.admin).toEqual({"redis-commander": {enabled: true, hostname: "commander.workspace"}});
                expect(await ws(["db:use"])).toBe("cache (Redis)");

                const table = await ws(["db:ls", "-p", "redis"]);

                expect(table).toContain("Redis");
                expect(table).toContain("redis-cache.ws");
                expect(table).toContain("cache.example.com");
            });

            it("creates an instance, and starts it with the data of the old plugin", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                Object.assign(dockerService, {
                    pullImage: jest.fn(),
                    createContainer: jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container)
                });

                expect(await ws([
                    "db:create", "cache", "-p", "redis", "-s", "filesystem", "--container-port", "6380", "--password", "pw"
                ])).toBe("Created Redis instance \"cache\"");

                await ws(["db:start", "cache", "-p", "redis"]);

                expect((dockerService as any).createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "redis-cache.ws",
                    volumes: [`${dataDir("cache")}:/data`],
                    cmd: ["redis-server", "--requirepass", "pw"],
                    ports: ["6380:6379"]
                }));
                expect(container.start).toHaveBeenCalledTimes(1);
            });

            it("shows an external instance in Redis Commander as soon as it is created", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container);

                Object.assign(dockerService, {pullImage: jest.fn(), createContainer});

                await ws(["db:admin", "redis-commander", "--enable", "--hostname", "commander.workspace"]);

                expect(createContainer).not.toHaveBeenCalled();

                await ws(["db:create", "remote", "-p", "redis", "--host", "cache.example.com", "--port", "6380", "--password", "pw"]);

                expect(createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "commander.workspace",
                    env: expect.objectContaining({REDIS_HOSTS: "remote:cache.example.com:6380:0:pw"})
                }));
                expect(container.start).toHaveBeenCalledTimes(1);
            });

            it("changes the password with db:upgrade", async () => {
                writeLegacy({services: [{name: "cache", password: "old"}]}, "redis");
                await ws(["db:migrate"]);

                await ws(["db:upgrade", "cache", "-p", "redis", "--password", "new"]);

                expect(readConfig().instances[0].password).toBe("new");
            });

            it("refuses to change the password of a MariaDB instance", async () => {
                writeLegacy({services: [{name: "main"}]});
                await ws(["db:migrate"]);

                await expect(ws(["db:upgrade", "main", "--password", "new"])).rejects.toThrow("Changing the password of a MariaDB instance is not supported");
            });

            it("has no backups", async () => {
                writeLegacy({services: [{name: "cache"}]}, "redis");
                await ws(["db:migrate"]);

                await expect(ws(["db:dump", "cache"])).rejects.toThrow("Provider \"redis\" doesn't support dump");
            });
        });

        describe("memcached", () => {
            it("migrates the old memcached plugin and keeps its container name", async () => {
                writeLegacy({
                    adminHost: "dbadmin-memcached.workspace",
                    default: "cache",
                    services: [
                        {name: "cache", image: "memcached"},
                        {name: "other", image: "memcached:1.6"}
                    ]
                }, "memcached");

                const report = await ws(["db:migrate"]);

                expect(report).toContain("Memcached (plugins/memcached/config.json)");
                expect(report).toContain("Migrated 2 instances");

                const config = readConfig();

                expect(config.default).toBe("cache");
                expect(config.instances[0]).toEqual({name: "cache", provider: "memcached", image: "memcached"});
                expect(config.admin).toBeUndefined();

                const table = await ws(["db:ls", "-p", "memcached"]);

                expect(table).toContain("memcached-cache.ws");
                expect(table).toContain("memcached-other.ws");
            });

            it("migrates it alone with --provider", async () => {
                writeLegacy({services: [{name: "cache"}]}, "memcached");
                writeLegacy({services: [{name: "main"}]});

                const report = await ws(["db:migrate", "-p", "memcached"]);

                expect(report).not.toContain("MariaDB");
                expect(readConfig().instances.map((i: any) => i.name)).toEqual(["cache"]);
            });

            it("creates an instance, and starts it without a volume", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container);

                Object.assign(dockerService, {createContainer});

                expect(await ws(["db:create", "cache", "-p", "memcached", "--container-port", "11212"]))
                    .toBe("Created Memcached instance \"cache\"");

                await ws(["db:start", "cache", "-p", "memcached"]);

                expect(createContainer).toHaveBeenCalledWith({
                    name: "memcached-cache.ws",
                    image: "memcached:1.6-alpine",
                    labels: {"wocker.db.name": "cache", "wocker.db.provider": "memcached"},
                    restart: "always",
                    ports: ["11212:11211"]
                });
                expect(container.start).toHaveBeenCalledTimes(1);
                expect(readConfig().instances[0].storage).toBeUndefined();
            });

            it("refuses what it does not have, instead of ignoring it", async () => {
                await expect(ws(["db:create", "cache", "-p", "memcached", "--password", "pw", "--container-port", "11211"]))
                    .rejects.toThrow("Memcached has no users and no passwords");
                await expect(ws(["db:create", "cache", "-p", "memcached", "-s", "volume", "--container-port", "11211"]))
                    .rejects.toThrow("no storage to choose");
                await expect(ws(["db:create", "cache", "-p", "memcached", "--host", "cache.example.com"]))
                    .rejects.toThrow("no external instances");
                expect(vol.existsSync(configPath())).toBe(false);
            });

            it("has no client, no dump and no backups", async () => {
                await ws(["db:create", "cache", "-p", "memcached", "--container-port", "11211"]);

                await expect(ws(["db", "cache"])).rejects.toThrow("Provider \"memcached\" doesn't support a client");
                await expect(ws(["db:dump", "cache"])).rejects.toThrow("Provider \"memcached\" doesn't support dump");
            });
        });

        describe("mongodb", () => {
            it("migrates the old mongodb plugin, whose list is called databases, and keeps its container and volumes", async () => {
                writeLegacy({
                    default: "main",
                    admin: {enabled: true, hostname: "dbadmin-mongodb.workspace"},
                    databases: [
                        {name: "main", image: "mongo:6", username: "root", password: "pw", volume: "wocker-mongodb-main", configVolume: "wocker-mongodb-config-main"},
                        {name: "old", username: "u", password: "p", storage: "my-data"}
                    ]
                }, "mongodb");

                const report = await ws(["db:migrate"]);

                expect(report).toContain("MongoDB (plugins/mongodb/config.json)");
                expect(report).toContain("Migrated 2 instances");

                const config = readConfig();

                expect(config.default).toBe("main");
                expect(config.instances[1]).toEqual({
                    name: "old",
                    provider: "mongodb",
                    username: "u",
                    password: "p",
                    storage: "volume",
                    volume: "my-data",
                    image: "mongo:latest"
                });
                expect(config.admin).toBeUndefined();

                const table = await ws(["db:ls", "-p", "mongodb"]);

                expect(table).toContain("MongoDB");
                expect(table).toContain("mongodb-main.ws");
                expect(table).toContain("mongodb-old.ws");
            });

            it("moves the backups of the old plugin, which are in the same layout", async () => {
                writeLegacy({databases: [{name: "main", username: "u", password: "p"}]}, "mongodb");

                const oldBackup = Path.join(dir, "plugins", "mongodb", "dump", "main", "shop", "2025-01-01 10-00.sql");

                vol.mkdirSync(Path.dirname(oldBackup), {recursive: true});
                vol.writeFileSync(oldBackup, "archive");

                expect(await ws(["db:migrate", "-p", "mongodb", "--move-backups"])).toContain("moved 1 files");
                expect(vol.readFileSync(Path.join(dir, "plugins", "db", "backups", "main", "shop", "2025-01-01 10-00.sql"), "utf8")).toBe("archive");
                expect(vol.existsSync(oldBackup)).toBe(false);
            });

            it("creates an instance, and starts it with its two volumes", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container),
                      createVolume = jest.fn<(name: string) => Promise<void>>();

                Object.assign(dockerService, {
                    createContainer,
                    createVolume,
                    hasVolume: jest.fn<(name: string) => Promise<boolean>>().mockResolvedValue(false)
                });

                expect(await ws([
                    "db:create", "docs", "-p", "mongodb", "-u", "root", "--password", "pw", "--container-port", "27018"
                ])).toBe("Created MongoDB instance \"docs\"");

                await ws(["db:start", "docs", "-p", "mongodb"]);

                expect(createVolume).toHaveBeenCalledWith("wocker-mongodb-docs");
                expect(createVolume).toHaveBeenCalledWith("wocker-mongodb-config-docs");
                expect(createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "mongodb-docs.ws",
                    env: {MONGO_INITDB_ROOT_USERNAME: "root", MONGO_INITDB_ROOT_PASSWORD: "pw"},
                    volumes: ["wocker-mongodb-config-docs:/data/configdb", "wocker-mongodb-docs:/data/db"],
                    ports: ["27018:27017"]
                }));
                expect(container.start).toHaveBeenCalledTimes(1);
            });

            it("refuses what it does not have, instead of ignoring it", async () => {
                await expect(ws(["db:create", "docs", "-p", "mongodb", "-u", "root", "--password", "pw", "-s", "filesystem"]))
                    .rejects.toThrow("stores its data in volumes only");
                await expect(ws(["db:create", "docs", "-p", "mongodb", "--root-password", "x", "-u", "root", "--password", "pw"]))
                    .rejects.toThrow("no separate root password");
                expect(vol.existsSync(configPath())).toBe(false);
            });

            it("has no dump to print, and its password can't be changed", async () => {
                await ws(["db:create", "docs", "-p", "mongodb", "-u", "root", "--password", "pw", "--container-port", "27017"]);

                await expect(ws(["db:dump", "docs"])).rejects.toThrow("Provider \"mongodb\" doesn't support dump");
                await expect(ws(["db:upgrade", "docs", "--password", "new"])).rejects.toThrow("Changing the password of a MongoDB instance is not supported");
            });
        });

        describe("elastic", () => {
            it("does not migrate the old elastic plugin, which never left beta", async () => {
                writeLegacy({services: [{name: "search", image: "elasticsearch:8"}]}, "elastic");

                const report = await ws(["db:migrate"]);

                expect(report).not.toContain("Elasticsearch");
                expect(report).toContain("Migrated 0 instances");
                expect(await ws(["db:ls", "-p", "elastic"])).not.toContain("search");
            });

            it("creates an instance, and starts it in a volume", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container);

                Object.assign(dockerService, {
                    createContainer,
                    hasVolume: jest.fn<(name: string) => Promise<boolean>>().mockResolvedValue(false),
                    createVolume: jest.fn<(name: string) => Promise<void>>()
                });

                expect(await ws([
                    "db:create", "search", "-p", "elastic", "--container-port", "9201", "--password", "pw"
                ])).toBe("Created Elasticsearch instance \"search\"");

                await ws(["db:start", "search", "-p", "elastic"]);

                expect((dockerService as any).createVolume).toHaveBeenCalledWith("wocker-elastic-search");
                expect(createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "elastic-search.ws",
                    volumes: ["wocker-elastic-search:/usr/share/elasticsearch/data"],
                    ports: ["9201:9200"],
                    env: expect.objectContaining({ELASTIC_PASSWORD: "pw", "xpack.security.enabled": "true"})
                }));
                expect(container.start).toHaveBeenCalledTimes(1);
            });

            it("shows an external instance in Kibana as soon as it is created, and gives every instance its own Kibana", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container);

                Object.assign(dockerService, {pullImage: jest.fn(), createContainer});

                await ws(["db:admin", "kibana", "--enable", "--hostname", "k-{name}.workspace"]);

                expect(createContainer).not.toHaveBeenCalled();

                await ws(["db:create", "remote", "-p", "elastic", "--host", "es.example.com", "--port", "9201"]);

                expect(createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "k-remote.workspace",
                    image: "docker.elastic.co/kibana/kibana:8.15.3",
                    env: expect.objectContaining({ELASTICSEARCH_HOSTS: "http://es.example.com:9201"})
                }));

                await ws(["db:create", "other", "-p", "elastic", "--host", "other.example.com"]);

                expect(createContainer.mock.calls.map(([params]) => params.name).slice(-2)).toEqual([
                    "k-remote.workspace",
                    "k-other.workspace"
                ]);
            });

            it("shows an external instance in mongo-express as soon as it is created", async () => {
                const container = {
                    inspect: async () => ({State: {Running: false}}),
                    start: jest.fn<() => Promise<void>>()
                };

                const createContainer = jest.fn<(params: any) => Promise<any>>().mockResolvedValue(container);

                Object.assign(dockerService, {pullImage: jest.fn(), createContainer});

                await ws(["db:admin", "mongo-express", "--enable"]);
                await ws(["db:create", "remote", "-p", "mongodb", "--host", "mongo.example.com", "-u", "root", "--password", "pw"]);

                expect(createContainer).toHaveBeenCalledWith(expect.objectContaining({
                    name: "mongo-express-remote.workspace",
                    image: "mongo-express:latest",
                    env: expect.objectContaining({ME_CONFIG_MONGODB_URL: "mongodb://root:pw@mongo.example.com:27017"})
                }));
            });

            it("has no client, no dump and no backups", async () => {
                await ws(["db:create", "search", "-p", "elastic", "--container-port", "9201"]);

                await expect(ws(["db", "search"])).rejects.toThrow("Provider \"elastic\" doesn't support a client");
                await expect(ws(["db:dump", "search"])).rejects.toThrow("Provider \"elastic\" doesn't support dump");
            });
        });

        it("migrates one provider only with --provider, and the rest later", async () => {
            writeLegacy({services: [{name: "main"}]});
            writeLegacy({services: [{name: "pg", user: "u", password: "p"}]}, "pgsql");

            const report = await ws(["db:migrate", "-p", "pgsql"]);

            expect(report).toContain("PostgreSQL (plugins/pgsql/config.json)");
            expect(report).not.toContain("MariaDB");
            expect(readConfig().instances.map((i: any) => i.name)).toEqual(["pg"]);

            expect(await ws(["db:migrate", "--provider", "mariadb"])).toContain("Migrated 1 instances");
            expect(readConfig().instances.map((i: any) => i.name)).toEqual(["pg", "main"]);
        });

        it("refuses to migrate a provider that has no old plugin", async () => {
            await expect(ws(["db:migrate", "--provider", "mysql"])).rejects.toThrow("has no old plugin to migrate");
            await expect(ws(["db:migrate", "--provider", "oracle"])).rejects.toThrow("Database provider \"oracle\" not found");
        });

        it("refuses a provider that is not the one of the named instance", async () => {
            await ws(["db:create", "main", "-p", "redis", "-s", "filesystem", "--container-port", "6379"]);

            await expect(ws(["db:use", "main", "-p", "memcached"])).rejects.toThrow("Instance \"main\" is a Redis instance, not Memcached");
        });

        it("does not migrate an instance whose name another provider has, when there is no terminal to ask in", async () => {
            writeLegacy({services: [{name: "default"}]});
            writeLegacy({services: [{name: "default", user: "u", password: "p"}]}, "pgsql");

            const report = await ws(["db:migrate"]);

            expect(report).toContain("! default: skipped, the name is used by an instance of MariaDB, and there is no terminal");
            expect(report).toContain("Migrated 1 instances");
            expect(readConfig().instances.map((i: any) => i.provider)).toEqual(["mariadb"]);
        });
    });
});
