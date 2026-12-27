import {Plugin, PluginConfigService, OnPluginUninstall} from "@wocker/core";
import {DbController} from "./controllers/DbController";
import {ElasticProvider} from "./providers/ElasticProvider";
import {MariadbProvider} from "./providers/MariadbProvider";
import {MemcachedProvider} from "./providers/MemcachedProvider";
import {MongodbProvider} from "./providers/MongodbProvider";
import {MysqlProvider} from "./providers/MysqlProvider";
import {PgsqlProvider} from "./providers/PgsqlProvider";
import {RedisProvider} from "./providers/RedisProvider";
import {DbInstanceRepository} from "./repositories/DbInstanceRepository";
import {AdminServerService} from "./services/AdminServerService";
import {BackupService} from "./services/BackupService";
import {DbAdminRegistry} from "./services/DbAdminRegistry";
import {DbConfigService} from "./services/DbConfigService";
import {DbProviderRegistry} from "./services/DbProviderRegistry";
import {DbService} from "./services/DbService";
import {KibanaService} from "./services/KibanaService";
import {MigrationService} from "./services/MigrationService";
import {MongoExpressService} from "./services/MongoExpressService";
import {PgAdminService} from "./services/PgAdminService";
import {PhpMyAdminService} from "./services/PhpMyAdminService";
import {RedisCommanderService} from "./services/RedisCommanderService";


@Plugin({
    name: "db",
    controllers: [DbController],
    providers: [
        PluginConfigService,
        DbConfigService,
        BackupService,
        MariadbProvider,
        MysqlProvider,
        PgsqlProvider,
        RedisProvider,
        ElasticProvider,
        MemcachedProvider,
        MongodbProvider,
        DbProviderRegistry,
        DbInstanceRepository,
        AdminServerService,
        PhpMyAdminService,
        PgAdminService,
        RedisCommanderService,
        KibanaService,
        MongoExpressService,
        DbAdminRegistry,
        DbService,
        MigrationService
    ],
    exports: [
        DbService
    ]
})
export default class DbPlugin implements OnPluginUninstall {
    public constructor(
        protected readonly dbService: DbService
    ) {}

    public async onPluginUninstall(): Promise<void> {
        await this.dbService.uninstall();
    }
}
