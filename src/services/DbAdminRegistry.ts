import {Injectable} from "@wocker/core";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbAdminService} from "./DbAdminService";
import {KibanaService} from "./KibanaService";
import {MongoExpressService} from "./MongoExpressService";
import {PgAdminService} from "./PgAdminService";
import {PhpMyAdminService} from "./PhpMyAdminService";
import {RedisCommanderService} from "./RedisCommanderService";


@Injectable()
export class DbAdminRegistry {
    protected readonly services: Map<string, DbAdminService>;

    public constructor(
        phpMyAdminService: PhpMyAdminService,
        pgAdminService: PgAdminService,
        redisCommanderService: RedisCommanderService,
        kibanaService: KibanaService,
        mongoExpressService: MongoExpressService
    ) {
        this.services = new Map<string, DbAdminService>([
            [phpMyAdminService.tool, phpMyAdminService],
            [pgAdminService.tool, pgAdminService],
            [redisCommanderService.tool, redisCommanderService],
            [kibanaService.tool, kibanaService],
            [mongoExpressService.tool, mongoExpressService]
        ]);
    }

    public has(tool: string): boolean {
        return this.services.has(tool);
    }

    public get(tool: string): DbAdminService {
        const service = this.services.get(tool);

        if(!service) {
            throw new Error(`Admin tool "${tool}" not found`);
        }

        return service;
    }

    public tools(): DbAdminTool[] {
        return Array.from(this.services.values()).map((service) => service.tool);
    }
}
