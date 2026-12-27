import Path from "path";


export const DATA_DIR = Path.resolve(__dirname, "..", "data");

export const DB_DIR = "db";
export const PLUGINS_DIR = "plugins";
export const CONFIG_FILE = "config.json";
export const BACKUPS_DIR = "backups";
export const WORKSPACE_NETWORK = "workspace";

// An admin tool that is connected to one server only runs a container for every instance. In its hostname
// this is replaced with the name of the instance, and the containers are found by these labels.
export const ADMIN_NAME_PLACEHOLDER = "{name}";
export const ADMIN_TYPE_LABEL = "wocker.type";
export const ADMIN_NAME_LABEL = "wocker.name";
export const ADMIN_TYPE = "db-admin";
// What a container was made from, so that a container that is up to date is not replaced
export const ADMIN_HASH_LABEL = "wocker.hash";

export const NAME_PATTERN = /^(?!\.+$)(?!-)[a-zA-Z0-9_.-]+$/;
export const BACKUP_SEGMENT_PATTERN = /^(?!\.{1,2}$)[^/\\\0]+$/;

export const MYSQL_PORT = 3306;
export const MYSQL_DATA_PATH = "/var/lib/mysql";
export const MYSQL_IMAGE = "mysql:8.4";
export const MYSQL_SYSTEM_DATABASES = ["information_schema", "performance_schema", "mysql", "sys"];

export const MARIADB_IMAGE = "mariadb:11.8";
export const MARIADB_LEGACY_BACKUPS = "plugins/mariadb/dump";
export const MARIADB_LEGACY_ADMIN_HOSTNAME = "dbadmin-mariadb.workspace";

export const PGSQL_IMAGE = "postgres:18-alpine";
export const PGSQL_PORT = 5432;
export const PGSQL_DATA_PATH = "/var/lib/postgresql/data";
export const PGSQL_DATA_PATH_FROM_18 = "/var/lib/postgresql";
export const PGSQL_NEW_DATA_PATH_MAJOR = 18;
export const PGSQL_DEFAULT_USER = "root";
export const PGSQL_DEFAULT_PASSWORD = "root";
export const PGSQL_MAINTENANCE_DB = "postgres";
// What the old plugins ran an instance with when their config had no image for it. The migration writes it
// down, so a migrated instance keeps running the image it had, whatever the default image is now.
export const PGSQL_LEGACY_IMAGE = "postgres:18-alpine";
export const PGSQL_LEGACY_BACKUPS = "plugins/pgsql/dump";

export const REDIS_IMAGE = "redis:8.6";
export const REDIS_PORT = 6379;
export const REDIS_DATA_PATH = "/data";
// The redis plugin has the same marker, so either plugin can finish a move that was interrupted.
export const REDIS_MIGRATION_MARKER = ".wocker-migration";
// The marker stays in the new directory until everything is moved, so an interrupted run can be repeated.
export const REDIS_MIGRATION_SCRIPT = [
    "set -e",
    `touch /new/${REDIS_MIGRATION_MARKER}`,
    "cp -a /old/. /new/",
    "find /old -mindepth 1 -delete",
    `rm -f /new/${REDIS_MIGRATION_MARKER}`
].join("\n");
export const REDIS_DATABASE_PATTERN = /^\d+$/;

export const ELASTIC_IMAGE = "docker.elastic.co/elasticsearch/elasticsearch:8.15.3";
export const ELASTIC_PORT = 9200;
export const ELASTIC_DATA_PATH = "/usr/share/elasticsearch/data";
export const ELASTIC_JAVA_OPTS = "-Xms512m -Xmx512m";
// The built-in superuser, the only one whose password the image takes from ELASTIC_PASSWORD
export const ELASTIC_USERNAME = "elastic";

export const MEMCACHED_IMAGE = "memcached:1.6-alpine";
export const MEMCACHED_PORT = 11211;
export const MEMCACHED_LEGACY_IMAGE = "memcached:latest";

export const MONGODB_IMAGE = "mongo:8.0";
export const MONGODB_PORT = 27017;
export const MONGODB_DATA_PATH = "/data/db";
export const MONGODB_CONFIG_PATH = "/data/configdb";
// The root user is created in this database, so it is the one to log in against whatever database is used
export const MONGODB_AUTH_DB = "admin";
export const MONGODB_LEGACY_IMAGE = "mongo:latest";
export const MONGODB_LEGACY_BACKUPS = "plugins/mongodb/dump";

export const KIBANA_IMAGE = "docker.elastic.co/kibana/kibana:8.15.3";
export const KIBANA_PORT = "5601";
export const KIBANA_HOSTNAME = `kibana-${ADMIN_NAME_PLACEHOLDER}.workspace`;
// Kibana refuses to connect as "elastic", so it gets the built-in user made for it
export const KIBANA_USERNAME = "kibana_system";
// Elasticsearch needs a while to start before it takes the password of that user
export const KIBANA_SETUP_ATTEMPTS = 60;
export const KIBANA_SETUP_DELAY = 2;

export const MONGO_EXPRESS_IMAGE = "mongo-express:latest";
export const MONGO_EXPRESS_PORT = "8081";
export const MONGO_EXPRESS_HOSTNAME = `mongo-express-${ADMIN_NAME_PLACEHOLDER}.workspace`;

export const REDIS_COMMANDER_IMAGE = "rediscommander/redis-commander:latest";
export const REDIS_COMMANDER_PORT = "8081";
// The old redis plugin used it as the default domain and always named its admin container like this, whatever the domain was.
export const REDIS_COMMANDER_HOSTNAME = "redis-commander.workspace";
// REDIS_HOSTS is a list of label:host:port:db:password entries, so these can't be a part of an entry.
export const REDIS_HOSTS_SEPARATORS = /[:,]/;

export const PHPMYADMIN_IMAGE = "phpmyadmin/phpmyadmin:latest";
export const PHPMYADMIN_HOSTNAME = "phpmyadmin.workspace";
export const PHPMYADMIN_DIR = "phpmyadmin";
export const PHPMYADMIN_CONFIG = "config.user.inc.php";
export const PHPMYADMIN_CONFIG_TEMPLATE = "conf/config.user.inc.php";
export const PHPMYADMIN_SAVE_DIR = "save";
export const PHPMYADMIN_UPLOAD_DIR = "upload";
export const PHPMYADMIN_CONTAINER_CONFIG = "/etc/phpmyadmin/config.user.inc.php";
export const PHPMYADMIN_CONTAINER_SAVE_DIR = "/etc/phpmyadmin/save";
export const PHPMYADMIN_CONTAINER_UPLOAD_DIR = "/etc/phpmyadmin/upload";

export const PGADMIN_IMAGE = "dpage/pgadmin4:latest";
// The old pgsql plugin named its admin container like this and had no setting for it.
export const PGADMIN_HOSTNAME = "dbadmin-pgsql.workspace";
export const PGADMIN_DIR = "pgadmin";
export const PGADMIN_SERVERS_FILE = "servers.json";
export const PGADMIN_VOLUME = "wocker-pgadmin";
export const PGADMIN_PASSWORDS_DIR = "/var/lib/pgadmin/storage/passwords";
export const PGADMIN_DEFAULT_EMAIL = "root@pgsql.ws";
export const PGADMIN_DEFAULT_PASSWORD = "toor";
