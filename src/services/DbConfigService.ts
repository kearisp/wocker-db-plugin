import {Injectable, PluginConfigService} from "@wocker/core";
import {DbConfig} from "../makes/DbConfig";


@Injectable()
export class DbConfigService {
    protected _config?: DbConfig;

    public constructor(
        protected readonly pluginConfigService: PluginConfigService
    ) {}

    public get config(): DbConfig {
        if(!this._config) {
            this._config = DbConfig.make(this.pluginConfigService.fs);
        }

        return this._config;
    }
}
