import {DbProvider} from "../types/DbProvider";
import {MEMCACHED_IMAGE} from "../env";
import {DbInstance} from "./DbInstance";


export class MemcachedInstance extends DbInstance {
    public readonly provider: DbProvider = DbProvider.MEMCACHED;

    public constructor(params: DbInstance.Params) {
        super({
            ...params,
            volume: undefined
        });

        // Memcached keeps everything in memory. The base class would put a local instance on the filesystem.
        this.storage = undefined;
    }

    protected get defaultImage(): string {
        return MEMCACHED_IMAGE;
    }
}
