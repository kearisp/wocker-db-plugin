import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {MigrationService} from "./MigrationService";
import {BackupService} from "./BackupService";
import {DbConfigService} from "./DbConfigService";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {MariadbInstance} from "../makes/MariadbInstance";
import {ElasticProvider} from "../providers/ElasticProvider";
import {MariadbProvider} from "../providers/MariadbProvider";
import {MemcachedProvider} from "../providers/MemcachedProvider";
import {MongodbProvider} from "../providers/MongodbProvider";
import {MysqlProvider} from "../providers/MysqlProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
import {RedisProvider} from "../providers/RedisProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbProvider} from "../types/DbProvider";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
    promptSelect: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("MigrationService", () => {
    let appDir: string;

    const legacyPath = () => Path.join(appDir, "plugins", "mariadb", "config.json");
    const newPath = () => Path.join(appDir, "plugins", "db", "config.json");
    const oldBackup = (...parts: string[]) => Path.join(appDir, "plugins", "mariadb", "dump", ...parts);
    const newBackup = (...parts: string[]) => Path.join(appDir, "plugins", "db", "backups", ...parts);

    const writeLegacy = (config: unknown) => {
        vol.mkdirSync(Path.dirname(legacyPath()), {recursive: true});
        vol.writeFileSync(legacyPath(), JSON.stringify(config, null, 4));
    };

    const writeFile = (path: string, content = "x") => {
        vol.mkdirSync(Path.dirname(path), {recursive: true});
        vol.writeFileSync(path, content);
    };

    const readNew = () => JSON.parse(vol.readFileSync(newPath(), "utf8").toString());

    const make = () => {
        const appFs = new FileSystem(appDir, vol as unknown as FileSystemDriver),
              pluginConfigService = {fs: appFs.cd("plugins/db")} as any,
              configService = new DbConfigService(pluginConfigService),
              backupService = new BackupService(appFs as any, pluginConfigService),
              registry = new DbProviderRegistry(
                  new MariadbProvider(appFs as any, {} as any, backupService),
                  new MysqlProvider(appFs as any, {} as any, backupService),
                  new PgsqlProvider(appFs as any, {} as any, backupService),
                  new RedisProvider(appFs as any, {} as any),
                  new ElasticProvider({} as any),
                  new MemcachedProvider({} as any),
                  new MongodbProvider({} as any, backupService)
              ),
              repository = new DbInstanceRepository(configService, registry);

        return {
            repository,
            configService,
            service: new MigrationService(appFs as any, configService, repository, registry, backupService, stdinService as any)
        };
    };

    const stdinService = {isTTY: false};

    const withTerminal = async <T>(isTTY: boolean, fn: () => Promise<T>): Promise<T> => {
        stdinService.isTTY = isTTY;

        try {
            return await fn();
        }
        finally {
            stdinService.isTTY = false;
        }
    };

    const legacyConfig = () => ({
        default: "main",
        admin: {enabled: true, hostname: "pma.workspace"},
        services: [
            {
                name: "main",
                username: "app",
                password: "pw",
                rootPassword: "root",
                storage: "filesystem",
                image: "mariadb:11",
                containerPort: 3307
            },
            {
                name: "old",
                user: "legacy",
                password: "pw",
                imageName: "mariadb",
                imageVersion: "10.5",
                storage: "volume",
                volume: "my-vol"
            },
            {
                name: "remote",
                host: "db.example.com",
                username: "u",
                password: "p"
            }
        ]
    });

    beforeEach(() => {
        vol.reset();
        appDir = "/wocker";

        jest.resetAllMocks();
    });

    afterEach(() => {
        vol.reset();
    });

    describe("config", () => {
        it("copies the config of the old plugin into the config of this one", async () => {
            writeLegacy(legacyConfig());

            const report = await make().service.migrate();

            expect(readNew()).toEqual({
                default: "main",
                admin: {
                    phpmyadmin: {enabled: true, hostname: "pma.workspace"}
                },
                instances: [
                    {
                        name: "main",
                        provider: "mariadb",
                        username: "app",
                        password: "pw",
                        rootPassword: "root",
                        storage: "filesystem",
                        image: "mariadb:11",
                        containerPort: 3307
                    },
                    {
                        name: "old",
                        provider: "mariadb",
                        username: "legacy",
                        password: "pw",
                        rootPassword: "pw",
                        storage: "volume",
                        volume: "my-vol",
                        image: "mariadb:10.5"
                    },
                    {
                        name: "remote",
                        provider: "mariadb",
                        host: "db.example.com",
                        username: "u",
                        password: "p",
                        rootPassword: "p",
                        image: "mariadb:latest"
                    }
                ]
            });
            expect(report).toContain("+ main");
            expect(report).toContain("+ old");
            expect(report).toContain("+ remote");
            expect(report).toContain("default: main");
            expect(report).toContain("admin: phpmyadmin enabled, pma.workspace");
            expect(report).toContain("Migrated 3 instances");
        });

        it("keeps the container, volume and data names of the migrated instances", async () => {
            writeLegacy(legacyConfig());

            const {service, repository} = make();

            await service.migrate();

            const main = repository.get("main")!,
                  old = repository.get("old")!;

            expect(main.containerName).toBe("mariadb-main.ws");
            expect(main.defaultVolume).toBe("wocker-mariadb-main");
            expect(old.containerName).toBe("mariadb-old.ws");
            expect(old.volume).toBe("my-vol");
        });

        it("does not carry over the volume of a filesystem instance, where it would name the directory of the data", async () => {
            writeLegacy({
                services: [
                    {name: "main", storage: "filesystem", volume: "left-over"},
                    {name: "vol", storage: "volume", volume: "my-vol"}
                ]
            });

            const {service, repository} = make();

            await service.migrate();

            expect(repository.get("main")!.dataDir).toBe("main");
            expect(readNew().instances[0].volume).toBeUndefined();
            expect(readNew().instances[1].volume).toBe("my-vol");
        });

        it("keeps the hostname of the old admin container, so no second one is started", async () => {
            writeLegacy({admin: {enabled: true}, services: [{name: "main"}]});

            await make().service.migrate();

            expect(readNew().admin.phpmyadmin).toEqual({enabled: true, hostname: "dbadmin-mariadb.workspace"});
        });

        it("does not invent admin settings the old config did not have", async () => {
            writeLegacy({services: [{name: "main"}]});

            await make().service.migrate();

            expect(readNew().admin).toBeUndefined();
        });

        it("does not change the config of the old plugin or the data", async () => {
            writeLegacy(legacyConfig());

            const dataDir = Path.join(appDir, "db", "mariadb", "main");

            writeFile(Path.join(dataDir, "ibdata1"), "data");

            const before = vol.readFileSync(legacyPath(), "utf8");

            await make().service.migrate();

            expect(vol.readFileSync(legacyPath(), "utf8")).toBe(before);
            expect(vol.readFileSync(Path.join(dataDir, "ibdata1"), "utf8")).toBe("data");
        });

        it("is safe to run twice", async () => {
            writeLegacy(legacyConfig());

            await make().service.migrate();

            const first = vol.readFileSync(newPath(), "utf8"),
                  report = await make().service.migrate();

            expect(vol.readFileSync(newPath(), "utf8")).toBe(first);
            expect(report).toContain("= main: already migrated");
            expect(report).toContain("Migrated 0 instances");
        });

        it("does not overwrite an instance that already exists", async () => {
            writeLegacy(legacyConfig());

            const {service, repository} = make();

            await service.migrate();
            repository.save(Object.assign(repository.get("main")!, {containerPort: 4000}));

            await make().service.migrate();

            expect(readNew().instances.find((i: any) => i.name === "main").containerPort).toBe(4000);
        });

        it("writes nothing on a dry run", async () => {
            writeLegacy(legacyConfig());

            const report = await make().service.migrate({dryRun: true});

            expect(vol.existsSync(newPath())).toBe(false);
            expect(report).toContain("+ main");
            expect(report).toContain("Dry run: 3 instances would be migrated, nothing was written");
        });

        it("keeps the default, the admin settings and the instances that already exist in the new config", async () => {
            writeLegacy(legacyConfig());

            const {repository, configService} = make();

            repository.save(new MariadbInstance({
                name: "remote",
                provider: DbProvider.MARIADB,
                host: "mine.example.com"
            }));
            configService.config.setAdmin("phpmyadmin" as any, {enabled: false, hostname: "mine.workspace"});
            configService.config.save();

            const report = await make().service.migrate(),
                  config = readNew();

            expect(config.default).toBe("remote");
            expect(report).toContain("default: main was the default of the old plugin, the default instance stays remote");
            expect(config.admin.phpmyadmin).toEqual({enabled: false, hostname: "mine.workspace"});
            expect(config.instances.map((i: any) => i.name)).toEqual(["remote", "main", "old"]);
            expect(config.instances[0].host).toBe("mine.example.com");
            expect(report).toContain("= remote: already migrated");
        });

        it("makes the default of the first old plugin the one default, on a dry run too", async () => {
            writeLegacy(legacyConfig());
            writeFile(
                Path.join(appDir, "plugins", "pgsql", "config.json"),
                JSON.stringify({default: "pg", services: [{name: "pg", user: "app", password: "pw"}]})
            );

            const dry = await make().service.migrate({dryRun: true});

            expect(dry).toContain("  default: main\n");
            expect(dry).toContain("default: pg was the default of the old plugin, the default instance stays main");

            const report = await make().service.migrate();

            expect(report).toContain("default: pg was the default of the old plugin, the default instance stays main");
            expect(readNew().default).toBe("main");
        });

        it("reports that there is nothing to migrate", async () => {
            const report = await make().service.migrate();

            expect(report).toContain("no config of the \"mariadb\" plugin found");
            expect(vol.existsSync(newPath())).toBe(false);
        });

        it("does not touch the config for an old plugin without services", async () => {
            writeLegacy({});

            const report = await make().service.migrate();

            expect(vol.existsSync(newPath())).toBe(false);
            expect(report).toContain("Migrated 0 instances");
        });

        it("skips a name that can't be used and drops the default that pointed to it", async () => {
            writeLegacy({
                default: "bad/name",
                services: [{name: "bad/name"}, {name: "good"}]
            });

            const report = await make().service.migrate();

            expect(report).toContain("! bad/name: skipped");
            expect(readNew().instances.map((i: any) => i.name)).toEqual(["good"]);
            expect(readNew()).not.toHaveProperty("default");
        });

        it("migrates a name that the old plugin accepted and that is safe", async () => {
            writeLegacy({services: [{name: "_test"}]});

            await make().service.migrate();

            expect(readNew().instances.map((i: any) => i.name)).toEqual(["_test"]);
        });

        it("fails with a report when the old config is not valid JSON", async () => {
            vol.mkdirSync(Path.dirname(legacyPath()), {recursive: true});
            vol.writeFileSync(legacyPath(), "{ not json");

            await expect(make().service.migrate()).rejects.toThrow("can't read plugins/mariadb/config.json");
            expect(vol.existsSync(newPath())).toBe(false);
        });
    });

    // Both old plugins have a service called "default", the way they were set up by default.
    describe("a name that two providers have", () => {
        const pgsqlBackup = (...parts: string[]) => Path.join(appDir, "plugins", "pgsql", "dump", ...parts);

        const writeClash = () => {
            writeLegacy({default: "default", services: [{name: "default", username: "app", password: "pw", rootPassword: "root"}]});
            writeFile(
                Path.join(appDir, "plugins", "pgsql", "config.json"),
                JSON.stringify({default: "default", services: [{name: "default", user: "app", password: "pw", storage: "volume"}]})
            );
            writeFile(oldBackup("default", "shop", "maria.sql"), "maria");
            writeFile(pgsqlBackup("default", "shop", "pg.sql"), "pg");
        };

        const answer = (action: "rename" | "skip", name?: string) => {
            prompts.promptSelect.mockResolvedValue(action);
            prompts.promptInput.mockResolvedValue(name);
        };

        // provider:name:container of every instance in the config
        const instances = (repository: DbInstanceRepository) => repository.list().map((instance) => {
            return `${instance.provider}:${instance.name}:${instance.containerName}`;
        });

        beforeEach(() => {
            writeClash();
        });

        describe("when the user renames the instance", () => {
            it("saves it under the new name, with the container and the volume it had written down", async () => {
                const {service, repository} = make();

                answer("rename", "pg-default");

                const report = await withTerminal(true, () => service.migrate());

                expect(report).toContain("+ default as pg-default");
                expect(instances(repository)).toEqual(["mariadb:default:mariadb-default.ws", "pgsql:pg-default:pgsql-default.ws"]);

                const renamed = repository.get("pg-default")!;

                expect(renamed.containerName).toBe("pgsql-default.ws");
                expect(renamed.volume).toBe("wocker-pgsql-default");
                expect(readNew().instances[1]).toEqual({
                    name: "pg-default",
                    containerName: "pgsql-default.ws",
                    provider: "pgsql",
                    username: "app",
                    password: "pw",
                    storage: "volume",
                    volume: "wocker-pgsql-default",
                    image: "postgres:18-alpine"
                });
            });

            it("writes the directory of the data down as the volume for the filesystem storage", async () => {
                writeFile(
                    Path.join(appDir, "plugins", "pgsql", "config.json"),
                    JSON.stringify({services: [{name: "default", user: "app", password: "pw", storage: "filesystem"}]})
                );
                answer("rename", "pg-default");

                await withTerminal(true, () => make().service.migrate());

                expect(readNew().instances[1]).toEqual({
                    name: "pg-default",
                    containerName: "pgsql-default.ws",
                    provider: "pgsql",
                    username: "app",
                    password: "pw",
                    storage: "filesystem",
                    volume: "default",
                    image: "postgres:18-alpine"
                });
            });

            it("does not write down the volume that a filesystem instance has left over in its old config", async () => {
                writeFile(
                    Path.join(appDir, "plugins", "pgsql", "config.json"),
                    JSON.stringify({services: [{name: "default", user: "app", password: "pw", storage: "filesystem", volume: "left-over"}]})
                );
                answer("rename", "pg-default");

                await withTerminal(true, () => make().service.migrate());

                expect(readNew().instances[1].volume).toBe("default");
            });

            it("writes the volume of the configuration of MongoDB down as well, so that is not lost either", async () => {
                writeFile(
                    Path.join(appDir, "plugins", "mongodb", "config.json"),
                    JSON.stringify({databases: [{name: "default", username: "root", password: "pw"}]})
                );
                answer("rename", "mongo-default");

                const {service} = make();

                // MariaDB has the name by then
                await service.migrate({provider: "mariadb"});
                await withTerminal(true, () => service.migrate({provider: "mongodb"}));

                expect(readNew().instances[1]).toEqual({
                    name: "mongo-default",
                    containerName: "mongodb-default.ws",
                    provider: "mongodb",
                    username: "root",
                    password: "pw",
                    storage: "volume",
                    volume: "wocker-mongodb-default",
                    configVolume: "wocker-mongodb-config-default",
                    image: "mongo:latest"
                });
            });

            it("leaves the other instance alone, with nothing written down", async () => {
                const {service, repository} = make();

                answer("rename", "pg-default");

                await withTerminal(true, () => service.migrate());

                const kept = repository.get("default")!;

                expect(kept.containerName).toBe("mariadb-default.ws");
                expect(readNew().instances[0].containerName).toBeUndefined();
                expect(readNew().instances[0].volume).toBeUndefined();
            });

            it("keeps the default of the first provider and names the other one by its new name", async () => {
                const {service, repository} = make();

                answer("rename", "pg-default");

                const report = await withTerminal(true, () => service.migrate());

                expect(report).toContain("  default: default\n");
                expect(report).toContain("default: pg-default was the default of the old plugin, the default instance stays default");
                expect(repository.getDefault()?.name).toBe("default");
            });

            it("makes the default of a later provider the default one when there was none", async () => {
                const {service, repository} = make();

                writeLegacy({services: [{name: "default"}]});
                answer("rename", "pg-default");

                const report = await withTerminal(true, () => service.migrate());

                expect(report).toContain("  default: pg-default\n");
                expect(repository.getDefault()?.name).toBe("pg-default");
            });

            it("moves the backups to the directory of the new name, so they stay apart", async () => {
                await withTerminal(true, async () => {
                    answer("rename", "pg-default");

                    await make().service.migrate({moveBackups: true});
                });

                expect(vol.readFileSync(newBackup("default", "shop", "maria.sql"), "utf8")).toBe("maria");
                expect(vol.readFileSync(newBackup("pg-default", "shop", "pg.sql"), "utf8")).toBe("pg");
                expect(vol.existsSync(newBackup("default", "shop", "pg.sql"))).toBe(false);
                expect(vol.existsSync(pgsqlBackup("default"))).toBe(false);
            });

            it("suggests a name that is free, and offers to skip", async () => {
                answer("rename", "pg-default");

                await withTerminal(true, () => make().service.migrate());

                expect(prompts.promptSelect).toHaveBeenCalledWith(expect.objectContaining({
                    message: "PostgreSQL instance \"default\": the name is used by an instance of MariaDB. What to do?",
                    options: [
                        {label: "Choose another name", value: "rename"},
                        {label: "Skip it", value: "skip"}
                    ]
                }));
                expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "New name", default: "pgsql-default"}));
            });

            it("does not suggest a name that is taken", async () => {
                // MariaDB is migrated first, so it has "pgsql-default" by the time PostgreSQL asks.
                writeLegacy({services: [{name: "default"}, {name: "pgsql-default"}]});
                answer("rename", "other");

                await withTerminal(true, () => make().service.migrate());

                expect(prompts.promptInput.mock.calls[0][0].default).toBeUndefined();
            });

            it("refuses a new name that is taken or invalid, and accepts a free one", async () => {
                answer("rename", "pg-default");

                await withTerminal(true, () => make().service.migrate());

                const {validate} = prompts.promptInput.mock.calls[0][0];

                expect(validate("default")).toBe("Instance \"default\" already exists");
                expect(validate("a/b")).toContain("is invalid");
                expect(validate("")).toBe("Instance name is required");
                expect(validate("free-name")).toBe(true);
                // The answer is taken once it is given, so asking again for the same name would be refused.
                expect(validate("pg-default")).toBe("Instance \"pg-default\" already exists");
            });
        });

        describe("when the user skips the instance", () => {
            it("does not migrate it and leaves its backups where they are", async () => {
                const {service, repository} = make();

                answer("skip");

                const report = await withTerminal(true, () => service.migrate({moveBackups: true}));

                expect(report).toContain("! default: skipped");
                expect(report).toContain("1 files of the skipped instances stay there");
                expect(instances(repository)).toEqual(["mariadb:default:mariadb-default.ws"]);
                expect(repository.getDefault()?.name).toBe("default");
                expect(vol.existsSync(pgsqlBackup("default", "shop", "pg.sql"))).toBe(true);
                expect(vol.existsSync(newBackup("default", "shop", "pg.sql"))).toBe(false);
                expect(vol.readFileSync(newBackup("default", "shop", "maria.sql"), "utf8")).toBe("maria");
            });

            it("asks again on the next run", async () => {
                const {service} = make();

                answer("skip");
                await withTerminal(true, () => service.migrate());

                answer("rename", "pg-default");
                const report = await withTerminal(true, () => service.migrate());

                expect(report).toContain("+ default as pg-default");
                expect(prompts.promptSelect).toHaveBeenCalledTimes(2);
            });
        });

        describe("without a terminal", () => {
            it("skips the instance, says why, and does not touch its backups", async () => {
                const {service, repository} = make();

                const report = await withTerminal(false, () => service.migrate({moveBackups: true}));

                expect(report).toContain("! default: skipped, the name is used by an instance of MariaDB, and there is no terminal to ask for another name");
                expect(prompts.promptSelect).not.toHaveBeenCalled();
                expect(instances(repository)).toEqual(["mariadb:default:mariadb-default.ws"]);
                expect(vol.existsSync(pgsqlBackup("default", "shop", "pg.sql"))).toBe(true);
                expect(vol.existsSync(newBackup("default", "shop", "pg.sql"))).toBe(false);
            });
        });

        describe("on a dry run", () => {
            it("asks nothing, writes nothing and tells what it would ask", async () => {
                const report = await withTerminal(true, () => make().service.migrate({dryRun: true, moveBackups: true}));

                expect(report).toContain("? default: the name is used by an instance of MariaDB, it would ask for another name or whether to skip it");
                expect(report).toContain("Dry run: 1 instances would be migrated");
                expect(prompts.promptSelect).not.toHaveBeenCalled();
                expect(vol.existsSync(newPath())).toBe(false);
                expect(vol.existsSync(pgsqlBackup("default", "shop", "pg.sql"))).toBe(true);
            });
        });

        describe("on the next run", () => {
            it("recognizes the renamed instance and does not migrate it a second time", async () => {
                const {service, repository} = make();

                answer("rename", "pg-default");
                await withTerminal(true, () => service.migrate());
                prompts.promptSelect.mockClear();

                const report = await withTerminal(true, () => service.migrate());

                expect(report).toContain("= default: already migrated as pg-default");
                expect(report).toContain("= default: already migrated");
                expect(prompts.promptSelect).not.toHaveBeenCalled();
                expect(instances(repository)).toEqual(["mariadb:default:mariadb-default.ws", "pgsql:pg-default:pgsql-default.ws"]);
            });

            it("still sends the backups that were left to the new name", async () => {
                const {service} = make();

                answer("rename", "pg-default");
                await withTerminal(true, () => service.migrate());

                expect(vol.existsSync(pgsqlBackup("default", "shop", "pg.sql"))).toBe(true);

                await service.migrate({moveBackups: true});

                expect(vol.readFileSync(newBackup("pg-default", "shop", "pg.sql"), "utf8")).toBe("pg");
                expect(vol.existsSync(newBackup("default", "shop", "pg.sql"))).toBe(false);
            });
        });

        describe("when the other provider is migrated before or alone", () => {
            it("finds the clash with an instance that is already in the config", async () => {
                const {service, repository} = make();

                await service.migrate({provider: "mariadb"});

                const report = await withTerminal(false, () => service.migrate({provider: "pgsql"}));

                expect(report).toContain("! default: skipped, the name is used by an instance of MariaDB");
                expect(instances(repository)).toEqual(["mariadb:default:mariadb-default.ws"]);
            });

            it("lets the one that comes first keep the name, whatever the order of the old plugins", async () => {
                const {service, repository} = make();

                // Nothing has the name yet, so PostgreSQL gets it without being asked.
                await withTerminal(true, () => service.migrate({provider: "pgsql"}));

                expect(prompts.promptSelect).not.toHaveBeenCalled();

                answer("rename", "maria-default");

                const report = await withTerminal(true, () => service.migrate({provider: "mariadb"}));

                expect(report).toContain("+ default as maria-default");
                expect(instances(repository)).toEqual(["pgsql:default:pgsql-default.ws", "mariadb:maria-default:mariadb-default.ws"]);
            });
        });

        it("does not ask when the names are different", async () => {
            writeFile(
                Path.join(appDir, "plugins", "pgsql", "config.json"),
                JSON.stringify({services: [{name: "pg", user: "app", password: "pw"}]})
            );

            const report = await withTerminal(true, () => make().service.migrate({moveBackups: true}));

            expect(prompts.promptSelect).not.toHaveBeenCalled();
            expect(report).toContain("Migrated 2 instances");
        });
    });

    describe("one provider", () => {
        const writeRedis = () => {
            writeFile(Path.join(appDir, "plugins", "redis", "config.json"), JSON.stringify({services: [{name: "cache"}]}));
        };

        beforeEach(() => {
            writeLegacy(legacyConfig());
            writeRedis();
        });

        it("migrates all of them without the option", async () => {
            const report = await make().service.migrate();

            expect(report).toContain("Migrated 4 instances");
            expect(readNew().instances.map((i: any) => i.provider).sort()).toEqual(["mariadb", "mariadb", "mariadb", "redis"]);
        });

        it("migrates the one that was asked for and leaves the others alone", async () => {
            const report = await make().service.migrate({provider: "redis"});

            expect(report).toContain("Redis (plugins/redis/config.json)");
            expect(report).not.toContain("MariaDB");
            expect(report).toContain("Migrated 1 instances");
            expect(readNew().instances.map((i: any) => i.name)).toEqual(["cache"]);
            expect(readNew().admin).toBeUndefined();
        });

        it("can migrate the rest later", async () => {
            const {service} = make();

            await service.migrate({provider: "redis"});
            const report = await service.migrate({provider: "mariadb"});

            expect(report).toContain("Migrated 3 instances");
            expect(readNew().instances).toHaveLength(4);
        });

        it("writes nothing on a dry run", async () => {
            const report = await make().service.migrate({provider: "redis", dryRun: true});

            expect(report).toContain("Dry run: 1 instances would be migrated");
            expect(vol.existsSync(newPath())).toBe(false);
        });

        it("says there is nothing to migrate when its old plugin has no config", async () => {
            const report = await make().service.migrate({provider: "pgsql"});

            expect(report).toContain("PostgreSQL: no config of the \"pgsql\" plugin found");
            expect(report).toContain("Migrated 0 instances");
            expect(vol.existsSync(newPath())).toBe(false);
        });

        it("moves the backups of that provider only", async () => {
            writeFile(oldBackup("main", "shop", "a.sql"));

            const report = await make().service.migrate({provider: "redis", moveBackups: true});

            expect(report).not.toContain("backups");
            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(true);
            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(false);
        });

        it("moves the backups of the provider that was asked for", async () => {
            writeFile(oldBackup("main", "shop", "a.sql"));

            await make().service.migrate({provider: "mariadb", moveBackups: true});

            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(true);
        });

        it("refuses a provider that does not exist", async () => {
            await expect(make().service.migrate({provider: "oracle"})).rejects.toThrow("Database provider \"oracle\" not found");
            expect(vol.existsSync(newPath())).toBe(false);
        });

        it("refuses a provider that has no old plugin, and names the ones that have", async () => {
            await expect(make().service.migrate({provider: "mysql"}))
                .rejects.toThrow("Provider \"mysql\" has no old plugin to migrate. Pass one of: mariadb, pgsql, redis, memcached, mongodb");
            await expect(make().service.migrate({provider: "elastic"}))
                .rejects.toThrow("Provider \"elastic\" has no old plugin to migrate");
            expect(vol.existsSync(newPath())).toBe(false);
        });
    });

    describe("backups", () => {
        beforeEach(() => {
            writeLegacy(legacyConfig());
            writeFile(oldBackup("main", "shop", "a.sql"), "one");
            writeFile(oldBackup("main", "shop", "b.sql"), "two");
        });

        it("asks whether to move the backups, and moves them when the answer is yes", async () => {
            prompts.promptConfirm.mockResolvedValue(true);

            const report = await withTerminal(true, () => make().service.migrate());

            expect(prompts.promptConfirm).toHaveBeenCalledTimes(1);
            expect(prompts.promptConfirm).toHaveBeenCalledWith(expect.objectContaining({
                message: expect.stringContaining("plugins/mariadb/dump"),
                default: true
            }));
            expect(prompts.promptConfirm).toHaveBeenCalledWith(expect.objectContaining({
                message: expect.stringContaining(`to ${Path.join("plugins", "db", "backups")}?`)
            }));
            expect(vol.readFileSync(newBackup("main", "shop", "a.sql"), "utf8")).toBe("one");
            expect(vol.readFileSync(newBackup("main", "shop", "b.sql"), "utf8")).toBe("two");
            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(false);
            expect(report).toContain("moved 2 files");
        });

        it("leaves the backups where they are when the answer is no, and still migrates the config", async () => {
            prompts.promptConfirm.mockResolvedValue(false);

            const report = await withTerminal(true, () => make().service.migrate());

            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(true);
            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(false);
            expect(report).toContain("left in plugins/mariadb/dump");
            expect(readNew().instances).toHaveLength(3);
        });

        it("moves the backups without asking when --move-backups is passed", async () => {
            const report = await withTerminal(false, () => make().service.migrate({moveBackups: true}));

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(true);
            expect(report).toContain("moved 2 files");
        });

        it("does not ask when there are no backups", async () => {
            vol.rmSync(oldBackup(), {recursive: true});

            await withTerminal(true, () => make().service.migrate());

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
        });

        it("leaves the backups alone when there is no terminal to ask in", async () => {
            const report = await withTerminal(false, () => make().service.migrate());

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(true);
            expect(report).toContain("pass --move-backups");
        });

        it("neither asks nor moves on a dry run", async () => {
            const report = await withTerminal(true, () => make().service.migrate({dryRun: true}));

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(true);
            expect(report).toContain("2 files");
            expect(report).toContain("would ask whether to move them");
        });

        it("says that it would move them on a dry run with --move-backups", async () => {
            const report = await withTerminal(true, () => make().service.migrate({dryRun: true, moveBackups: true}));

            expect(report).toContain("would be moved to");
            expect(vol.existsSync(oldBackup("main", "shop", "a.sql"))).toBe(true);
        });

        it("reports the files that were not moved because they already exist", async () => {
            writeFile(newBackup("main", "shop", "a.sql"), "new");

            const report = await make().service.migrate({moveBackups: true});

            expect(report).toContain("moved 1 files");
            expect(report).toContain("1 files were not moved");
            expect(report).toContain("main/shop/a.sql");
            expect(vol.readFileSync(newBackup("main", "shop", "a.sql"), "utf8")).toBe("new");
            expect(vol.readFileSync(oldBackup("main", "shop", "a.sql"), "utf8")).toBe("one");
        });

        it("asks again on the next run for the backups that were left", async () => {
            prompts.promptConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

            await withTerminal(true, () => make().service.migrate());
            await withTerminal(true, () => make().service.migrate());

            expect(prompts.promptConfirm).toHaveBeenCalledTimes(2);
            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(true);
        });

        it("offers to move the backups even when the old config is gone", async () => {
            vol.rmSync(legacyPath());
            prompts.promptConfirm.mockResolvedValue(true);

            const report = await withTerminal(true, () => make().service.migrate());

            expect(report).toContain("no config of the \"mariadb\" plugin found");
            expect(vol.existsSync(newBackup("main", "shop", "a.sql"))).toBe(true);
        });

        it("does not ask when the old config can't be read", async () => {
            vol.writeFileSync(legacyPath(), "{ not json");

            await expect(withTerminal(true, () => make().service.migrate())).rejects.toThrow("can't read");
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
        });
    });
});
