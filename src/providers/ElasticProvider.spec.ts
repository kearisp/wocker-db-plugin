import {describe, it, expect, jest, beforeEach, afterEach} from "@jest/globals";
import {ElasticProvider} from "./ElasticProvider";
import {ElasticInstance} from "../makes/ElasticInstance";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";

jest.mock("@wocker/prompts", () => ({
    promptConfirm: jest.fn(),
    promptInput: jest.fn(),
    promptSelect: jest.fn()
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const prompts = require("@wocker/prompts") as {
    promptInput: jest.Mock<(...args: any[]) => Promise<any>>;
    promptSelect: jest.Mock<(...args: any[]) => Promise<any>>;
    promptConfirm: jest.Mock<(...args: any[]) => Promise<any>>;
};


describe("ElasticProvider", () => {
    const container = {
        inspect: jest.fn<() => Promise<any>>(),
        start: jest.fn<() => Promise<void>>()
    };

    const dockerService = {
        removeContainer: jest.fn<(name: string) => Promise<void>>(),
        getContainer: jest.fn<(name: string) => Promise<any>>(),
        createContainer: jest.fn<(params: any) => Promise<any>>(),
        hasVolume: jest.fn<(name: string) => Promise<boolean>>(),
        createVolume: jest.fn<(name: string) => Promise<void>>(),
        rmVolume: jest.fn<(name: string) => Promise<void>>()
    };

    const make = () => new ElasticProvider(dockerService as any);

    const instance = (params: Partial<ElasticInstance.Params> = {}) => {
        return new ElasticInstance({
            name: "main",
            provider: DbProvider.ELASTIC,
            ...params
        });
    };

    beforeEach(() => {
        jest.resetAllMocks();

        dockerService.getContainer.mockResolvedValue(null);
        dockerService.hasVolume.mockResolvedValue(false);
        dockerService.createContainer.mockResolvedValue(container);
        container.inspect.mockResolvedValue({State: {Running: false}});
        jest.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("has no old plugin to migrate and no backups, and is served by Kibana", () => {
        const provider = make();

        expect(provider.type).toBe("elastic");
        expect(provider.legacyPlugin).toBeUndefined();
        expect(provider.adminTool).toBe("kibana");
        expect(provider.legacyBackups).toBeUndefined();
    });

    describe("adminServer", () => {
        it("connects to a local instance through the container name, and tells which container it is", () => {
            expect(make().adminServer(instance())).toEqual({
                name: "main",
                host: "elastic-main.ws",
                port: 9200,
                username: undefined,
                password: undefined,
                container: "elastic-main.ws"
            });
        });

        it("logs in as the built-in user when there is a password", () => {
            expect(make().adminServer(instance({password: "pw"}))).toEqual(expect.objectContaining({
                username: "elastic",
                password: "pw"
            }));
        });

        it("ignores the port that is exposed on the host: the admin tool is in the same network", () => {
            expect(make().adminServer(instance({containerPort: 9201})).port).toBe(9200);
        });

        it("connects to an external instance on its own host and port, which has no container here", () => {
            expect(make().adminServer(instance({host: "es.example.com", port: 9201}))).toEqual(expect.objectContaining({
                host: "es.example.com",
                port: 9201,
                container: undefined
            }));
        });

        it("uses the default port of an external instance that has none", () => {
            expect(make().adminServer(instance({host: "es.example.com"})).port).toBe(9200);
        });
    });

    describe("start", () => {
        it("creates the container without security when there is no password", async () => {
            await make().start(instance());

            expect(dockerService.createVolume).toHaveBeenCalledWith("wocker-elastic-main");
            expect(dockerService.createContainer).toHaveBeenCalledWith({
                name: "elastic-main.ws",
                image: "docker.elastic.co/elasticsearch/elasticsearch:8.15.3",
                labels: {"wocker.db.name": "main", "wocker.db.provider": "elastic"},
                restart: "always",
                ulimits: {memlock: {hard: -1, soft: -1}},
                env: {
                    "node.name": "elasticsearch",
                    "cluster.name": "elasticsearch",
                    "discovery.type": "single-node",
                    "bootstrap.memory_lock": "false",
                    ES_JAVA_OPTS: "-Xms512m -Xmx512m",
                    "xpack.security.enabled": "false"
                },
                volumes: ["wocker-elastic-main:/usr/share/elasticsearch/data"],
                ports: undefined
            });
            expect(container.start).toHaveBeenCalledTimes(1);
            expect(console.info).toHaveBeenCalledWith("Started main at elastic-main.ws");
        });

        it("turns security on when there is a password", async () => {
            await make().start(instance({password: "pw"}));

            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                env: expect.objectContaining({
                    "xpack.security.enabled": "true",
                    "xpack.security.http.ssl.enabled": "false",
                    ELASTIC_PASSWORD: "pw"
                })
            }));
        });

        it("exposes the port, and uses the image and the volume of the instance", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().start(instance({
                containerPort: 9201,
                image: "docker.elastic.co/elasticsearch/elasticsearch:7.17.0",
                volume: "shared"
            }));

            expect(dockerService.createVolume).not.toHaveBeenCalled();
            expect(dockerService.createContainer).toHaveBeenCalledWith(expect.objectContaining({
                image: "docker.elastic.co/elasticsearch/elasticsearch:7.17.0",
                volumes: ["shared:/usr/share/elasticsearch/data"],
                ports: ["9201:9200"]
            }));
        });

        it("only starts a container that already exists, and recreates it on restart", async () => {
            dockerService.getContainer.mockResolvedValue(container);

            await make().start(instance());

            expect(dockerService.createContainer).not.toHaveBeenCalled();
            expect(container.start).toHaveBeenCalledTimes(1);

            dockerService.getContainer.mockResolvedValue(null);

            await make().start(instance(), {restart: true});

            expect(dockerService.removeContainer).toHaveBeenCalledWith("elastic-main.ws");
            expect(dockerService.createContainer).toHaveBeenCalledTimes(1);
        });

        it("does not start a container that is running", async () => {
            dockerService.getContainer.mockResolvedValue(container);
            container.inspect.mockResolvedValue({State: {Running: true}});

            await make().start(instance());

            expect(container.start).not.toHaveBeenCalled();
        });

        it("refuses an external instance and a storage that is not a volume", async () => {
            await expect(make().start(instance({host: "es.example.com"}))).rejects.toThrow("is external");
            await expect(make().start(instance({storage: StorageType.FILESYSTEM}))).rejects.toThrow("stores its data in a volume only");
            expect(dockerService.createContainer).not.toHaveBeenCalled();
        });
    });

    describe("stop", () => {
        it("removes the container and keeps the volume", async () => {
            await make().stop(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("elastic-main.ws");
            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });
    });

    describe("destroy", () => {
        it("removes the container and the default volume", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance());

            expect(dockerService.removeContainer).toHaveBeenCalledWith("elastic-main.ws");
            expect(dockerService.rmVolume).toHaveBeenCalledWith("wocker-elastic-main");
        });

        it("does not fail when the volume was never created", async () => {
            await make().destroy(instance());

            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });

        it("keeps a custom volume", async () => {
            dockerService.hasVolume.mockResolvedValue(true);

            await make().destroy(instance({volume: "shared"}));

            expect(dockerService.rmVolume).not.toHaveBeenCalled();
            expect(console.info).toHaveBeenCalledWith("Deletion of custom volume \"shared\" skipped.");
        });

        it("does not touch an external instance", async () => {
            await make().destroy(instance({host: "es.example.com"}));

            expect(dockerService.removeContainer).not.toHaveBeenCalled();
            expect(dockerService.rmVolume).not.toHaveBeenCalled();
        });
    });

    describe("create", () => {
        it("asks for the port", async () => {
            prompts.promptConfirm.mockResolvedValue(true);
            prompts.promptInput.mockResolvedValue(9201);

            const created = await make().create({name: "main"});

            expect(created.toObject()).toEqual({
                name: "main",
                provider: "elastic",
                storage: "volume",
                containerPort: 9201,
                image: "docker.elastic.co/elasticsearch/elasticsearch:8.15.3"
            });
            expect(prompts.promptInput).toHaveBeenCalledWith(expect.objectContaining({message: "Container port:", default: 9200}));
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("does not ask for the image, the storage or the password", async () => {
            prompts.promptConfirm.mockResolvedValue(false);

            const created = await make().create({name: "main"});

            expect(created.image).toBe("docker.elastic.co/elasticsearch/elasticsearch:8.15.3");
            expect(created.password).toBeUndefined();
            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptSelect).not.toHaveBeenCalled();
        });

        it("does not ask for anything that was passed", async () => {
            const created = await make().create({
                name: "main",
                password: "pw",
                image: "docker.elastic.co/elasticsearch/elasticsearch:7.17.0",
                volume: "shared",
                containerPort: 9201
            });

            expect(prompts.promptInput).not.toHaveBeenCalled();
            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "elastic",
                password: "pw",
                image: "docker.elastic.co/elasticsearch/elasticsearch:7.17.0",
                volume: "shared",
                storage: "volume",
                containerPort: 9201
            });
        });

        it("does not ask for the port of an external instance and keeps its port", async () => {
            const created = await make().create({name: "main", host: "es.example.com", port: 9201, password: "pw"});

            expect(prompts.promptConfirm).not.toHaveBeenCalled();
            expect(created.toObject()).toEqual({
                name: "main",
                provider: "elastic",
                host: "es.example.com",
                port: 9201,
                password: "pw",
                image: "docker.elastic.co/elasticsearch/elasticsearch:8.15.3"
            });
        });

        it("accepts the name of the built-in user and does not keep it", async () => {
            const created = await make().create({name: "main", username: "elastic", password: "pw", containerPort: 9200});

            expect(created.username).toBeUndefined();
            expect(created.hasAuth).toBe(true);
        });

        it("refuses another user: only the password of the built-in one can be set through the container", async () => {
            await expect(make().create({name: "main", username: "app", password: "pw"}))
                .rejects.toThrow("Only the built-in \"elastic\" user can be set up here");
        });

        it("refuses a storage that is not a volume, and drops the root password", async () => {
            await expect(make().create({name: "main", storage: StorageType.FILESYSTEM}))
                .rejects.toThrow("stores its data in a volume only");

            const created = await make().create({name: "main", rootPassword: "root", storage: StorageType.VOLUME, containerPort: 9200});

            expect(created.toObject()).not.toHaveProperty("rootPassword");
        });
    });

    describe("upgrade", () => {
        it("changes the image, the exposed port, the volume and the password", async () => {
            const upgraded = await make().upgrade(instance(), {
                image: "docker.elastic.co/elasticsearch/elasticsearch:8.16.0",
                containerPort: 9201,
                volume: "shared",
                password: "new"
            });

            expect(upgraded.image).toBe("docker.elastic.co/elasticsearch/elasticsearch:8.16.0");
            expect(upgraded.containerPort).toBe(9201);
            expect(upgraded.volume).toBe("shared");
            expect(upgraded.password).toBe("new");
        });

        it("turns security on for an instance that had none", async () => {
            expect((await make().upgrade(instance(), {password: "pw"})).hasAuth).toBe(true);
        });

        it("keeps what was not passed", async () => {
            const upgraded = await make().upgrade(instance({password: "pw", containerPort: 9201}), {image: "elasticsearch:7"});

            expect(upgraded.password).toBe("pw");
            expect(upgraded.containerPort).toBe(9201);
        });

        it("refuses a storage that is not a volume and an invalid image", async () => {
            await expect(make().upgrade(instance(), {storage: StorageType.FILESYSTEM})).rejects.toThrow("stores its data in a volume only");
            await expect(make().upgrade(instance(), {image: "not an image"})).rejects.toThrow("Invalid image");
        });
    });

    describe("what Elasticsearch does not have", () => {
        it.each([
            ["a client", (provider: ElasticProvider) => provider.connect()],
            ["listing databases", (provider: ElasticProvider) => provider.databases(instance())],
            ["dump", (provider: ElasticProvider) => provider.dump(instance())],
            ["backup", (provider: ElasticProvider) => provider.backup(instance())],
            ["backup", (provider: ElasticProvider) => provider.deleteBackup(instance())],
            ["restore", (provider: ElasticProvider) => provider.restore(instance())]
        ])("%s is not supported", async (action, call) => {
            await expect(call(make())).rejects.toThrow(`Provider "elastic" doesn't support ${action}`);
        });
    });

    it("does not read the config of the old elastic plugin", () => {
        expect(() => make().fromLegacy({services: [{name: "search"}]})).toThrow("doesn't support migration from an old plugin");
    });
});
