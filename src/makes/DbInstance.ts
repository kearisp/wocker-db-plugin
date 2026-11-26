import {Image} from "@wocker/helpers";
import {DbProvider} from "../types/DbProvider";
import {StorageType} from "../types/StorageType";


export abstract class DbInstance {
    public abstract readonly provider: DbProvider;
    public name: string;
    public host?: string;
    public username?: string;
    public password?: string;
    public storage?: StorageType;
    public containerPort?: number;
    protected _containerName?: string;
    protected _image?: string;
    protected _volume?: string;

    protected constructor(params: DbInstance.Params) {
        const {
            name,
            containerName,
            host,
            username,
            password,
            storage,
            volume,
            image,
            containerPort
        } = params;

        this.name = name;
        this._containerName = containerName;
        this.host = host;
        this.username = username;
        this.password = password;
        this.storage = storage;
        this._volume = volume;
        this._image = image;
        this.containerPort = containerPort;

        if(!host && !storage) {
            this.storage = StorageType.FILESYSTEM;
        }
    }

    protected abstract get defaultImage(): string;

    public get isExternal(): boolean {
        return !!this.host;
    }

    // These names are what the old per-database plugins used, so containers and data stay where they were.
    public get defaultContainerName(): string {
        return `${this.provider}-${this.name}.ws`;
    }

    public get defaultVolume(): string {
        return `wocker-${this.provider}-${this.name}`;
    }

    public get containerName(): string {
        return this._containerName || this.defaultContainerName;
    }

    public set containerName(containerName: string | undefined) {
        if(!containerName) {
            delete this._containerName;
            return;
        }

        this._containerName = containerName;
    }

    /**
     * The directory of the data of an instance on the filesystem, in the directory of its provider.
     * The volume setting names it, as it names the Docker volume for the volume storage.
     */
    public get dataDir(): string {
        return this._volume || this.name;
    }

    /**
     * Writes down the names of the container and of what holds the data (the volume, or the directory of it on
     * the filesystem), which an instance otherwise takes from its own name. Call it before the instance is
     * renamed, and it keeps what it has.
     */
    public pinResources(): void {
        this.containerName = this.containerName;

        if(this.storage === StorageType.VOLUME) {
            this.volume = this.volume;
        }

        if(this.storage === StorageType.FILESYSTEM) {
            this.volume = this.dataDir;
        }
    }

    public get image(): string {
        return this._image || this.defaultImage;
    }

    public set image(image: string | undefined) {
        if(!image) {
            delete this._image;
            return;
        }

        if(!Image.isValid(image)) {
            throw new Error(`Invalid image ${image}`);
        }

        this._image = image;
    }

    public get volume(): string {
        return this._volume || this.defaultVolume;
    }

    public set volume(volume: string | undefined) {
        if(!volume) {
            delete this._volume;
            return;
        }

        this._volume = volume;
    }

    public get labels() {
        return {
            "wocker.db.name": this.name,
            "wocker.db.provider": this.provider
        };
    }

    public toObject(): DbInstance.Params {
        return {
            name: this.name,
            containerName: this._containerName,
            provider: this.provider,
            host: this.host,
            username: this.username,
            password: this.password,
            storage: this.storage,
            volume: this._volume,
            image: this.image,
            containerPort: this.containerPort
        };
    }
}

export namespace DbInstance {
    export type Params = {
        name: string;
        /** Only when it is not the one the instance would get from its name */
        containerName?: string;
        provider: DbProvider;
        host?: string;
        username?: string;
        password?: string;
        storage?: StorageType;
        /** The Docker volume, or the directory of the data on the filesystem storage */
        volume?: string;
        image?: string;
        containerPort?: number;
    };
}
