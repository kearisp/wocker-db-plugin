import {
    AppFileSystemService,
    Injectable,
    Optional,
    ReadStreamService,
    StdinService
} from "@wocker/core";
import {promptConfirm, promptInput, promptSelect} from "@wocker/prompts";
import Path from "path";
import {DbInstance} from "../makes/DbInstance";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbProvider} from "../types/DbProvider";
import {DbProviderContract} from "../types/DbProviderContract";
import {StorageType} from "../types/StorageType";
import {validateName} from "../utils/validateName";
import {CONFIG_FILE, PLUGINS_DIR} from "../env";
import {BackupService} from "./BackupService";
import {DbConfigService} from "./DbConfigService";
import {DbProviderRegistry} from "./DbProviderRegistry";


/**
 * Collects the configs of the old single-database plugins into this plugin's config.
 * The old configs are never changed, and containers, volumes and data directories are not touched,
 * because instances keep the names and paths the old plugins used. The only files that move are
 * the backups, and only when the user agrees: the new plugin looks for backups in its own directory.
 *
 * Instance names were only unique within an old plugin, so two plugins can have an instance with the same name,
 * and their backups would land in one directory. An instance whose name is taken by another provider is
 * renamed or skipped, as the user chooses. A renamed one gets the names of its container and of what holds its
 * data written down (see DbInstance.pinResources), so they stay where they are, and its backups go to the
 * directory of the new name.
 */
@Injectable()
export class MigrationService {
    public constructor(
        protected readonly appFs: AppFileSystemService,
        protected readonly configService: DbConfigService,
        protected readonly repository: DbInstanceRepository,
        protected readonly registry: DbProviderRegistry,
        protected readonly backupService: BackupService,
        @Optional()
        protected readonly stdinService: StdinService = new ReadStreamService(process.stdin)
    ) {}

    public async migrate(options: MigrationService.Options = {}): Promise<string> {
        const lines: string[] = [],
              errors: string[] = [];

        let migrated = 0;

        // The names are shared by all the providers of the run: that is what makes a clash visible.
        const names = this.usedNames(),
              // On a dry run nothing is written, so the default the run would set is kept here.
              run: MigrationService.Run = {default: this.repository.getDefault()?.name};

        for(const provider of this.pickProviders(options.provider)) {
            const renames: BackupService.Renames = new Map();

            try {
                migrated += await this.migrateConfig(provider, options, lines, names, renames, run);
            }
            catch(err) {
                errors.push(`${DbProvider.label(provider.type)}: ${(err as Error).message}`);
                continue;
            }

            await this.migrateBackups(provider, options, lines, renames);
        }

        if(errors.length > 0) {
            throw new Error([...lines, ...errors].join("\n"));
        }

        lines.push(
            "",
            options.dryRun
                ? `Dry run: ${migrated} instances would be migrated, nothing was written`
                : `Migrated ${migrated} instances. The old configs were left untouched; containers and data keep their names and paths`
        );

        return lines.join("\n");
    }

    protected pickProviders(type?: string): DbProviderContract[] {
        if(!type) {
            return this.registry.all();
        }

        const provider = this.registry.get(type);

        if(!provider.legacyPlugin) {
            const migratable = this.registry.all()
                .filter((item) => item.legacyPlugin)
                .map((item) => item.type);

            throw new Error(`Provider "${provider.type}" has no old plugin to migrate. Pass one of: ${migratable.join(", ")}`);
        }

        return [provider];
    }

    protected usedNames(): Map<string, string> {
        return new Map(this.repository.list().map((instance) => {
            return [instance.name, DbProvider.label(instance.provider)];
        }));
    }

