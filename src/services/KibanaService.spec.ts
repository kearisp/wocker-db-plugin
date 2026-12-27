import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {vol} from "memfs";
import {DbTestContext} from "../../test/DbTestContext";
import {KibanaService} from "./KibanaService";
import {DbConfigService} from "./DbConfigService";
import {ElasticInstance} from "../makes/ElasticInstance";
import {MariadbInstance} from "../makes/MariadbInstance";
import {ElasticProvider} from "../providers/ElasticProvider";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProvider} from "../types/DbProvider";

jest.mock("@wocker/prompts", () => ({
    ...jest.requireActual<object>("@wocker/prompts"),
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("KibanaService", () => {
    let ctx: DbTestContext,
        dockerService: DbTestContext["dockerService"],
        proxyService: DbTestContext["proxyService"],
        dir: string;

    const make = () => ({
        configService: ctx.get(DbConfigService),
        repository: ctx.get(DbInstanceRepository),
        service: ctx.get(KibanaService)
    });

    // What a new process would read from the config file.
    const storedSettings = async () => {
        const fresh = await DbTestContext.build({dir});

        return fresh.get(KibanaService).settings;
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

    const existing = async (...names: string[]) => {
        for(const name of names) {
            await ctx.create(name, {labels: {"wocker.type": "db-admin", "wocker.name": "kibana"}});
        }
    };

    const created = () => dockerService.createContainer.mock.calls.map(([params]) => params);
    const env = (index = 0) => created()[index].env as Record<string, string>;

    beforeEach(async () => {
        vol.reset();
        dir = "/wocker";

        jest.resetAllMocks();

        ctx = await DbTestContext.build({dir});
        ({dockerService, proxyService} = ctx);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        vol.reset();
    });

    it("is an admin tool called kibana, which Elasticsearch declares as its own", () => {
        expect(make().service.tool).toBe("kibana");
        expect(ctx.get(ElasticProvider).adminTool).toBe(make().service.tool);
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
            await ctx.run("elastic-search.ws");

            await service.start();

            expect(dockerService.listContainer).not.toHaveBeenCalled();
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("starts the container for a running instance that has no security, and asks nothing of it", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "search");
            await ctx.run("elastic-search.ws");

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
            expect(ctx.exec.calls).toHaveLength(0);
            expect(await ctx.status("kibana-search.workspace")).toBe("running");
            expect(proxyService.start).toHaveBeenCalledTimes(1);
            expect(ctx.stdout).toContain("Kibana started at http://kibana-search.workspace\n");
        });

        it("connects to an external instance on its own host and port", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "es.example.com", port: 9201});

            await service.start();

            expect(env().ELASTICSEARCH_HOSTS).toBe("http://es.example.com:9201");
            expect(ctx.exec.calls).toHaveLength(0);
        });

        it("skips an instance that is stopped or whose container is not running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "stopped");
            add(repository, "exited");
            add(repository, "remote", {host: "es.example.com"});
            await ctx.create("elastic-exited.ws");

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["kibana-remote.workspace"]);
        });

        it("shows the instances of Elasticsearch only", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            repository.save(new MariadbInstance({name: "main", provider: DbProvider.MARIADB}));
            add(repository, "search");
            await ctx.run("mariadb-main.ws", "elastic-search.ws");

            await service.start();

            expect(created().map((params) => params.name)).toEqual(["kibana-search.workspace"]);
        });

        it("does not start a second time a container that is running", async () => {
            const {service, configService, repository} = make();

            enable(configService);
            add(repository, "remote", {host: "es.example.com"});
            dockerService.createContainer.mockImplementation(async (params) => {
                await ctx.run(params.name);

                return ctx.container(params.name);
            });

            await service.start();

            expect(ctx.stdout).not.toContain("started at");
            expect(proxyService.start).not.toHaveBeenCalled();
        });

        describe("a container for every instance", () => {
            it("starts one for each, named after the instance", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                add(repository, "remote", {host: "es.example.com"});
                await ctx.run("elastic-search.ws", "elastic-logs.ws");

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
                await ctx.run("elastic-search.ws", "elastic-logs.ws");

                await service.start();

                expect(dockerService.pullImage).toHaveBeenCalledTimes(1);
                expect(proxyService.start).toHaveBeenCalledTimes(1);
                expect(await ctx.status("kibana-search.workspace")).toBe("running");
                expect(await ctx.status("kibana-logs.workspace")).toBe("running");
            });

            it("puts the name of the instance wherever the placeholder is", async () => {
                const {service, configService, repository} = make();

                enable(configService, "{name}.kibana.{name}.workspace");
                add(repository, "search");
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(created()[0].name).toBe("search.kibana.search.workspace");
            });

            it("does not say that it leaves instances out", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                add(repository, "logs");
                await ctx.run("elastic-search.ws", "elastic-logs.ws");

                await service.start();

                expect(ctx.stdout).not.toContain("Not shown");
            });

            it("labels its containers, and finds all of them by the labels", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(dockerService.listContainer).toHaveBeenCalledWith({
                    all: true,
                    label: {"wocker.type": "db-admin", "wocker.name": "kibana"}
                });
                expect(created()[0].labels).toEqual({"wocker.type": "db-admin", "wocker.name": "kibana", "wocker.hash": expect.any(String)});
            });

            describe("a container that is already there", () => {
                const firstRun = async (setup: (env: ReturnType<typeof make>) => Promise<void> | void) => {
                    const made = make();

                    enable(made.configService);
                    await setup(made);

                    await made.service.start();

                    jest.clearAllMocks();

                    return made;
                };

                it("is left alone when it runs the way it has to, so starting one instance does not restart the others", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "search");
                        add(repository, "logs");
                        await ctx.run("elastic-search.ws", "elastic-logs.ws");
                    });

                    await made.service.start();

                    expect(dockerService.removeContainer).not.toHaveBeenCalled();
                    expect(dockerService.createContainer).not.toHaveBeenCalled();
                    expect(dockerService.pullImage).not.toHaveBeenCalled();
                    expect(proxyService.start).not.toHaveBeenCalled();
                });

                it("is the only one left alone: a new instance gets a Kibana and the others stay", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "search");
                        await ctx.run("elastic-search.ws");
                    });

                    add(made.repository, "logs");
                    await ctx.run("elastic-logs.ws");

                    await made.service.start();

                    expect(dockerService.removeContainer).not.toHaveBeenCalled();
                    expect(created().map((params) => params.name)).toEqual(["kibana-logs.workspace"]);
                });

                it("does not set the user up again for a Kibana that is left alone", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "search", {password: "pw"});
                        await ctx.run("elastic-search.ws");
                    });

                    expect(ctx.exec.calls).toHaveLength(1);

                    await made.service.start();

                    expect(ctx.exec.calls).toHaveLength(1);
                    expect(dockerService.createContainer).not.toHaveBeenCalled();
                });

                it("is replaced when what it is made from changed", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "remote", {host: "es.example.com", port: 9201});
                    });

                    add(made.repository, "remote", {host: "es.example.com", port: 9202});

                    await made.service.start();

                    expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-remote.workspace");
                    expect(created()[0].env.ELASTICSEARCH_HOSTS).toBe("http://es.example.com:9202");
                });

                it("is replaced when it is not running", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "remote", {host: "es.example.com"});
                    });

                    await (await ctx.container("kibana-remote.workspace"))?.stop();

                    await made.service.start();

                    expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-remote.workspace");
                    expect(created()).toHaveLength(1);
                });

                it("is removed when its instance is not there any more", async () => {
                    const made = await firstRun(async ({repository}) => {
                        add(repository, "search");
                        add(repository, "logs");
                        await ctx.run("elastic-search.ws", "elastic-logs.ws");
                    });

                    await (await ctx.container("elastic-logs.ws"))?.stop();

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
                await ctx.run("elastic-search.ws");
                await existing("kibana-search.workspace", "kibana-destroyed.workspace");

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
                await ctx.run("elastic-search.ws");
                await existing("kibana-search.workspace", "kibana-logs.workspace");

                await service.start();

                expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-logs.workspace");
                expect(created().map((params) => params.name)).toEqual(["kibana-search.workspace"]);
            });

            it("removes the containers when there is nothing to show", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search");
                await existing("kibana-search.workspace");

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
                await ctx.run("elastic-first.ws", "elastic-second.ws");

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["kibana.workspace"]);
                expect(env().ELASTICSEARCH_HOSTS).toBe("http://elastic-second.ws:9200");
                expect(ctx.stdout).toContain(
                    "Kibana shows \"second\" only: the hostname has no {name}, so there is one container. Not shown: first, remote\n"
                );
            });

            it("says nothing when there is only one instance", async () => {
                const {service, configService, repository} = make();

                enable(configService, FIXED);
                add(repository, "search");
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(created()[0].name).toBe("kibana.workspace");
                expect(ctx.stdout).not.toContain("Not shown");
            });
        });

        describe("an instance with security", () => {
            it("gives the user of Kibana the password of the instance, through the container of the instance", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(ctx.exec.calls).toHaveLength(1);
                expect(ctx.exec.calls[0].params.Cmd?.slice(0, 2)).toEqual(["sh", "-c"]);
                expect(ctx.exec.calls[0].params.Cmd?.[2]).toContain("curl -sf -u \"$ES_AUTH\" -X POST");
                expect(ctx.exec.calls[0].params.Cmd?.[2]).toContain("http://localhost:9200/_security/user/kibana_system/_password");
                expect(ctx.exec.calls[0].params.Env).toEqual(["ES_AUTH=elastic:pw", "ES_BODY={\"password\":\"pw\"}"]);
            });

            it("repeats the request until Elasticsearch is up, and gives up after a while", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(ctx.exec.calls[0].params.Cmd?.[2]).toContain("while [ $i -lt 60 ]");
                expect(ctx.exec.calls[0].params.Cmd?.[2]).toContain("sleep 2");
                expect(ctx.exec.calls[0].params.Cmd?.[2]).toContain("exit 1");
            });

            it("connects as that user, not as elastic, which Kibana refuses", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                await ctx.run("elastic-search.ws");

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

                await ctx.run("elastic-search.ws");
                ctx.exec.for("elastic-search.ws").reply(() => {
                    order.push("setup");
                });
                dockerService.createContainer.mockImplementation(async (params) => {
                    order.push("kibana");

                    return ctx.create(params.name, params);
                });

                await service.start();

                expect(order).toEqual(["setup", "kibana"]);
            });

            it("keeps the password out of the text of the command, whatever characters it has", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "p'\"$x\\y:z"});
                await ctx.run("elastic-search.ws");

                await service.start();

                expect(ctx.exec.calls[0].params.Cmd?.[2]).not.toContain("p'");
                expect(ctx.exec.calls[0].params.Env).toEqual([
                    "ES_AUTH=elastic:p'\"$x\\y:z",
                    `ES_BODY=${JSON.stringify({password: "p'\"$x\\y:z"})}`
                ]);
            });

            it("does not start Kibana for an instance that does not take the password, and says so", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "search", {password: "pw"});
                await ctx.run("elastic-search.ws");
                ctx.exec.for("elastic-search.ws").reply({exitCode: 1});

                await service.start();

                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect(dockerService.pullImage).not.toHaveBeenCalled();
                expect(ctx.stdout).toContain("Kibana is not started for \"search\"");
            });

            it("starts Kibana for the other instances when one of them does not take the password", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "secured", {password: "pw"});
                add(repository, "plain");

                await ctx.run("elastic-secured.ws", "elastic-plain.ws");
                ctx.exec.for("elastic-secured.ws").reply({exitCode: 1});

                await service.start();

                expect(created().map((params) => params.name)).toEqual(["kibana-plain.workspace"]);
            });

            it("leaves out an external one, which Kibana has no user for, and says so", async () => {
                const {service, configService, repository} = make();

                enable(configService);
                add(repository, "remote", {host: "es.example.com", password: "pw"});

                await service.start();

                expect(dockerService.createContainer).not.toHaveBeenCalled();
                expect(ctx.exec.calls).toHaveLength(0);
                expect(ctx.stdout).toContain("Kibana can't show \"remote\"");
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
            await existing("kibana-search.workspace", "kibana-logs.workspace");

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

            expect(await storedSettings()).toEqual({enabled: true, hostname: "k-{name}.workspace"});
            expect(created().map((params) => params.name)).toEqual(["k-remote.workspace"]);
        });

        it("stops the tool when it gets disabled", async () => {
            const {service, configService} = make();

            enable(configService);
            await existing("kibana-search.workspace");

            await service.configure({disable: true});

            expect((await storedSettings()).enabled).toBe(false);
            expect(dockerService.removeContainer).toHaveBeenCalledWith("kibana-search.workspace");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });

        it("replaces the containers that have the old hostname when the hostname changes", async () => {
            const {service, configService, repository} = make();

            enable(configService, "old-{name}.workspace");
            add(repository, "remote", {host: "es.example.com"});
            await existing("old-remote.workspace");

            await service.configure({hostname: "new-{name}.workspace"});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("old-remote.workspace");
            expect(created().map((params) => params.name)).toEqual(["new-remote.workspace"]);
            expect(await storedSettings()).toEqual({enabled: true, hostname: "new-{name}.workspace"});
        });

        it("asks for the hostname when nothing is passed, and says what the placeholder is", async () => {
            prompts.promptInput.mockResolvedValue("asked-{name}.workspace");

            await make().service.configure();

            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({
                message: expect.stringContaining("{name} is replaced with the name of the instance"),
                default: "kibana-{name}.workspace"
            }));
            expect((await storedSettings()).hostname).toBe("asked-{name}.workspace");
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
