import {CliTable} from "@wocker/prompts";
import {DbProvider} from "../types/DbProvider";
import {DbInstance} from "./DbInstance";


export class InstanceTable extends CliTable<InstanceTable.Row> {
    public constructor() {
        super({
            headers: [
                {name: "name", label: "Name", format: (name, row) => row.isDefault ? `${name} (default)` : name},
                {name: "provider", label: "Provider", format: (provider) => DbProvider.label(provider)},
                {name: "image", label: "Image"},
                {name: "host", label: "Host"},
                {name: "username", label: "User"},
                {name: "external", label: "External"},
                {name: "storage", label: "Storage"},
                {name: "ip", label: "IP", format: (ip) => ip || "-"}
            ]
        });
    }

    public pushInstance(instance: DbInstance, info: {isDefault: boolean; ip?: string}): this {
        return this.push({
            name: instance.name,
            provider: instance.provider,
            image: !instance.isExternal ? instance.image : undefined,
            host: instance.host || instance.containerName,
            username: instance.username,
            external: instance.isExternal,
            storage: !instance.isExternal ? instance.storage : undefined,
            ip: info.ip,
            isDefault: info.isDefault
        });
    }
}

export namespace InstanceTable {
    export type Row = {
        name: string;
        provider: DbProvider;
        image?: string;
        host: string;
        username?: string;
        external: boolean;
        storage?: string;
        ip?: string;
        isDefault: boolean;
    };
}
