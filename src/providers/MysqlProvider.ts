import {Injectable} from "@wocker/core";
import {MysqlFamilyInstance} from "../makes/MysqlFamilyInstance";
import {MysqlInstance} from "../makes/MysqlInstance";
import {DbProvider} from "../types/DbProvider";
import {MysqlFamilyProvider} from "./MysqlFamilyProvider";


/** There was no separate MySQL plugin, so there is nothing to migrate for this provider. */
@Injectable()
export class MysqlProvider extends MysqlFamilyProvider<MysqlInstance> {
    public readonly type: DbProvider = DbProvider.MYSQL;

    protected readonly client: string = "mysql";
    protected readonly dumpClient: string = "mysqldump";

    protected makeInstance(params: MysqlFamilyInstance.Params): MysqlInstance {
        return new MysqlInstance(params);
    }

    protected containerEnv(instance: MysqlInstance): Record<string, string> {
        return {
            // The image refuses to create the root user as a regular one.
            ...instance.username && instance.username !== "root" ? {
                MYSQL_USER: instance.username
            } : {},
            ...instance.password && instance.username !== "root" ? {
                MYSQL_PASSWORD: instance.password
            } : {},
            ...instance.rootPassword ? {
                MYSQL_ROOT_PASSWORD: instance.rootPassword
            } : {}
        };
    }
}
