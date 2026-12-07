import {DbProvider} from "../types/DbProvider";
import {MysqlFamilyInstance} from "./MysqlFamilyInstance";
import {MYSQL_IMAGE} from "../env";


export class MysqlInstance extends MysqlFamilyInstance {
    public readonly provider: DbProvider = DbProvider.MYSQL;

    public constructor(params: MysqlInstance.Params) {
        super(params);
    }

    protected get defaultImage(): string {
        return MYSQL_IMAGE;
    }

    public get auth(): string[] {
        const user = this.isExternal ? this.username : "root";

        return user ? [`-u${user}`] : [];
    }

    // The mysql clients print "Using a password on the command line interface can be insecure" to stderr
    // for -p<password>, on every call.
    public get authEnv(): string[] {
        const password = this.isExternal ? this.password : this.rootPassword;

        return password ? [`MYSQL_PWD=${password}`] : [];
    }
}

export namespace MysqlInstance {
    export type Params = MysqlFamilyInstance.Params;
}
