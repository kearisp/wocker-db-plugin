# @wocker/db-plugin

[![npm version](https://img.shields.io/npm/v/@wocker/db-plugin.svg)](https://www.npmjs.com/package/@wocker/db-plugin)
[![Publish](https://github.com/kearisp/wocker-db-plugin/actions/workflows/publish-latest.yml/badge.svg?event=release)](https://github.com/kearisp/wocker-db-plugin/actions/workflows/publish-latest.yml)
[![License](https://img.shields.io/npm/l/@wocker/db-plugin)](https://github.com/kearisp/wocker-db-plugin/blob/master/LICENSE)

[![npm total downloads](https://img.shields.io/npm/dt/@wocker/db-plugin.svg)](https://www.npmjs.com/package/@wocker/db-plugin)
[![bundle size](https://img.shields.io/bundlephobia/minzip/@wocker/db-plugin)](https://bundlephobia.com/package/@wocker/db-plugin)
[![Coverage](https://gist.githubusercontent.com/kearisp/f17f46c6332ea3bb043f27b0bddefa9f/raw/coverage-wocker-db-plugin-latest.svg)](https://github.com/kearisp/wocker-db-plugin/actions/workflows/publish-latest.yml)

One plugin for the database containers of wocker. It is meant to replace the separate
`mariadb`, `pgsql`, `mongodb`, `redis`, `memcached` and `elastic` plugins. Every database type is a
**provider**; an **instance** is one container of some provider.

| Provider    | Database      | Admin tool      | Replaces the plugin      |
|-------------|---------------|-----------------|--------------------------|
| `mariadb`   | MariaDB       | phpMyAdmin      | `mariadb`                |
| `mysql`     | MySQL         | phpMyAdmin      | none, it is new          |
| `pgsql`     | PostgreSQL    | pgAdmin         | `pgsql`                  |
| `redis`     | Redis         | Redis Commander | `redis`                  |
| `elastic`   | Elasticsearch | Kibana          | none, it never left beta |
| `memcached` | Memcached     | none            | `memcached`              |
| `mongodb`   | MongoDB       | mongo-express   | `mongodb`                |

All the planned providers are there.

## Commands

```bash
ws db:create [instance] [--provider mariadb|mysql|pgsql|redis|elastic|memcached|mongodb]
ws db:start [instance] [--restart]
ws db:stop [instance]
ws db:ls
ws db:use [instance]                 # set the default instance, or show it
ws db:upgrade [instance]             # change image, storage, volume or exposed port (and the password, Redis and Elasticsearch only)
ws db:destroy <instance> [--force]
ws db [instance] [--database shop]   # database client
ws db:dump [instance] [--database shop]
ws db:backup [instance] [--database shop] [--delete]
ws db:restore [instance] [--database shop] [--filename a.sql]
ws db:admin [phpmyadmin|pgadmin|redis-commander|kibana|mongo-express] [--enable | --disable] [--hostname host] [--login x --password y]
ws db:migrate [--provider pgsql] [--dry-run] [--move-backups]
```

An instance name is unique across all the providers: `db:create` refuses a name that an instance of any
provider has. With a name, `--provider` (`-p`) only checks that the instance is of that provider. Without a
name the default instance is used. There is one default instance for all the providers: the first instance
that is created, until `db:use` makes another one the default. When `--provider` is given without a name and
the default instance is of another provider, the only instance of that provider is used, or you are asked to
pick one of them.

The image of an instance is always written into its config, the default one too, so a new version of the
plugin with another default image does not change the image of an instance that exists. `db:upgrade --image`
is what changes it.

The default images are pinned to a version line, never to `latest`, which moves to a new major version on
its own: `mariadb:11.8`, `mysql:8.4`, `postgres:18-alpine`, `redis:8.6`,
`docker.elastic.co/elasticsearch/elasticsearch:8.15.3`, `memcached:1.6-alpine` and `mongo:8.0`.

An external database is an instance with `--host` (and `--port`, for PostgreSQL). The PostgreSQL tools
(`db:backup`, `db:restore`, ...) run for it in a temporary container that shares the network of the host.

### Notes on the providers

- **MySQL.** Its clients get the password from `MYSQL_PWD`, not from `-p<password>`: that option makes
  `mysql` and `mysqldump` print a warning to stderr on every call. The `root` user is
  never created as a regular one, as the image does not allow it.
- **MariaDB and MySQL.** `db:dump`, `db:backup` and `db:restore` run the tools without a TTY, so what they
  print to stderr stays out of the dump, and they fail when the tool fails (a failed backup leaves no file).
  Without a terminal `--database` is required.
- **PostgreSQL.** `db:upgrade` can change the image and the exposed port, not the storage: that would not
  move the data. Postgres 18 and newer keep the data in `/var/lib/postgresql`, older ones in
  `/var/lib/postgresql/data`; it follows the image tag.
- **Redis.** The password is optional (`--password`) and is passed to the server as `--requirepass`.
  Unlike for the SQL providers it is a setting of the container, so `db:upgrade --password` changes it;
  restart the instance (`db:start --restart`) to apply it. `ws db cache` opens `redis-cli`, and
  `--database 2` selects database number 2. The client gets the password from `REDISCLI_AUTH`, not from `-a`.
  Redis has no dump or backup commands. An external instance (`--host`, `--port`) is shown in Redis
  Commander, but `ws db` does not connect to it: use a Redis client of your own.
- **Elasticsearch.** The data is in the `wocker-elastic-<name>` volume; it is the only storage, because the
  image can't write to a directory that Docker creates for a bind mount, so `--storage filesystem` is refused.
  The image is `docker.elastic.co/elasticsearch/elasticsearch:8.15.3` unless `--image` says otherwise, and
  nothing asks for it. Security is off unless there is a password: `--password` is the password of the
  built-in superuser `elastic` (the image can set up no other user), so the login is `elastic`, and
  `--username` can only be `elastic` and is not kept. Other users are created inside Elasticsearch, with
  its security API or Kibana, not here. Like for Redis,
  `db:upgrade --password` changes it and `db:start --restart` applies it. There is no client (`ws db`), no
  dump and no backup; Kibana is its admin tool. The old `elastic` plugin never left beta, so its config is not
  migrated.
- **Memcached.** It keeps everything in memory and has no users, so there is nothing to choose or to log in
  to: `--storage`, `--volume`, `--username`, `--password`, `--host` and `--port` are refused rather than
  ignored, and `db:upgrade` can change the image and the exposed port only. The container has no volume and
  no environment, as in the old plugin. There is no client (`ws db`), no dump, no backup and no admin tool:
  the `adminHost` of the old config was never used, so it is not migrated.
- **MongoDB.** The data is in two volumes, `wocker-mongodb-<name>` for the data and
  `wocker-mongodb-config-<name>` for the configuration of the server, as in the old plugin; volumes are the
  only storage (`--storage filesystem` is refused), because MongoDB does not get on with folders that are
  shared with the host. The user and the password are required for a local instance: the image creates the
  root user from them on the first start, and logs in against the `admin` database, which `ws db` and the
  backups do. That is also why `db:upgrade --password` is refused: the image takes the password only when it
  creates the user. `ws db mongo -d shop` opens `mongosh`. `db:backup` writes a `mongodump` archive
  (`--archive --gzip`) as `<name>.gz` (the old plugin called it `.sql`, and `db:restore` takes both), and
  `db:restore` brings back the one database of the backup, replacing what is in it. There is no `db:dump`:
  the archive is binary, use a backup. There is no `--config-volume` for the volume of the configuration; it
  can be set in the config. An external instance (`--host`, `--port`) is shown in mongo-express, but `ws db`,
  the backups and the restore do not connect to it. mongo-express is its admin tool; the settings of the one
  of the old plugin are not migrated.

## Admin tools

An admin tool is a separate service, not a part of a provider. It runs as one container and shows the
running instances and the external ones of **every** provider that declares it as its admin tool, so
databases of several types can be browsed in one place: MariaDB and MySQL instances share one phpMyAdmin.
It is rebuilt whenever such an instance is started, stopped, created (external only) or destroyed.
phpMyAdmin is the exception: it reads its config on every request, so only the list of servers is rewritten and
the running container stays. Its container is made again only when its settings change (or when it is the one
the old `mariadb` plugin left), and the web server gets write access to the `save` directory with `chmod`, so
nothing is installed and no network is needed.

```bash
ws db:admin phpmyadmin --enable --hostname pma.workspace
ws db:admin pgadmin --enable --login me@example.com --password secret
ws db:admin pgadmin --disable
ws db:admin redis-commander --enable
ws db:admin kibana --enable
ws db:admin kibana --enable --hostname 'logs-{name}.workspace'
ws db:admin mongo-express --enable
```

Without the tool it asks which one (in a terminal). pgAdmin has a login of its own (`--login` and
`--password`); `--skip-password` turns off its questions for the passwords of the servers. Without any option
`db:admin` asks for the settings of the tool one by one.

The files of the tools live in `<data dir>/plugins/db/phpmyadmin` and `<data dir>/plugins/db/pgadmin`;
Redis Commander, Kibana and mongo-express have none, the instances are passed to them in the environment of
their container.

The default hostnames are `phpmyadmin.workspace`, `dbadmin-pgsql.workspace`, `redis-commander.workspace`,
`kibana-{name}.workspace` and `mongo-express-{name}.workspace`.

Redis Commander can't show an instance whose name, host or password has a `:` or a `,` (they separate the
entries it is given), and says so when it starts. When the hostname of Redis Commander is not the default one,
the container the old plugin named `redis-commander.workspace` is removed too, so that it does not serve the
same host next to the new one.

#### Tools that serve one instance: Kibana and mongo-express

Kibana is connected to one cluster, and mongo-express to one server, so unlike the tools above they
cannot show everything in one place. They run **a container for every instance** (running or external),
and the hostname says which is which: `{name}` in it is replaced with the name of the instance, so with
`kibana-{name}.workspace` the instances `search` and `logs` get `kibana-search.workspace` and
`kibana-logs.workspace`. Quote such a hostname in a shell.

- A hostname without `{name}` has one container, so it serves one instance, the first running one (local
  before external); the report says which ones it leaves out. Use it if you only have one instance.
- Every start, stop or destroy of an instance rebuilds the tool, and what no longer matches goes: the
  containers of the instances that are not running any more, or whose settings changed. A container that
  runs the way it has to is left alone, so starting one instance does not restart the Kibana of another.
  The containers are found by their labels (`wocker.type=db-admin`, `wocker.name=<tool>`), whatever their
  hostnames are, so changing the hostname or the settings of the tool removes the old ones too.
- Kibana is Kibana 8.15.3, the version of the default Elasticsearch image, and it is not configurable:
  it is meant to match the version of the Elasticsearch it talks to, so for an instance on another image
  (`--image`) it may not connect. mongo-express is `mongo-express:latest` on port 8081, without a login of
  its own, as the hostname is not public.
- An Elasticsearch instance with a password needs a user for Kibana, because Kibana refuses to connect as
  `elastic`: when Kibana starts, the plugin gives the built-in `kibana_system` user the same password as
  `elastic` has, through the API of the instance (it waits up to two minutes for the instance to come up, so
  `db:start` can take that long once Kibana is enabled). Then you log in to Kibana as `elastic`. That can
  only be done for an instance that runs here: an external one with a password is left out, and Kibana says
  so. One instance that does not get ready does not stop the others.

## Backups

`ws db:backup` writes to `<data dir>/plugins/db/backups/<instance>/<database>/<file>`, and
`ws db:restore` reads from there. This is the layout the old plugins used. There is no provider level in
it, which is one reason instance names are unique across the providers.

## Migrating from the old plugins

```bash
ws db:migrate --dry-run
ws db:migrate
ws db:migrate --provider pgsql
```

`db:migrate` copies the configs of the old plugins (`<data dir>/plugins/<plugin>/config.json`, for
`mariadb`, `pgsql`, `redis`, `memcached` and `mongodb`) into the config of this plugin, including the settings of their
admin tool:

- the old configs are left untouched;
- an instance that had no image in the old config gets the default image of the old plugin written down
  (`mariadb:latest`, `postgres:18-alpine`, `memcached:latest`, `mongo:latest`), so it keeps running what it
  ran; a Redis instance without an image gets the default image of this plugin;
- containers are not recreated: an instance keeps its container name (`mariadb-<name>.ws`,
  `pgsql-<name>.ws`, `redis-<name>.ws`, `memcached-<name>.ws`, `mongodb-<name>.ws`);
- data stays where it was: `<data dir>/db/<provider>/<name>` for the filesystem storage and
  the `wocker-<provider>-<name>` volume (or the custom one) for the volume storage. The exception is Redis on the
  filesystem storage: its old plugin had the data in `<data dir>/plugins/redis/<name>`, and `ws db:start` moves
  it to `<data dir>/db/redis/<name>` (see [Redis data directory](#redis-data-directory));
- the admin container keeps the hostname it had (for Redis Commander, the `domain` of the old plugin), and
  pgAdmin keeps its login;
- every old plugin had a default instance of its own, and there is one for all the providers here: the
  default of the first old plugin that is migrated becomes the default instance, unless there is one already,
  and the report names the defaults of the other plugins.

The old plugins kept their backups in their own directory (`<data dir>/plugins/mariadb/dump`,
`<data dir>/plugins/pgsql/dump`, `<data dir>/plugins/mongodb/dump`), and `ws db:restore` only looks in the directory of this plugin. So when an
old plugin has backups, `db:migrate` **asks whether to move them** to the new directory. A file is never
overwritten: a backup that already exists in the new directory stays, and its old copy is left where it
was. Pass `--move-backups` to move them without asking, which is also what you need when there is no
terminal. Without a terminal and without the flag the backups are left in place.

Without options it migrates every provider that has an old plugin. With `--provider` (`-p`) it migrates
that one only, its config and its backups, and leaves the others for later; a provider that has no old
plugin (`mysql`, `elastic`) is refused.

### Names that two plugins have

The old plugins did not know of each other, so two of them can have a service of the same name (every one
of them is happy with `default`), and their backups would end up in one directory. When an instance has a
name that an instance of another provider has already, `db:migrate` asks what to do:

- **Choose another name.** It is saved under the new name, and the names it had from the old one are written
  into its config as plain settings: `containerName` and `volume`. Nothing is recreated or moved:
  `pg-default` keeps running as `pgsql-default.ws` on the `wocker-pgsql-default` volume. Its backups go to the
  directory of the new name, and it is the new name you pass to the commands. These settings are ordinary
  ones: an instance that was not renamed does not have them, it takes the names from its own name, and you
  can edit them. `volume` is what holds the data: the Docker volume for the volume storage, and the
  directory in `<data dir>/db/<provider>/` for the filesystem storage. A volume that is written down is
  treated like any custom volume, so `db:destroy` removes the container but leaves it; remove it with
  `docker volume rm`. `db:upgrade --storage` forgets the setting, as it belonged to the old storage, and
  `db:migrate` does not carry over the `volume` that an old filesystem instance has left in its config.
- **Skip it.** It is not migrated, and neither are its backups, which stay in the old directory. It is
  asked again on the next run.

Whichever provider comes first keeps the name, so the order of the migration decides who is asked. The new
name is suggested as `<provider>-<name>`. A dry run asks nothing and says what it would ask. Without a
terminal there is nobody to ask, so the instance is skipped and the report says why.

It is safe to run it again: instances that are already migrated, also the renamed ones, are skipped and
never overwritten, and the backups that were left are offered again, to the new name for a renamed
instance. Once the migration is done the old plugin can be uninstalled.

### After the migration

A migrated instance and the service of the old plugin are **the same container with the same data**: the
volume or the data directory is shared, nothing was copied. So:

- **don't use the commands of the old plugin to clean up its config.** `ws mariadb:destroy <name>` (and
  `pgsql:destroy`, `redis:destroy`, `mongodb:destroy`, ...) removes the container and the data that the
  migrated instance uses. Remove the old plugin instead: `ws plugin:remove <plugin>` leaves the data
  where it is;
- **don't remove `<data dir>/plugins/redis/` by hand** until every Redis instance on the filesystem storage has
  been started with this plugin: it holds the data that was not moved yet. The config of an old
  plugin (`<data dir>/plugins/<plugin>/config.json`) can be deleted on its own if you want it gone;
- don't manage one instance with both plugins: settings changed by one of them are not seen by the other.

### Redis data directory

Redis instances on the filesystem storage keep their data in `<data dir>/db/redis/<name>`. The old `redis` plugin
and version 1.0.0 of this one kept it in `<data dir>/plugins/redis/<name>`. When that directory exists,
`ws db:start` stops the instance, also without `--restart`, moves the data in a temporary container
(`redis-<name>-migration.ws`) and starts the instance with the new directory.

- Nothing is overwritten: when both directories have data, the command stops with an error and you choose which
  one to keep.
- A move that was interrupted is repeated on the next start.
- If you still use the old plugin, update it to 1.0.18 or newer: older versions look for the data only in the old
  directory.

## Config

`<data dir>/plugins/db/config.json`:

```json
{
    "default": "main",
    "admin": {
        "phpmyadmin": {"enabled": true, "hostname": "phpmyadmin.workspace"},
        "pgadmin": {"enabled": true, "email": "me@example.com", "password": "...", "skipPassword": false},
        "redis-commander": {"enabled": true, "hostname": "redis-commander.workspace"},
        "kibana": {"enabled": true, "hostname": "kibana-{name}.workspace"},
        "mongo-express": {"enabled": true, "hostname": "mongo-express-{name}.workspace"}
    },
    "instances": [
        {"name": "main", "provider": "mariadb", "username": "app", "password": "...", "rootPassword": "...", "storage": "filesystem", "image": "mariadb:11.8"},
        {"name": "pg", "containerName": "pgsql-default.ws", "provider": "pgsql", "username": "app", "password": "...", "storage": "volume", "volume": "wocker-pgsql-default", "image": "postgres:18-alpine"},
        {"name": "cache", "provider": "redis", "password": "...", "storage": "filesystem", "image": "redis:8.6"},
        {"name": "search", "provider": "elastic", "password": "...", "storage": "volume", "image": "docker.elastic.co/elasticsearch/elasticsearch:8.15.3"},
        {"name": "sessions", "provider": "memcached", "image": "memcached:1.6-alpine"},
        {"name": "docs", "provider": "mongodb", "username": "root", "password": "...", "storage": "volume", "configVolume": "wocker-mongodb-config-docs", "image": "mongo:8.0"}
    ]
}
```
