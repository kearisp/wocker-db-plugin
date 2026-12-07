import {Image} from "@wocker/helpers";
import {DbProvider} from "../types/DbProvider";
import {DbInstance} from "./DbInstance";
import {
    PGSQL_IMAGE,
    PGSQL_DATA_PATH,
    PGSQL_DATA_PATH_FROM_18,
    PGSQL_NEW_DATA_PATH_MAJOR
} from "../env";


export class PgsqlInstance extends DbInstance {
    public readonly provider: DbProvider = DbProvider.PGSQL;
    public port?: number | string;

    public constructor(params: PgsqlInstance.Params) {
        super(params);

        this.port = params.port;
    }

    protected get defaultImage(): string {
        return PGSQL_IMAGE;
    }

    public get auth(): string[] {
        const cmd: string[] = [];

        if(this.username) {
            cmd.push("-U", this.username);
        }

        if(this.isExternal) {
            if(this.host) {
                cmd.push("--host", this.host);
            }

            if(this.port) {
                cmd.push("--port", `${this.port}`);
            }
        }

        return cmd;
    }

    public get authEnv(): string[] {
        return this.password ? [`PGPASSWORD=${this.password}`] : [];
    }

    // Postgres 18 images keep the data in a versioned directory below /var/lib/postgresql.
    public get dataPath(): string {
        const {tag} = Image.parse(this.image),
              match = tag ? tag.match(/^(\d+)/) : null;

        if(match && parseInt(match[1], 10) >= PGSQL_NEW_DATA_PATH_MAJOR) {
            return PGSQL_DATA_PATH_FROM_18;
        }

        return PGSQL_DATA_PATH;
    }

    public toObject(): PgsqlInstance.Params {
        return {
            ...super.toObject(),
            port: this.port
        };
    }
}

export namespace PgsqlInstance {
    export type Params = DbInstance.Params & {
        port?: number | string;
    };
}
