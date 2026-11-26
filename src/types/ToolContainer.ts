import type {DockerService} from "@wocker/core";


export type ToolContainer = NonNullable<Awaited<ReturnType<DockerService["getContainer"]>>>;
