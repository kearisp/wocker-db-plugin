import {jest} from "@jest/globals";
import {
    ApplicationContext,
    DockerService,
    InjectionToken,
    FILE_SYSTEM_DRIVER_KEY,
    MODULE_METADATA,
    PLUGIN_DIR_KEY,
    STDERR_KEY,
    STDOUT_KEY,
    WOCKER_DATA_DIR_KEY
} from "@wocker/core";
import DockerMockModule, {ContainerService, ModemMock, ModemService} from "@wocker/docker-mock-module";
import {Test} from "@wocker/testing";
import {vol} from "memfs";
import Path from "path";
import DbPlugin from "../src";
import {AnyImageFixtures} from "./AnyImageFixtures";


type Spy = jest.Mock<(...args: any[]) => Promise<any>>;

/** The providers of the plugin in a real DI container, over a Docker that only exists in memory. */
export class DbTestContext {
    public readonly containers: ModemMock["containers"];
    public readonly exec: ModemMock["exec"];
    public readonly dockerService: Record<DbTestContext.DockerMethod, Spy>;
    protected readonly output: Record<string, string> = {};

    protected constructor(
        protected readonly context: ApplicationContext,
        public readonly proxyService: {start: Spy}
    ) {
        const dockerService = context.get(DockerService),
              modem = context.get(ModemService).modem as ModemMock,
              spy = (method: DbTestContext.DockerMethod): Spy => jest.spyOn(dockerService as any, method) as any;

        this.containers = modem.containers;
        this.exec = modem.exec;
        this.dockerService = {
            attachStream: spy("attachStream").mockResolvedValue(undefined),
            createContainer: spy("createContainer"),
            exec: spy("exec").mockResolvedValue(null),
            getContainer: spy("getContainer"),
            listContainer: spy("listContainer"),
            pullImage: spy("pullImage"),
            removeContainer: spy("removeContainer"),
            createVolume: spy("createVolume"),
            hasVolume: spy("hasVolume"),
            rmVolume: spy("rmVolume")
        };

        for(const key of [STDOUT_KEY, STDERR_KEY]) {
            this.output[key] = "";

            context.get(key).on("data", (chunk: Buffer) => {
                this.output[key] += chunk.toString();
            });
        }
    }

    public get stdout(): string {
        return this.output[STDOUT_KEY];
    }

    public get stderr(): string {
        return this.output[STDERR_KEY];
    }

    public get<T>(token: InjectionToken<T>): T {
        return this.context.get(token);
    }

    public async cli(args: string[]) {
        return this.context.run(["node", "ws", ...args]);
    }

    public async run(...names: string[]): Promise<void> {
        for(const name of names) {
            const container = await this.create(name);

            await container.start();
        }
    }

    /** Goes past the spies of dockerService, so that they only see what the plugin does. */
    public async create(name: string, params: object = {}) {
        return this.get(ContainerService).create({
            image: "test:latest",
            ...params,
            name
        });
    }

    public async createVolumes(...names: string[]): Promise<void> {
        for(const name of names) {
            await this.get(ModemService).docker.createVolume({Name: name});
        }
    }

    public async volumes(): Promise<string[]> {
        const {Volumes} = await this.get(ModemService).docker.listVolumes();

        return Volumes.map(({Name}: {Name: string}) => Name).sort();
    }

    public async container(name: string) {
        return this.get(ContainerService).get(name);
    }

    public async status(name: string): Promise<string | undefined> {
        const container = await this.container(name);

        return container ? (await container.inspect()).State.Status : undefined;
    }

    public static async build(options: DbTestContext.Options): Promise<DbTestContext> {
        const {
            dir,
            pluginDir = Path.join(dir, "plugins", "db"),
            asPlugin = false,
            overrides = []
        } = options;

        const proxyService = {
            start: jest.fn<() => Promise<any>>().mockResolvedValue(undefined)
        };

        const pluginDirProvider = {
            provide: PLUGIN_DIR_KEY,
            useValue: pluginDir
        };

        const builder = Test
            .createTestingModule({
                imports: [
                    DockerMockModule.withFixtures(new AnyImageFixtures()),
                    ...asPlugin ? [{module: DbPlugin, providers: [pluginDirProvider]}] : []
                ],
                providers: [
                    ...asPlugin ? [] : [
                        ...Reflect.getMetadata(MODULE_METADATA.PROVIDERS, DbPlugin),
                        pluginDirProvider
                    ],
                    {
                        provide: "PROXY_SERVICE",
                        useValue: proxyService
                    }
                ],
                exports: [DockerService, "PROXY_SERVICE"]
            })
            .overrideProvider(FILE_SYSTEM_DRIVER_KEY).useValue(vol)
            .overrideProvider(WOCKER_DATA_DIR_KEY).useValue(dir);

        for(const [token, value] of overrides) {
            builder.overrideProvider(token).useValue(value);
        }

        return new DbTestContext(await builder.build(), proxyService);
    }
}

export namespace DbTestContext {
    export type DockerMethod = "attachStream"
        | "createContainer"
        | "createVolume"
        | "exec"
        | "getContainer"
        | "hasVolume"
        | "listContainer"
        | "pullImage"
        | "removeContainer"
        | "rmVolume";

    export type Options = {
        dir: string;
        pluginDir?: string;
        /** Loads the plugin as a module of its own, as ws does: its commands work, its inner providers can't be got. */
        asPlugin?: boolean;
        overrides?: Array<[InjectionToken, unknown]>;
    };
}
