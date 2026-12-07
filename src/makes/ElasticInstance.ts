import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";
import {ELASTIC_IMAGE} from "../env";
import {DbInstance} from "./DbInstance";


export class ElasticInstance extends DbInstance {
    public readonly provider: DbProvider = DbProvider.ELASTIC;
    public port?: number | string;

    public constructor(params: ElasticInstance.Params) {
        super({
            ...params,
            // Not the filesystem like the other providers: the image runs as a user that can't write to
            // the directory Docker creates for a bind mount.
            storage: params.storage ?? (params.host ? undefined : StorageType.VOLUME)
        });

        this.port = params.port;
    }

    protected get defaultImage(): string {
        return ELASTIC_IMAGE;
    }

    public get hasAuth(): boolean {
        return !!this.password;
    }

    public toObject(): ElasticInstance.Params {
        return {
            ...super.toObject(),
            port: this.port
        };
    }
}

export namespace ElasticInstance {
    export type Params = DbInstance.Params & {
        port?: number | string;
    };
}
