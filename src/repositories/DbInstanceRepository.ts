import {Injectable} from "@wocker/core";
import {DbConfig} from "../makes/DbConfig";
import {DbInstance} from "../makes/DbInstance";
import {DbConfigService} from "../services/DbConfigService";
import {DbProviderRegistry} from "../services/DbProviderRegistry";
import {DbProvider} from "../types/DbProvider";


@Injectable()
export class DbInstanceRepository {
    public constructor(
        protected readonly configService: DbConfigService,
        protected readonly registry: DbProviderRegistry
    ) {}

    public get config(): DbConfig {
        return this.configService.config;
    }

    public has(name: string): boolean {
        return this.config.instances.some((instance) => instance.name === name);
    }

    public get(name: string): DbInstance | undefined {
        return this.list({name})[0];
    }

    public list(params: Partial<DbInstanceRepository.ListParams> = {}): DbInstance[] {
        const {
            name,
            provider
        } = params;

        return this.config.instances
            .filter((instance) => {
                if(name && instance.name !== name) {
                    return false;
                }

                return !provider || instance.provider === provider;
            })
            .map((params) => {
                if(!this.registry.has(params.provider)) {
                    throw new Error(`Instance "${params.name}" uses an unknown database provider "${params.provider}"`);
                }

                return this.registry.get(params.provider).make(params);
            });
    }

    public save(instance: DbInstance): void {
        const data = instance.toObject(),
              existing = this.config.instances.find((item) => item.name === instance.name);

        if(existing && existing.provider !== instance.provider) {
            throw new Error(`Instance "${instance.name}" already exists (${DbProvider.label(existing.provider)})`);
        }

        // Items read from the config are detached copies, so changes only persist by replacing the whole array.
        this.config.instances = existing
            ? this.config.instances.map((item) => item.name === instance.name ? data : item)
            : this.config.instances.concat(data);

        if(!this.getDefault()) {
            this.config.default = instance.name;
        }

        this.config.save();
    }

    /**
     * Adds the instances that don't exist yet and makes the given one the default if there is no default yet.
     * Unlike save() it never makes an imported instance the default on its own.
     */
    public import(instances: DbInstance[], defaultName?: string): void {
        const fresh = instances.filter((instance) => !this.has(instance.name));

        if(fresh.length > 0) {
            this.config.instances = this.config.instances.concat(fresh.map((instance) => instance.toObject()));
        }

        if(defaultName && !this.getDefault()) {
            this.config.default = defaultName;
        }

        this.config.save();
    }

    public remove(instance: DbInstance): void {
        this.config.instances = this.config.instances.filter((item) => item.name !== instance.name);

        if(this.isDefault(instance)) {
            this.config.default = undefined;
        }

        this.config.save();
    }

    /** The default instance, unless the name in the config is of an instance that is gone */
    public getDefault(): DbInstance | undefined {
        const name = this.config.default;

        return name ? this.get(name) : undefined;
    }

    public isDefault(instance: DbInstance): boolean {
        return this.config.default === instance.name;
    }

    public setDefault(name: string): void {
        this.config.default = name;
        this.config.save();
    }
}

export namespace DbInstanceRepository {
    export type ListParams = {
        name: string;
        provider: DbProvider;
    };
}
