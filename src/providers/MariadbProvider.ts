import {EnvConfig, Injectable} from "@wocker/core";
import {Image} from "@wocker/helpers";
import {MariadbInstance} from "../makes/MariadbInstance";
import {MysqlFamilyInstance} from "../makes/MysqlFamilyInstance";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {MysqlFamilyProvider} from "./MysqlFamilyProvider";
import {MARIADB_LEGACY_BACKUPS, MARIADB_LEGACY_ADMIN_HOSTNAME} from "../env";


@Injectable()
export class MariadbProvider extends MysqlFamilyProvider<MariadbInstance> {
    public readonly type: DbProvider = DbProvider.MARIADB;
    public readonly legacyPlugin: string = "mariadb";
    public readonly legacyBackups: string = MARIADB_LEGACY_BACKUPS;

    protected readonly client: string = "mariadb";
    protected readonly dumpClient: string = "mariadb-dump";

    protected makeInstance(params: MysqlFamilyInstance.Params): MariadbInstance {
        return new MariadbInstance(params);
    }

    protected containerEnv(instance: MariadbInstance): Record<string, string> {
        return {
            ...instance.username ? {
                MARIADB_USER: instance.username
            } : {},
            ...instance.password ? {
                MARIADB_PASSWORD: instance.password
            } : {},
            ...instance.passwordHash ? {
                MARIADB_ROOT_PASSWORD_HASH: instance.passwordHash
            } : {},
            ...instance.rootPassword ? {
                MARIADB_ROOT_PASSWORD: instance.rootPassword
            } : {}
        };
    }

    public fromLegacy(config: unknown): DbProviderContract.Legacy {
        const {
            default: defaultName,
            enableAdmin,
            adminHostname,
            admin = enableAdmin !== undefined || adminHostname ? {
                enabled: enableAdmin,
                hostname: adminHostname
            } : undefined,
            services = []
        } = (config || {}) as MariadbProvider.LegacyConfig;

        const instances = services.map((service) => this.fromLegacyService(service));

        return {
            instances,
            ...defaultName && instances.some((instance) => instance.name === defaultName) ? {
                default: defaultName
            } : {},
            ...admin ? {
                admin: {
                    enabled: admin.enabled ?? false,
                    // The old plugin named its admin container after this hostname
                    hostname: admin.hostname ?? MARIADB_LEGACY_ADMIN_HOSTNAME
                }
            } : {}
        };
    }

    protected fromLegacyService(service: MariadbProvider.LegacyService): MariadbInstance {
        const {
            user,
            imageName,
            imageVersion,
            ...rest
        } = service;

        return new MariadbInstance({
            ...rest,
            provider: this.type,
            username: rest.username || user,
            // The old plugin resolved a missing image to "mariadb:latest" the same way
            image: rest.image || new Image(imageName || "mariadb", imageVersion || "latest").toString()
        });
    }
}

export namespace MariadbProvider {
    export type LegacyService = {
        name: string;
        host?: string;
        user?: string;
        username?: string;
        password?: string;
        passwordHash?: string;
        rootPassword?: string;
        storage?: StorageType;
        volume?: string;
        image?: string;
        imageName?: string;
        imageVersion?: string;
        env?: EnvConfig;
        containerPort?: number;
    };

    export type LegacyConfig = {
        default?: string;
        enableAdmin?: boolean;
        adminHostname?: string;
        admin?: {
            enabled?: boolean;
            hostname?: string;
        };
        services?: LegacyService[];
    };
}
