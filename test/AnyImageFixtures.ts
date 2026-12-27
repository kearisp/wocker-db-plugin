import {FileSystem} from "@wocker/core";
import {Fixtures} from "@wocker/docker-mock-module";
import {Readable} from "stream";


/** Has every image, so that the tests need no recorded pull of each database and admin tool. */
export class AnyImageFixtures extends Fixtures {
    public constructor() {
        super(new FileSystem("/"));
    }

    public hasPull(): boolean {
        return true;
    }

    public pull(): Readable {
        return Readable.from([]);
    }

    public imageInspect(_version: string, image: string, tag: string): any {
        return {
            Id: `sha256:${image}:${tag}`,
            RepoTags: [`${image}:${tag}`],
            Created: "2026-01-01T00:00:00Z",
            Labels: {},
            Config: {
                Cmd: ["sh"],
                Labels: {}
            }
        };
    }
}
