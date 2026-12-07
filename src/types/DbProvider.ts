export enum DbProviderEnum {
    MARIADB = "mariadb",
    MYSQL = "mysql",
    PGSQL = "pgsql",
    REDIS = "redis",
    ELASTIC = "elastic",
    MEMCACHED = "memcached",
    MONGODB = "mongodb"
}

export type DbProvider = DbProviderEnum;

export const DbProvider = Object.assign({}, DbProviderEnum, {
    label: (provider: DbProvider): string => {
        switch(provider) {
            case DbProvider.MARIADB:
                return "MariaDB";

            case DbProvider.MYSQL:
                return "MySQL";

            case DbProvider.PGSQL:
                return "PostgreSQL";

            case DbProvider.REDIS:
                return "Redis";

            case DbProvider.ELASTIC:
                return "Elasticsearch";

            case DbProvider.MEMCACHED:
                return "Memcached";

            case DbProvider.MONGODB:
                return "MongoDB";

            default:
                return provider;
        }
    },
    options: () => DbProvider.values().map((provider) => {
        return {
            label: DbProvider.label(provider),
            value: provider
        };
    }),
    values: (): DbProvider[] => Object.values(DbProviderEnum),
    isValid: (provider: unknown): provider is DbProvider => {
        return DbProvider.values().includes(provider as DbProvider);
    }
});
