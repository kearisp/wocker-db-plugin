import {DbProvider} from "../types/DbProvider";
import {MysqlFamilyInstance} from "./MysqlFamilyInstance";
import {MARIADB_IMAGE} from "../env";


export class MariadbInstance extends MysqlFamilyInstance {
    public readonly provider: DbProvider = DbProvider.MARIADB;
    public passwordHash?: string;

    public constructor(params: MariadbInstance.Params) {
        super(params);

        this.passwordHash = params.passwordHash;
    }

    protected get defaultImage(): string {
        return MARIADB_IMAGE;
    }

    public get auth(): string[] {
        const cmd: string[] = [];

        if(!this.host) {
            cmd.push("-uroot");

            if(this.rootPassword) {
                cmd.push(`-p${this.rootPassword}`);
            }
        }
        else {
            if(this.username) {
                cmd.push(`-u${this.username}`);
            }

            if(this.password) {
                cmd.push(`-p${this.password}`);
            }
        }

        return cmd;
    }

    public toObject(): MariadbInstance.Params {
        return {
            ...super.toObject(),
            passwordHash: this.passwordHash
        };
    }
}

export namespace MariadbInstance {
    export type Params = MysqlFamilyInstance.Params & {
        passwordHash?: string;
    };
}
