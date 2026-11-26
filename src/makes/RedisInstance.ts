import {DbProvider} from "../types/DbProvider";
import {REDIS_IMAGE} from "../env";
import {DbInstance} from "./DbInstance";


export class RedisInstance extends DbInstance {
    public readonly provider: DbProvider = DbProvider.REDIS;
    public port?: number | string;

    public constructor(params: RedisInstance.Params) {
        super(params);

        this.port = params.port;
    }

    protected get defaultImage(): string {
        return REDIS_IMAGE;
    }

    // As an argument (-a) the password makes redis-cli print a warning, so it goes in the environment.
    public get authEnv(): string[] {
        return this.password ? [`REDISCLI_AUTH=${this.password}`] : [];
    }

    public toObject(): RedisInstance.Params {
        return {
            ...super.toObject(),
            port: this.port
        };
    }
}

export namespace RedisInstance {
    export type Params = DbInstance.Params & {
        port?: number | string;
    };
}
