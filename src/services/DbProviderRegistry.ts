import {Injectable} from "@wocker/core";
import {ElasticProvider} from "../providers/ElasticProvider";
import {MariadbProvider} from "../providers/MariadbProvider";
import {MemcachedProvider} from "../providers/MemcachedProvider";
import {MongodbProvider} from "../providers/MongodbProvider";
import {MysqlProvider} from "../providers/MysqlProvider";
import {PgsqlProvider} from "../providers/PgsqlProvider";
import {RedisProvider} from "../providers/RedisProvider";
import {DbProviderContract} from "../types/DbProviderContract";


@Injectable()
export class DbProviderRegistry {
    protected readonly providers: Map<string, DbProviderContract>;

    public constructor(
        mariadbProvider: MariadbProvider,
        mysqlProvider: MysqlProvider,
        pgsqlProvider: PgsqlProvider,
        redisProvider: RedisProvider,
        elasticProvider: ElasticProvider,
        memcachedProvider: MemcachedProvider,
        mongodbProvider: MongodbProvider
    ) {
        this.providers = new Map<string, DbProviderContract>([
            [mariadbProvider.type, mariadbProvider],
            [mysqlProvider.type, mysqlProvider],
            [pgsqlProvider.type, pgsqlProvider],
            [redisProvider.type, redisProvider],
            [elasticProvider.type, elasticProvider],
            [memcachedProvider.type, memcachedProvider],
            [mongodbProvider.type, mongodbProvider]
        ]);
    }

    public has(type: string): boolean {
        return this.providers.has(type);
    }

    public get(type: string): DbProviderContract {
        const provider = this.providers.get(type);

        if(!provider) {
            throw new Error(`Database provider "${type}" not found`);
        }

        return provider;
    }

    public all(): DbProviderContract[] {
        return Array.from(this.providers.values());
    }
}
