import {FileSystem, JsonEditor} from "@wocker/core";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbInstance} from "./DbInstance";
import {CONFIG_FILE} from "../env";


export abstract class DbConfig extends JsonEditor<DbConfig.Params> {
    protected constructor(content: string) {
        super(content, {
            "": ["default", "admin", "instances"]
        });
    }

    public get default(): string | undefined {
        return this.get(["default"]);
    }

    public set default(name: string | undefined) {
        if(!name) {
            this.unset(["default"]);
            return;
        }

        this.set(["default"], name);
    }

    public get instances(): DbInstance.Params[] {
        return this.createProxy(["instances"], {
            isArray: true
        });
    }

    public set instances(instances: DbInstance.Params[] | undefined) {
        this.set(["instances"], instances);
    }

    public getAdmin(tool: DbAdminTool): DbConfig.AdminSettings {
        return this.getSection("admin", tool);
    }

    public setAdmin(tool: DbAdminTool, settings: DbConfig.AdminSettings): void {
        this.setSection("admin", tool, settings);
    }

    protected getSection(section: string, key: string): any {
        const value = this.get([section, key]);

        // Values read from the editor are live views, so hand out a plain copy.
        return value ? JSON.parse(JSON.stringify(value)) : {};
    }

    protected setSection(section: string, key: string, value: unknown): void {
        // The key order is only applied when a top-level key is created, not when it appears as part of a deeper path.
        if(this.get([section]) === undefined) {
            this.set([section], {[key]: value});
            return;
        }

        this.set([section, key], value);
    }

    public abstract save(): void;

    public static make(fs: FileSystem, configPath = CONFIG_FILE): DbConfig {
        const content = fs.exists(configPath)
            ? fs.readFile(configPath)
            : "{}";

        return new class extends this {
            public save(): void {
                if(!fs.exists()) {
                    fs.mkdir("", {
                        recursive: true
                    });
                }

                fs.writeFile(configPath, this.toString());
            }
        }(content.toString());
    }
}

export namespace DbConfig {
    export type AdminSettings = {
        enabled?: boolean;
        hostname?: string;
        /** Credentials of the admin tool itself, for the tools that have a login (pgAdmin) */
        email?: string;
        password?: string;
        skipPassword?: boolean;
    };

    export type Params = {
        default?: string;
        admin?: {
            [tool: string]: AdminSettings;
        };
        instances?: DbInstance.Params[];
    };
}
