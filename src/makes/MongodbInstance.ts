import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";
import {MONGODB_IMAGE, MONGODB_AUTH_DB} from "../env";
import {DbInstance} from "./DbInstance";


export class MongodbInstance extends DbInstance {
    public readonly provider: DbProvider = DbProvider.MONGODB;
    public port?: number | string;
    protected _configVolume?: string;

    public constructor(params: MongodbInstance.Params) {
        super({
            ...params,
            // Not the filesystem like for the other providers: the old plugin kept the data in volumes only,
            // and MongoDB does not get on with the folders that are shared with the host.
            storage: params.storage ?? (params.host ? undefined : StorageType.VOLUME)
        });

        this.port = params.port;
        this._configVolume = params.configVolume;
    }

    protected get defaultImage(): string {
        return MONGODB_IMAGE;
    }

    public get defaultConfigVolume(): string {
        return `wocker-mongodb-config-${this.name}`;
    }

    public get configVolume(): string {
        return this._configVolume || this.defaultConfigVolume;
    }

    public set configVolume(configVolume: string | undefined) {
        if(!configVolume) {
            delete this._configVolume;
            return;
        }

        this._configVolume = configVolume;
    }

    public get auth(): string[] {
        return [
            ...this.username ? ["--username", this.username] : [],
            ...this.password ? ["--password", this.password] : [],
            ...this.username ? ["--authenticationDatabase", MONGODB_AUTH_DB] : []
        ];
    }

    public pinResources(): void {
        super.pinResources();

        if(this.storage === StorageType.VOLUME) {
            this.configVolume = this.configVolume;
        }
    }

    public toObject(): MongodbInstance.Params {
        return {
            ...super.toObject(),
            port: this.port,
            configVolume: this._configVolume
        };
    }
}

export namespace MongodbInstance {
    export type Params = DbInstance.Params & {
        port?: number | string;
        configVolume?: string;
    };
}
