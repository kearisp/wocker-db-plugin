import {describe, it, expect, beforeAll} from "@jest/globals";
import {Image} from "@wocker/helpers";
import {DbTestContext} from "../../test/DbTestContext";
import {DbProviderRegistry} from "./DbProviderRegistry";
import {DbProvider} from "../types/DbProvider";


describe("DbProviderRegistry", () => {
    let registry: DbProviderRegistry;

    beforeAll(async () => {
        const ctx = await DbTestContext.build({dir: "/wocker"});

        registry = ctx.get(DbProviderRegistry);
    });

    it("has a provider for every type", () => {
        expect(registry.all().map((provider) => provider.type).sort()).toEqual([...DbProvider.values()].sort());
    });

    // "latest" moves to a new major version on its own, and a database does not always start on the data of an older one.
    it.each(DbProvider.values())("gives a %s instance a default image pinned to a version", (type) => {
        const {image} = registry.get(type).make({name: "main", provider: type}),
              {tag} = Image.parse(image);

        expect(tag).toBeTruthy();
        expect(tag).not.toBe("latest");
    });
});