    protected async migrateConfig(
        provider: DbProviderContract,
        options: MigrationService.Options,
        lines: string[],
        names: Map<string, string>,
        renames: BackupService.Renames,
        run: MigrationService.Run
    ): Promise<number> {
        if(!provider.legacyPlugin) {
            return 0;
        }

        const path = Path.join(PLUGINS_DIR, provider.legacyPlugin, CONFIG_FILE),
              label = DbProvider.label(provider.type);

        if(!this.appFs.exists(path)) {
            lines.push(`${label}: no config of the "${provider.legacyPlugin}" plugin found`);
            return 0;
        }

        let legacy: DbProviderContract.Legacy;

        try {
            legacy = provider.fromLegacy(this.appFs.readJSON(path));
        }
        catch(err) {
            throw new Error(`can't read ${path}: ${(err as Error).message}`);
        }

        lines.push(`${label} (${path})`);

        const fresh: DbInstance[] = [],
              // The name of every instance of the old config that is in the new one, by the name it had
              known = new Map<string, string>();

        for(const instance of legacy.instances) {
            const original = instance.name,
                  valid = validateName(original);

            if(valid !== true) {
                lines.push(`  ! ${original}: skipped, the name can't be used for a container and a data directory`);
                continue;
            }

            // The old plugins kept a volume in the config after the storage was switched to the filesystem, where
            // it meant nothing. Here it names the directory of the data, so it would move the data.
            if(instance.storage === StorageType.FILESYSTEM) {
                instance.volume = undefined;
            }

            // The container is what the instance is, whatever name it was migrated under.
            const existing = this.repository.list({provider: provider.type}).find((item) => {
                return item.containerName === instance.containerName;
            });

            if(existing) {
                lines.push(`  = ${original}: already migrated${existing.name !== original ? ` as ${existing.name}` : ""}`);
                known.set(original, existing.name);

                if(existing.name !== original) {
                    renames.set(original, existing.name);
                }

                continue;
            }

            const owner = names.get(original),
                  name = owner ? await this.resolveClash(provider, original, owner, options, lines, names) : original;

            if(!name) {
                // Its backups must not end up next to the ones of the instance that has the name.
                renames.set(original, null);
                continue;
            }

            names.set(name, label);
            known.set(original, name);

            if(name !== original) {
                // Before the name changes: what the instance owns is named after the name it has now.
                instance.pinResources();
                instance.name = name;
                renames.set(original, name);
            }

            lines.push(name !== original ? `  + ${original} as ${name}` : `  + ${original}`);
            fresh.push(instance);
        }

        if(fresh.length === 0) {
            return 0;
        }

        // The default is known by its old name, and may be renamed, or may point to an instance that was skipped above.
        const defaultName = legacy.default ? known.get(legacy.default) : undefined;

        let makeDefault = false;

        // Every old plugin had a default of its own, and there is one for all the providers now: the first one wins.
        if(defaultName && !run.default) {
            lines.push(`  default: ${defaultName}`);
            run.default = defaultName;
            makeDefault = true;
        }
        else if(defaultName && run.default !== defaultName) {
            lines.push(`  default: ${defaultName} was the default of the old plugin, the default instance stays ${run.default}`);
        }

        const config = this.configService.config;

        // One admin tool serves several providers, so the first config that sets it wins.
        const admin = provider.adminTool && legacy.admin && Object.keys(config.getAdmin(provider.adminTool)).length === 0
            ? legacy.admin
            : undefined;

        if(admin && provider.adminTool) {
            lines.push(`  admin: ${provider.adminTool} ${admin.enabled ? "enabled" : "disabled"}${admin.hostname ? `, ${admin.hostname}` : ""}`);
        }

        if(!options.dryRun) {
            this.repository.import(fresh, makeDefault ? defaultName : undefined);

            if(admin && provider.adminTool) {
                config.setAdmin(provider.adminTool, admin);
                config.save();
            }
        }

        return fresh.length;
    }

    /**
     * What to do with an instance whose name another instance has already: rename it or skip it.
     * Returns the new name, or undefined when it is skipped. Nothing is asked on a dry run or without a terminal,
     * where the instance is skipped.
     */
    protected async resolveClash(
        provider: DbProviderContract,
        original: string,
        owner: string,
        options: MigrationService.Options,
        lines: string[],
        names: Map<string, string>
    ): Promise<string | undefined> {
        const reason = `the name is used by an instance of ${owner}`;

        if(options.dryRun) {
            lines.push(`  ? ${original}: ${reason}, it would ask for another name or whether to skip it`);
            return undefined;
        }

        if(!this.stdinService.isTTY) {
            lines.push(`  ! ${original}: skipped, ${reason}, and there is no terminal to ask for another name`);
            return undefined;
        }

        const action = await promptSelect<string>({
            message: `${DbProvider.label(provider.type)} instance "${original}": ${reason}. What to do?`,
            required: true,
            options: [
                {label: "Choose another name", value: "rename"},
                {label: "Skip it", value: "skip"}
            ]
        });

        if(action !== "rename") {
            lines.push(`  ! ${original}: skipped`);
            return undefined;
        }

        const suggestion = `${provider.type}-${original}`;

        return promptInput({
            message: "New name",
            required: "Instance name is required",
            ...!names.has(suggestion) ? {default: suggestion} : {},
            validate: (value?: string) => {
                if(value && names.has(value)) {
                    return `Instance "${value}" already exists`;
                }

                return validateName(value);
            }
        });
    }

    protected async migrateBackups(
        provider: DbProviderContract,
        options: MigrationService.Options,
        lines: string[],
        renames: BackupService.Renames
    ): Promise<void> {
        const all = this.backupService.legacy(provider),
              files = this.backupService.legacy(provider, renames);

        if(all.length === 0 || !provider.legacyBackups) {
            return;
        }

        const from = provider.legacyBackups,
              to = this.backupService.target();

        if(files.length < all.length) {
            lines.push(`${DbProvider.label(provider.type)} backups (${from}): ${all.length - files.length} files of the skipped instances stay there`);
        }

        if(files.length === 0) {
            return;
        }

        lines.push(`${DbProvider.label(provider.type)} backups (${from}): ${files.length} files`);

        let move = options.moveBackups;

        if(options.dryRun) {
            lines.push(move
                ? `  would be moved to ${to}`
                : `  would ask whether to move them to ${to}`);
            return;
        }

        if(move === undefined) {
            if(!this.stdinService.isTTY) {
                lines.push(`  left in place: there is no terminal to ask, pass --move-backups to move them to ${to}`);
                return;
            }

            move = await promptConfirm({
                message: `Move the ${files.length} backup files of the old "${provider.legacyPlugin}" plugin from ${from} to ${to}? `
                    + "db:restore only finds the backups in the new directory.",
                default: true
            });
        }

        if(!move) {
            lines.push(`  left in ${from}; db:restore will not see them`);
            return;
        }

        const {moved, skipped} = this.backupService.move(provider, renames);

        lines.push(`  moved ${moved.length} files to ${to}`);

        if(skipped.length > 0) {
            lines.push(
                `  ${skipped.length} files were not moved because they already exist in ${to}:`,
                ...skipped.map((file) => `    ${file}`)
            );
        }
    }
}

export namespace MigrationService {
    export type Options = {
        dryRun?: boolean;
        moveBackups?: boolean;
        provider?: string;
    };

    export type Run = {
        /** The default instance, as it is in the config or as the run has set it so far */
        default?: string;
    };
}
