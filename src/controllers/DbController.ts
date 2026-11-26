import {
    Controller,
    Command,
    Completion,
    Description,
    Option,
    Param
} from "@wocker/core";
import {DbService} from "../services/DbService";
import {MigrationService} from "../services/MigrationService";
import {StorageType} from "../types/StorageType";


@Controller()
@Description("Database commands")
export class DbController {
    public constructor(
        protected readonly dbService: DbService,
        protected readonly migrationService: MigrationService
    ) {}

    @Command("db [instance]")
    @Description("Opens the database client of an instance")
    public async connect(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("database", "d")
        @Description("Database to connect to")
        database?: string
    ): Promise<void> {
        await this.dbService.connect(instance, provider, {database});
    }

    @Command("db:admin [tool]")
    @Description("Configures an admin tool (phpMyAdmin, pgAdmin, Redis Commander, Kibana, mongo-express) that shows the instances of all providers it serves")
    public async admin(
        @Param("tool")
        @Description("Admin tool: phpmyadmin, pgadmin, redis-commander, kibana or mongo-express")
        tool?: string,
        @Option("enable")
        @Description("Enable the admin tool")
        enable?: boolean,
        @Option("disable")
        @Description("Disable the admin tool")
        disable?: boolean,
        @Option("login")
        @Description("Login of the admin tool, for the tools that have one (pgAdmin)")
        login?: string,
        @Option("password")
        @Description("Password of the admin tool, for the tools that have one (pgAdmin)")
        password?: string,
        @Option("hostname")
        @Description("Hostname of the admin tool. Kibana and mongo-express run a container for every instance, {name} in it is the name of the instance")
        hostname?: string,
        @Option("skip-password")
        @Description("Don't ask for the passwords of the servers in the admin tool (pgAdmin)")
        skipPassword?: boolean
    ): Promise<void> {
        await this.dbService.admin({
            tool,
            enable,
            disable,
            login,
            password,
            hostname,
            skipPassword
        });
    }

    @Command("db:create [instance]")
    @Description("Creates a database instance with configurable credentials, host and storage options")
    public async create(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider")
        provider?: string,
        @Option("username", "u")
        @Description("User name")
        username?: string,
        @Option("password")
        @Description("Password")
        password?: string,
        @Option("root-password")
        @Description("Root password, for providers that have one")
        rootPassword?: string,
        @Option("host", "h")
        @Description("External host")
        host?: string,
        @Option("port")
        @Description("Port of the external host, for the providers that need it")
        port?: number,
        @Option("storage", "s")
        @Description("Storage type")
        storage?: StorageType,
        @Option("image", "i")
        @Description("The image name to start the instance with")
        image?: string,
        @Option("volume", "v")
        @Description("Volume name")
        volume?: string,
        @Option("container-port")
        @Description("Port on which the database container will be accessible on the host")
        containerPort?: number
    ): Promise<string> {
        return this.dbService.create({
            name: instance,
            provider,
            username,
            password,
            rootPassword,
            host,
            port,
            storage,
            image,
            volume,
            containerPort
        });
    }

    @Command("db:upgrade [instance]")
    @Description("Changes the image, storage or exposed port of an instance")
    public async upgrade(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("storage", "s")
        @Description("Storage type")
        storage?: StorageType,
        @Option("volume", "v")
        @Description("Volume name")
        volume?: string,
        @Option("image", "i")
        @Description("The image name to start the instance with")
        image?: string,
        @Option("container-port")
        @Description("Port on which the database container will be accessible on the host")
        containerPort?: number,
        @Option("password")
        @Description("New password, for the providers where it is a setting of the container (Redis)")
        password?: string
    ): Promise<string> {
        return this.dbService.upgrade({
            name: instance,
            provider,
            storage,
            volume,
            image,
            containerPort,
            password
        });
    }

