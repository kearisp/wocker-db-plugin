import {DbAdminTool} from "../types/DbAdminTool";


/** A tool does not know its providers: they declare it in `adminTool`. */
export abstract class DbAdminService {
    public abstract readonly tool: DbAdminTool;

    public abstract configure(params: DbAdminService.ConfigureParams): Promise<void>;
    public abstract start(): Promise<void>;
    public abstract stop(): Promise<void>;
}

export namespace DbAdminService {
    export type ConfigureParams = {
        hostname?: string;
        enable?: boolean;
        disable?: boolean;
        login?: string;
        password?: string;
        skipPassword?: boolean;
    };
}
