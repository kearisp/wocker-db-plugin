import {
    AppFileSystemService,
    FileSystem,
    Injectable,
    Optional,
    PluginConfigService,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {promptConfirm, promptSelect} from "@wocker/prompts";
import Path from "path";
import {DbInstance} from "../makes/DbInstance";
import {DbProviderContract} from "../types/DbProviderContract";
import {validateName} from "../utils/validateName";
import {BACKUPS_DIR, BACKUP_SEGMENT_PATTERN} from "../env";


/**
 * Backups live in the directory of this plugin: backups/<instance>/<database>/<file>, the same layout
 * the old plugins used. There is no provider level, which is why instance names are unique across providers.
 */
@Injectable()
export class BackupService {
    public constructor(
        protected readonly appFs: AppFileSystemService,
        protected readonly pluginConfigService: PluginConfigService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout)
    ) {}

    public get fs(): FileSystem {
        return this.pluginConfigService.fs.cd(BACKUPS_DIR);
    }

    public path(instance: DbInstance, database?: string, filename?: string): string {
        const valid = validateName(instance.name);

        if(valid !== true) {
            throw new Error(valid);
        }

        if(filename && !database) {
            throw new Error("Database is required to point to a backup file");
        }

        return Path.join(
            instance.name,
            ...database ? [this.segment(database, "database name")] : [],
            ...filename ? [this.segment(filename, "backup file name")] : []
        );
    }

    public list(path: string): string[] {
        return this.fs.exists(path) ? this.fs.readdir(path) : [];
    }

    public async pick(instance: DbInstance, params: {database?: string; filename?: string} = {}): Promise<{database: string; filename: string}> {
        let {database, filename} = params;

        if(!database) {
            database = await promptSelect({
                message: "Database:",
                options: this.list(this.path(instance))
            });
        }

        if(!filename) {
            filename = await promptSelect({
                message: "File:",
                options: this.list(this.path(instance, database))
            });
        }

        return {database, filename};
    }

    public async delete(instance: DbInstance, params: {database?: string; filename?: string; yes?: boolean} = {}): Promise<void> {
        const {database, filename} = await this.pick(instance, params),
              path = this.path(instance, database, filename);

        if(!this.fs.exists(path)) {
            throw new Error(`File "${filename}" does not exists.`);
        }

        const confirmed = params.yes || await promptConfirm({
            message: "Are you sure you want to delete?",
            default: false
        });

        if(!confirmed) {
            throw new Error("Canceled");
        }

        this.fs.rm(path);

        this.stdoutService.write(`File "${filename}" deleted\n`);
    }

    public target(): string {
        return Path.relative(this.appFs.path(), this.fs.path());
    }

    public legacy(provider: DbProviderContract, renames: BackupService.Renames = new Map()): string[] {
        const dir = provider.legacyBackups;

        if(!dir || !this.appFs.exists(dir)) {
            return [];
        }

        return this.appFs.readdir(dir, {recursive: true})
            .filter((entry) => this.appFs.stat(dir, entry).isFile())
            .filter((entry) => this.destination(entry, renames) !== null)
            .sort();
    }

    public move(provider: DbProviderContract, renames: BackupService.Renames = new Map()): BackupService.MoveResult {
        const dir = provider.legacyBackups,
              result: BackupService.MoveResult = {moved: [], skipped: []};

        if(!dir) {
            return result;
        }

        for(const file of this.legacy(provider, renames)) {
            const destination = this.destination(file, renames) as string;

            if(this.fs.exists(destination)) {
                result.skipped.push(file);
                continue;
            }

            this.appFs.mv(
                Path.join(dir, file),
                Path.relative(this.appFs.path(), this.fs.path(destination))
            );

            result.moved.push(file);
        }

        this.prune(dir);

        return result;
    }

    protected destination(file: string, renames: BackupService.Renames): string | null {
        const [instance, ...rest] = file.split(Path.sep),
              name = renames.has(instance) ? renames.get(instance) : instance;

        return name === null || name === undefined ? null : Path.join(name, ...rest);
    }

    protected segment(value: string, what: string): string {
        if(!BACKUP_SEGMENT_PATTERN.test(value)) {
            throw new Error(`Invalid ${what} "${value}"`);
        }

        return value;
    }

    protected prune(dir: string): void {
        if(!this.appFs.exists(dir)) {
            return;
        }

        for(const entry of this.appFs.readdir(dir)) {
            if(this.appFs.stat(dir, entry).isDirectory()) {
                this.prune(Path.join(dir, entry));
            }
        }

        if(this.appFs.readdir(dir).length === 0) {
            this.appFs.rm(dir, {recursive: true});
        }
    }
}

export namespace BackupService {
    /** Old name of an instance -> its new name, or null when it was not migrated and its backups stay where they are */
    export type Renames = Map<string, string | null>;

    export type MoveResult = {
        moved: string[];
        skipped: string[];
    };
}