    @Command("db:destroy <instance>")
    @Description("Destroys an instance together with its data")
    public async destroy(
        @Param("instance")
        @Description("Instance name")
        instance: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("force", "f")
        @Description("Destroy the default instance too")
        force?: boolean,
        @Option("yes", "y")
        @Description("Skip confirmation")
        yes?: boolean
    ): Promise<string> {
        return this.dbService.destroy({
            name: instance,
            provider,
            force,
            yes
        });
    }

    @Command("db:use [instance]")
    @Description("Sets the default instance, or shows it")
    public async use(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string
    ): Promise<string | void> {
        return this.dbService.use(instance, provider);
    }

    @Command("db:start [instance]")
    @Description("Starts an instance")
    public async start(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("restart", "r")
        @Description("Restart the instance if already running")
        restart?: boolean
    ): Promise<void> {
        await this.dbService.start({
            name: instance,
            provider,
            restart
        });
    }

    @Command("db:stop [instance]")
    @Description("Stops an instance")
    public async stop(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string
    ): Promise<void> {
        await this.dbService.stop(instance, provider);
    }

    @Command("db:ls")
    @Description("Lists the database instances")
    public async list(
        @Option("provider", "p")
        @Description("Show only the instances of this provider")
        provider?: string
    ): Promise<string> {
        return this.dbService.list({provider});
    }

    @Command("db:dump [instance]")
    @Description("Prints a dump of a database")
    public async dump(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("database", "d")
        @Description("Name of the database to dump")
        database?: string
    ): Promise<void> {
        await this.dbService.dump(instance, provider, {database});
    }

    @Command("db:backup [instance]")
    @Description("Creates or deletes a database backup")
    public async backup(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("yes", "y")
        @Description("Auto confirm file deletion")
        yes?: boolean,
        @Option("delete", "D")
        @Description("Delete the specified backup file")
        del?: boolean,
        @Option("database", "d")
        @Description("Database name to back up")
        database?: string,
        @Option("filename", "f")
        @Description("Name of the backup file")
        filename?: string
    ): Promise<void> {
        if(del) {
            await this.dbService.deleteBackup(instance, provider, {database, filename, yes});
            return;
        }

        await this.dbService.backup(instance, provider, {database, filename});
    }

    @Command("db:restore [instance]")
    @Description("Restores a database from a backup file")
    public async restore(
        @Param("instance")
        @Description("Instance name")
        instance?: string,
        @Option("provider", "p")
        @Description("Database provider of the instance")
        provider?: string,
        @Option("database", "d")
        @Description("The name of the database to restore")
        database?: string,
        @Option("filename", "f")
        @Description("The name of the backup file to restore")
        filename?: string
    ): Promise<void> {
        await this.dbService.restore(instance, provider, {database, filename});
    }

    @Command("db:migrate")
    @Description("Copies the configs of the old database plugins (mariadb, ...) into this plugin and offers to move their backups")
    public async migrate(
        @Option("provider", "p")
        @Description("Migrate only the old plugin of this provider")
        provider?: string,
        @Option("dry-run")
        @Description("Show what would be migrated without writing anything")
        dryRun?: boolean,
        @Option("move-backups")
        @Description("Move the backups of the old plugins without asking")
        moveBackups?: boolean
    ): Promise<string> {
        return this.migrationService.migrate({provider, dryRun, moveBackups});
    }

    @Completion("instance")
    public getInstanceNames(
        @Option("provider", "p")
        provider?: string
    ): string[] {
        return this.dbService.getInstanceNames(provider);
    }

    @Completion("provider")
    public getProviderTypes(): string[] {
        return this.dbService.getProviderTypes();
    }

    @Completion("tool")
    public getAdminTools(): string[] {
        return this.dbService.getAdminTools();
    }

    @Completion("database", "db:backup [instance]")
    public async getDatabases(
        @Param("instance")
        instance?: string,
        @Option("provider", "p")
        provider?: string
    ): Promise<string[]> {
        try {
            return await this.dbService.getDatabases(instance, provider);
        }
        catch(err) {
            return [];
        }
    }
}
