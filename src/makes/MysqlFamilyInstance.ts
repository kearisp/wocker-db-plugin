import type {EnvConfig} from "@wocker/core";
import {DbInstance} from "./DbInstance";


export abstract class MysqlFamilyInstance extends DbInstance {
    public rootPassword?: string;
    public env?: EnvConfig;

    protected constructor(params: MysqlFamilyInstance.Params) {
        super(params);

        const {
            rootPassword,
            password,
            env
        } = params;

        this.rootPassword = rootPassword || password;
        this.env = env;
    }

    public abstract get auth(): string[];

    public get authEnv(): string[] {
        return [];
    }

    public toObject(): MysqlFamilyInstance.Params {
        return {
            ...super.toObject(),
            rootPassword: this.rootPassword,
            env: this.env
        };
    }
}

export namespace MysqlFamilyInstance {
    export type Params = DbInstance.Params & {
        rootPassword?: string;
        env?: EnvConfig;
    };
}
