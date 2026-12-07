import {DbConfig} from "../makes/DbConfig";
import {DbInstance} from "../makes/DbInstance";
import {DbAdminTool} from "./DbAdminTool";
import {DbProvider} from "./DbProvider";
import {StorageType} from "./StorageType";


export abstract class DbProviderContract<I extends DbInstance = DbInstance> {
    public abstract readonly type: DbProvider;
    /** Name of the old single-database plugin whose config this provider can migrate, if there was one */
    public readonly legacyPlugin?: string;
    public readonly adminTool?: DbAdminTool;
    /** Where the old plugin kept its backups, relative to the data dir. Laid out as <instance>/... */
    public readonly legacyBackups?: string;

    public abstract make(params: DbInstance.Params): I;
    public abstract create(params: DbProviderContract.CreateParams): Promise<I>;
    public abstract upgrade(instance: I, params: DbProviderContract.UpgradeParams): Promise<I>;
    public abstract start(instance: I, options?: DbProviderContract.StartOptions): Promise<void>;
    public abstract stop(instance: I): Promise<void>;
    /** Removes the container and the stored data. The config entry is removed by the caller */
    public abstract destroy(instance: I): Promise<void>;
    public abstract connect(instance: I, options?: DbProviderContract.ConnectOptions): Promise<void>;

    /** Turns the config of the old plugin into instances of this provider, without touching the old config */
    public fromLegacy(_config: unknown): DbProviderContract.Legacy {
        return this.unsupported("migration from an old plugin");
    }

    public async databases(_instance: I): Promise<string[]> {
        return this.unsupported("listing databases");
    }

    public async dump(_instance: I, _options?: DbProviderContract.DumpOptions): Promise<void> {
        return this.unsupported("dump");
    }

    public async backup(_instance: I, _options?: DbProviderContract.BackupOptions): Promise<void> {
        return this.unsupported("backup");
    }

    public async deleteBackup(_instance: I, _options?: DbProviderContract.DeleteBackupOptions): Promise<void> {
        return this.unsupported("backup");
    }

    public async restore(_instance: I, _options?: DbProviderContract.RestoreOptions): Promise<void> {
        return this.unsupported("restore");
    }

    /** How the admin tool connects to the instance. Only called when adminTool is set */
    public adminServer(_instance: I): DbProviderContract.AdminServer {
        return this.unsupported("an admin tool");
    }

    protected unsupported(action: string): never {
        throw new Error(`Provider "${this.type}" doesn't support ${action}`);
    }
}

export namespace DbProviderContract {
    export type CreateParams = {
        name: string;
        host?: string;
        port?: number | string;
        username?: string;
        password?: string;
        rootPassword?: string;
        storage?: StorageType;
        image?: string;
        volume?: string;
        containerPort?: number;
    };

    export type UpgradeParams = {
        storage?: StorageType;
        image?: string;
        volume?: string;
        containerPort?: number;
        /** Only for the providers whose password is a setting of the container, not a user inside the database */
        password?: string;
    };

    export type StartOptions = {
        restart?: boolean;
    };

    export type ConnectOptions = {
        database?: string;
    };

    export type DumpOptions = {
        database?: string;
    };

    export type BackupOptions = {
        database?: string;
        filename?: string;
    };

    export type DeleteBackupOptions = {
        database?: string;
        filename?: string;
        yes?: boolean;
    };

    export type RestoreOptions = {
        database?: string;
        filename?: string;
    };

    export type AdminServer = {
        name: string;
        host: string;
        port?: number | string;
        username?: string;
        password?: string;
        /** Name of the container the server runs in, for a local instance. An external one has none */
        container?: string;
    };

    export type Legacy = {
        instances: DbInstance[];
        /** The default instance of the old plugin, when it is one of the instances */
        default?: string;
        /** Settings of the admin tool of the old plugin, when its config had them */
        admin?: DbConfig.AdminSettings;
    };
}
