import {describe, it, expect} from "@jest/globals";
import {validateName} from "./validateName";


describe("validateName", () => {
    it.each([
        "main",
        "my-db",
        "my_db",
        "db.v2",
        "DB1",
        "_test",
        "2fast",
        ".hidden"
    ])("accepts %s", (name) => {
        expect(validateName(name)).toBe(true);
    });

    it.each([
        "../x",
        "a/b",
        "a\\b",
        "a b",
        "a:b",
        "-x",
        ".",
        "..",
        "a\0b"
    ])("rejects %j", (name) => {
        expect(validateName(name)).toEqual(expect.stringContaining("is invalid"));
    });

    it("requires a name", () => {
        expect(validateName()).toBe("Instance name is required");
        expect(validateName("")).toBe("Instance name is required");
    });
});
