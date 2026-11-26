import {DockerService, Injectable} from "@wocker/core";
import {DbInstanceRepository} from "../repositories/DbInstanceRepository";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProviderContract} from "../types/DbProviderContract";
import {DbProviderRegistry} from "./DbProviderRegistry";


@Injectable()
export class AdminServerService {
    public constructor(
        protected readonly dockerService: DockerService,
        protected readonly repository: DbInstanceRepository,
        protected readonly registry: DbProviderRegistry
    ) {}

    public async list(tool: DbAdminTool): Promise<DbProviderContract.AdminServer[]> {
        const local: DbProviderContract.AdminServer[] = [],
              external: DbProviderContract.AdminServer[] = [];

        for(const provider of this.registry.all()) {
            if(provider.adminTool !== tool) {
                continue;
            }

            for(const instance of this.repository.list({provider: provider.type})) {
                if(instance.isExternal) {
                    external.push(provider.adminServer(instance));
                    continue;
                }

                const container = await this.dockerService.getContainer(instance.containerName);

                if(!container) {
                    continue;
                }

                const {
                    State: {
                        Running
                    }
                } = await container.inspect();

                if(Running) {
                    local.push(provider.adminServer(instance));
                }
            }
        }

        return [...local, ...external];
    }
}
