import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {FileSystem, FileSystemDriver} from "@wocker/core";
import {vol} from "memfs";
import Path from "path";
import {PassThrough} from "stream";
import {KibanaService} from "./KibanaService";
import {AdminServerService} from "./AdminServerService";
import {DbConfigService} from "./DbConfigService";
import {ElasticInstance} from "../makes/ElasticInstance";
import {ElasticProvider} from "../providers/ElasticProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("KibanaService", () => {
    let dir: string,
        setupExitCode: number;

    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        listContainer: jest.fn<(params: any) => Promise<any[]>>(),
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        pullImage: jest.fn<(tag: string) => Promise<void>>()
    };

    const proxyService = {
        start: jest.fn<() => Promise<void>>()
    };

    const execs: any[] = [];

    const elasticProvider = new ElasticProvider({} as any);

    // Another provider that is served by a different admin tool and must not show up in Kibana.
    const mariadbProvider = {
        type: "mariadb",
        adminTool: DbAdminTool.PHPMYADMIN,
        make: (params: any) => ({
            ...params,
            containerName: `mariadb-${params.name}.ws`,
            isExternal: !!params.host,
            toObject: () => params
        }),
        adminServer: (instance: any) => ({name: instance.name, host: instance.containerName})
    };

    const providers = [mariadbProvider, elasticProvider];

    const make = () => {
        const configService = new DbConfigService({fs: new FileSystem(Path.join(dir, "plugins", "db"), vol as unknown as FileSystemDriver)} as any),
              registry = {
                  has: (type: string) => providers.some((provider) => provider.type === type),
                  get: (type: string) => providers.find((provider) => provider.type === type),
                  all: () => providers
              },
              repository = new DbInstanceRepository(configService, registry as any);

        return {
            configService,
            repository,
            service: new KibanaService(
                dockerService as any,
                proxyService as any,
                configService,
                new AdminServerService(dockerService as any, repository, registry as any)
            )
        };
    };

    // With the placeholder there is a container for every instance, without it there is one.
    const PER_INSTANCE = "kibana-{name}.workspace",
          FIXED = "kibana.workspace";

    const enable = (configService: DbConfigService, hostname = PER_INSTANCE) => {
        configService.config.setAdmin(DbAdminTool.KIBANA, {enabled: true, hostname});
    };

    const add = (repository: DbInstanceRepository, name: string, extra: Partial<ElasticInstance.Params> = {}) => {
        repository.save(new ElasticInstance({name, provider: DbProvider.ELASTIC, ...extra}));
    };

    // The containers of the instances, which are not the ones of the admin tool. They can run commands, too.
    const running = (...names: string[]) => {
        const instanceContainer = {
            inspect: async () => ({State: {Running: true}}),
            exec: async (params: any) => {
                execs.push(params);

                return {
                    start: async () => {
                        const stream = new PassThrough();

                        setImmediate(() => stream.end());

                        return stream;
                    },
                    inspect: async () => ({ExitCode: setupExitCode})
                };
            }
        };

        dockerService.getContainer.mockImplementation(async (name) => names.includes(name) ? instanceContainer : null);
    };

    // The containers of Kibana that are already there
    const existing = (...names: string[]) => {
        dockerService.listContainer.mockResolvedValue(names.map((name) => ({Names: [`/${name}`]})));
    };

    const created = () => dockerService.createContainer.mock.calls.map(([params]) => params);
    const env = (index = 0) => created()[index].env as Record<string, string>;

    beforeEach(() => {
        vol.reset();
        dir = "/wocker";
        setupExitCode = 0;
        execs.length = 0;

        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.listContainer.mockResolvedValue([]);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("is an admin tool called kibana, which Elasticsearch declares as its own", () => {
        expect(make().service.tool).toBe("kibana");
        expect(elasticProvider.adminTool).toBe(make().service.tool);
    });

    describe("settings", () => {
        it("is disabled by default and has a hostname for every instance", () => {
            expect(make().service.settings).toEqual({enabled: false, hostname: "kibana-{name}.workspace"});
        });

        it("reads the stored settings", () => {
            const {service, configService} = make();

            enable(configService, "k.workspace");

            expect(service.settings).toEqual({enabled: true, hostname: "k.workspace"});
        });
    });

    describe("start", () => {
        it("does nothing while it is disabled", async () => {
            const {service, repository} = make();

            add(repository, "search");
            running("elastic-search.ws");

            await service.start();

            expect(dockerService.listContainer).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts the container for a running instance that has no security, and asks nothing of it", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "search");
            running("elastic-search.ws");

            await service.start();

            expect(dockerService.pullImage).toHaveBeenCalledWith("docker.elastic.co/kibana/kibana:8.15.3");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "kibana-search.workspace",
                image: "docker.elastic.co/kibana/kibana:8.15.3",
                restart: "always",
                internal: true,
                labels: {"wocker.type": "db-admin", "wocker.name": "kibana", "wocker.hash": expect.any(String)},
                env: {
                    VIRTUAL_HOST: "kibana-search.workspace",
                    VIRTUAL_PORT: "5601",
                    SERVER_NAME: "kibana-search.workspace",
                    ELASTICSEARCH_HOSTS: "http://elastic-search.ws:9200"
                }
            });
            expect(execs).toHaveLength(0);
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Kibana started at http://kibana-search.workspace");
        });

        it("connects to an external instance on its own host and port", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "es.example.com", port: 9201});

            await service.start();

            expect(env().ELASTICSEARCH_HOSTS).toBe("http://es.example.com:9201");
            expect(execs).toHaveLength(0);
        });

        it("skips an instance that is stopped or whose container is not running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "stopped");
            add(repository, "exited");
            add(repository, "remote", {host: "es.example.com"});
            dockerService.getContainer.mockImplementation(async (name) => {
                return name === "elastic-exited.ws" ? {inspect: async () => ({State: {Running: false}})} : null;
            });

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["kibana-remote.workspace"]);
        });

        it("shows the instances of Elasticsearch only", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            repository.save(mariadbProvider.make({name: "main", provider: "mariadb"}) as any);
            add(repository, "search");
            running("mariadb-main.ws", "elastic-search.ws");

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["kibana-search.workspace"]);
        });

        it("does not start a second time a container that is running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "es.example.com"});
            container.inspect.mockResolvedValue({State: {Running: true}});

            await service.start();

            expect(container.start).not.toHaveBeenCalled();
            expect(proxyService.start).not.toHaveBeenCalled();
        });

        describe("a container for every instance", () => {
            it("starts one for each, named after the instance", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                add(repository, "remote", {host: "es.example.com"});
                running("elastic-search.ws", "elastic-logs.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual([
                    "kibana-search.workspace",
                    "kibana-logs.workspace",
                    "kibana-remote.workspace"
                ]);
                expect(created().map((params) => params.env.ELASTICSEARCH_HOSTS)).toEqual([
                    "http://elastic-search.ws:9200",
                    "http://elastic-logs.ws:9200",
                    "http://es.example.com:9200"
                ]);
                expect(created().map((params) => params.env.VIRTUAL_HOST)).toEqual([
                    "kibana-search.workspace",
                    "kibana-logs.workspace",
                    "kibana-remote.workspace"
                ]);
            });

            it("pulls the image and starts the proxy once", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                running("elastic-search.ws", "elastic-logs.ws");

                await service.start();

                expect(dockerService.pullImage).toHaveBeenCalledTimes(1);
                expect(proxyService.start).toHaveBeenCalledTimes(1);
                expect(container.start).toHaveBeenCalledTimes(2);
            });

            it("puts the name of the instance wherever the placeholder is", async () => {
                const {service, configService, repository} = make();

                enable(configService, "{name}.kibana.{name}.workspace");
                add(repository, "search");
                running("elastic-search.ws");

                await service.start();

                expect(created()[0].name).toBe("search.kibana.search.workspace");
            });

            it("does not say that it leaves instances out", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                running("elastic-search.ws", "elastic-logs.ws");

                await service.start();

                expect(console.info).not.toHaveBeenCalledWith(expect.stringContaining("Not shown"));
            });

            it("labels its containers, and finds all of them by the labels", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                running("elastic-search.ws");

                await service.start();

                expect(dockerService.listContainer).toHaveBeenCalledWith({
                    all: true,
                    label: {"wocker.type": "db-admin", "wocker.name": "kibana"}
                });
                expect(created()[0].labels).toEqual({"wocker.type": "db-admin", "wocker.name": "kibana", "wocker.hash": expect.any(String)});
            });

            describe("a container that is already there", () => {
                // Starts once to see what the container is made from, the way the second start will see it.
                const firstRun = async (setup: (env: ReturnType<typeof make>) => void) => {
                    const made = make();

                    enable(made.configService);
                    setup(made);

                    await made.service.start();

                    const hashes = Object.fromEntries(created().map((params) => [params.name, params.labels["wocker.hash"]]));

                    dockerService.createContainer.mockClear();
                    dockerService.removeContainer.mockClear();
                    dockerService.pullImage.mockClear();
                    proxyService.start.mockClear();
                    container.start.mockClear();
                    execs.length = 0;

                    return {made, hashes};
                };

                const existingRunning = (hashes: Record<string, string>, state = "running") => {
                    dockerService.listContainer.mockResolvedValue(Object.entries(hashes).map(([name, hash]) => ({
                        Names: [`/${name}`],
                        State: state,
                        Labels: {"wocker.hash": hash}
                    })));
                };

                it("is left alone when it runs the way it has to, so starting one instance does not restart the others", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "search");
                        add(repository, "logs");
                        running("elastic-search.ws", "elastic-logs.ws");
                    });

                    existingRunning(hashes);

                    await made.service.start();

                    expect(dockerService.removeContainer).not.toHaveBeenCalled();
                    expect(dockerService.createContainer).not.toHaveBeenCalled();
                    expect(dockerService.pullImage).not.toHaveBeenCalled();
                    expect(proxyService.start).not.toHaveBeenCalled();
                });

                it("is the only one left alone: a new instance gets a Kibana and the others stay", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "search");
                        running("elastic-search.ws");
                    });

                    add(made.repository, "logs");
                    running("elastic-search.ws", "elastic-logs.ws");
                    existingRunning(hashes);

                    await made.service.start();

                    expect(dockerService.removeContainer).not.toHaveBeenCalled();
                    expect(created().map((params) => params.name)).toEqual(["kibana-logs.workspace"]);
                });

                it("does not set the user up again for a Kibana that is left alone", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "search", {password: "pw"});
                        running("elastic-search.ws");
                    });

                    expect(hashes["kibana-search.workspace"]).toBeDefined();

                    existingRunning(hashes);

                    await made.service.start();

                    expect(execs).toHaveLength(0);
                    expect(dockerService.createContainer).not.toHaveBeenCalled();
                });

                it("is replaced when what it is made from changed", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "remote", {host: "es.example.com", port: 9201});
                    });

                    add(made.repository, "remote", {host: "es.example.com", port: 9202});
                    existingRunning(hashes);

                    await made.service.start();

                    expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-remote.workspace");
                    expect(created()[0].env.ELASTICSEARCH_HOSTS).toBe("http://es.example.com:9202");
                });

                it("is replaced when it is not running", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "remote", {host: "es.example.com"});
                    });

                    existingRunning(hashes, "exited");

                    await made.service.start();

                    expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-remote.workspace");
                    expect(created()).toHaveLength(1);
                });

                it("is removed when its instance is not there any more", async () => {
                    const {made, hashes} = await firstRun(({repository}) => {
                        add(repository, "search");
                        add(repository, "logs");
                        running("elastic-search.ws", "elastic-logs.ws");
                    });

                    running("elastic-search.ws");
                    existingRunning(hashes);

                    await made.service.start();

                    expect(dockerService.removeContainer).toHaveBeenCalledTimes(1);
                    expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-logs.workspace");
                    expect(dockerService.createContainer).not.toHaveBeenCalled();
                });
            });

            it("removes the containers of the previous run, also of the instances that are gone, before it creates new ones", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                running("elastic-search.ws");
                existing("kibana-search.workspace", "kibana-destroyed.workspace");

                await service.start();

                expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-search.workspace");
                expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-destroyed.workspace");
                expect(dockerService.removeContainer.mock.invocationCallOrder[1])
                    .toBeLessThan(dockerService.createContainer.mock.invocationCallOrder[0]);
                expect(created().map((params) => params.name)).toEqual(["kibana-search.workspace"]);
            });

            it("removes the container of an instance that was stopped", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                running("elastic-search.ws");
                existing("kibana-search.workspace", "kibana-logs.workspace");

                await service.start();

                expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-logs.workspace");
                expect(created().map((params) => params.name)).toEqual(["kibana-search.workspace"]);
            });

            it("removes the containers when there is nothing to show", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                existing("kibana-search.workspace");

                await service.start();

                expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-search.workspace");
                expect(dockerService.pullImage).not.toHaveBeenCalled();
                expect(dockerService.createContainer).not.toHaveBeenCalled();
            });
        });

        describe("a hostname without the placeholder", () => {
            it("shows the first running instance, the local ones before the external ones, and says which are left out", async () => {
                const {service, configService, repository} = make();

                enable(configService, FIXED);
                add(repository, "remote", {host: "es.example.com"});
                add(repository, "second");
                add(repository, "first");
                running("elastic-first.ws", "elastic-second.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["kibana.workspace"]);
                expect(env().ELASTICSEARCH_HOSTS).toBe("http://elastic-second.ws:9200");
                expect(console.info).toHaveBeenCalledWith(
                    "Kibana shows \"second\" only: the hostname has no {name}, so there is one container. Not shown: first, remote"
                );
            });

            it("says nothing when there is only one instance", async () => {
                const {service, configService, repository} = make();

                enable(configService, FIXED);
                add(repository, "search");
                running("elastic-search.ws");

                await service.start();

                expect(created()[0].name).toBe("kibana.workspace");
                expect(console.info).not.toHaveBeenCalledWith(expect.stringContaining("Not shown"));
            });
        });

        describe("an instance with security", () => {
            it("gives the user of Kibana the password of the instance, through the container of the instance", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                running("elastic-search.ws");

                await service.start();

                expect(execs).toHaveLength(1);
                expect(execs[0].Cmd.slice(0, 2)).toEqual(["sh", "-c"]);
                expect(execs[0].Cmd[2]).toContain("curl -sf -u \"$ES_AUTH\" -X POST");
                expect(execs[0].Cmd[2]).toContain("http://localhost:9200/_security/user/kibana_system/_password");
                expect(execs[0].Env).toEqual(["ES_AUTH=elastic:pw", "ES_BODY={\"password\":\"pw\"}"]);
            });

            it("repeats the request until Elasticsearch is up, and gives up after a while", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                running("elastic-search.ws");

                await service.start();

                expect(execs[0].Cmd[2]).toContain("while [ $i -lt 60 ]");
                expect(execs[0].Cmd[2]).toContain("sleep 2");
                expect(execs[0].Cmd[2]).toContain("exit 1");
            });

            it("connects as that user, not as elastic, which Kibana refuses", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                running("elastic-search.ws");

                await service.start();

                expect(env()).toEqual(expect.objectContaining({
                    ELASTICSEARCH_USERNAME: "kibana_system",
                    ELASTICSEARCH_PASSWORD: "pw"
                }));
            });

            it("sets the user up before it starts Kibana", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});

                const order: string[] = [];

                dockerService.getContainer.mockImplementation(async () => ({
                    inspect: async () => ({State: {Running: true}}),
                    exec: async () => {
                        order.push("setup");

                        return {
                            start: async () => {
                                const stream = new PassThrough();

                                setImmediate(() => stream.end());

                                return stream;
                            },
                            inspect: async () => ({ExitCode: 0})
                        };
                    }
                }));
                dockerService.createContainer.mockImplementation(async () => {
                    order.push("kibana");

                    return container;
                });

                await service.start();

                expect(order).toEqual(["setup", "kibana"]);
            });

            it("keeps the password out of the text of the command, whatever characters it has", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "p'\"$x\\y:z"});
                running("elastic-search.ws");

                await service.start();

                expect(execs[0].Cmd[2]).not.toContain("p'");
                expect(execs[0].Env).toEqual([
                    "ES_AUTH=elastic:p'\"$x\\y:z",
                    `ES_BODY=${JSON.stringify({password: "p'\"$x\\y:z"})}`
                ]);
            });

            it("does not start Kibana for an instance that does not take the password, and says so", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                running("elastic-search.ws");
                setupExitCode = 1;

                await service.start();

                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect(dockerService.pullImage).not.toHaveBeenCalled();
                expect(console.info).toHaveBeenCalledWith(expect.stringContaining("Kibana is not started for \"search\""));
            });

            it("starts Kibana for the other instances when one of them does not take the password", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "secured", {password: "pw"});
                add(repository, "plain");

                const plain = {inspect: async () => ({State: {Running: true}})},
                      secured = {
                          inspect: async () => ({State: {Running: true}}),
                          exec: async () => ({
                              start: async () => {
                                  const stream = new PassThrough();

                                  setImmediate(() => stream.end());

                                  return stream;
                              },
                              inspect: async () => ({ExitCode: 1})
                          })
                      };

                dockerService.getContainer.mockImplementation(async (name) => {
                    return name === "elastic-secured.ws" ? secured : name === "elastic-plain.ws" ? plain : null;
                });

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["kibana-plain.workspace"]);
            });

            it("leaves out an external one, which Kibana has no user for, and says so", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "remote", {host: "es.example.com", password: "pw"});

                await service.start();

                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect(execs).toHaveLength(0);
                expect(console.info).toHaveBeenCalledWith(expect.stringContaining("Kibana can't show \"remote\""));
            });

            it("shows the next instance when the first one can't be used", async () => {
                const {service, configService, repository} = make();

                enable(configService, FIXED);
                add(repository, "remote", {host: "es.example.com", password: "pw"});
                add(repository, "plain", {host: "plain.example.com"});

                await service.start();

                expect(env().ELASTICSEARCH_HOSTS).toBe("http://plain.example.com:9200");
            });
        });
    });

    describe("stop", () => {
        it("removes all its containers, whatever their hostnames are", async () => {
            const {service, configService} = make();

            enable(configService);
            existing("kibana-search.workspace", "kibana-logs.workspace");

            await service.stop();

            expect(dockerService.removeContainer).toHaveBeenCalledTimes(2);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-search.workspace");
            expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-logs.workspace");
        });
    });

    describe("configure", () => {
        it("stores the settings and starts the tool when it gets enabled", async () => {
            const {service, repository} = make();

            add(repository, "remote", {host: "es.example.com"});

            await service.configure({hostname: "k-{name}.workspace", enable: true});

            expect(make().service.settings).toEqual({enabled: true, hostname: "k-{name}.workspace"});
            expect(created().map((params) => params.name)).toEqual(["k-remote.workspace"]);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);
            existing("kibana-search.workspace");

            await service.configure({disable: true});

            expect(make().service.settings.enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-search.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("replaces the containers that have the old hostname when the hostname changes", async () => {
            const {service, configService, repository} = make();

            enable(configService, "old-{name}.workspace");
            add(repository, "remote", {host: "es.example.com"});
            existing("old-remote.workspace");

            await service.configure({hostname: "new-{name}.workspace"});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("old-remote.workspace");
            expect(created().map((params) => params.name)).toEqual(["new-remote.workspace"]);
            expect(make().service.settings).toEqual({enabled: true, hostname: "new-{name}.workspace"});
        });

        it("asks for the hostname when nothing is passed, and says what the placeholder is", async () => {
            prompts.promptInput.mockResolvedValue("asked-{name}.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({
                message: expect.stringContaining("{name} is replaced with the name of the instance"),
                default: "kibana-{name}.workspace"
            }));
            expect(make().service.settings.hostname).toBe("asked-{name}.workspace");
        });

        it("does not ask when it is only switched", async () => {
            await make().service.configure({enable: true});

            expect(prompts.promptInput).not.toHaveBeenCalled();
        });

        it("refuses to enable and disable at once", async () => {
            await expect(make().service.configure({enable: true, disable: true})).rejects.toThrow("Pass either --enable or --disable");
        });
    });
});
