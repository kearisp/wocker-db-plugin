import {Injectable} from "@wocker/core";
import {DbAdminTool} from "../types/DbAdminTool";
import {DbProviderContract} from "../types/DbProviderContract";
import {
    MONGODB_PORT,
    MONGO_EXPRESS_IMAGE,
    MONGO_EXPRESS_PORT,
    MONGO_EXPRESS_HOSTNAME
} from "../env";
import {SingleServerAdminService} from "./SingleServerAdminService";


@Injectable()
export class MongoExpressService extends SingleServerAdminService {
    public readonly tool: DbAdminTool = DbAdminTool.MONGO_EXPRESS;

    protected readonly title: string = "Mongo Express";
    protected readonly image: string = MONGO_EXPRESS_IMAGE;
    protected readonly port: string = MONGO_EXPRESS_PORT;
    protected readonly defaultHostname: string = MONGO_EXPRESS_HOSTNAME;

    protected containerEnv(server: DbProviderContract.AdminServer): Record<string, string> {
        return {
            // The tool asks for a login of its own unless this is off; the hostname is not public anyway.
            ME_CONFIG_BASICAUTH: "false",
            ME_CONFIG_MONGODB_ENABLE_ADMIN: "true",
            ME_CONFIG_MONGODB_URL: this.url(server)
        };
    }

    // The user and the password are a part of the address, so what they have in them has to be escaped.
    protected url(server: DbProviderContract.AdminServer): string {
        const auth = server.username
            ? `${encodeURIComponent(server.username)}${server.password ? `:${encodeURIComponent(server.password)}` : ""}@`
            : "";

        return `mongodb://${auth}${server.host}:${server.port ?? MONGODB_PORT}`;
    }
}
