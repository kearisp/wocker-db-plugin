import {describe, it, expect} from "@jest/globals";
import {execFileSync} from "child_process";
import {escapePgpass, shellQuote} from "./escape";


describe("shellQuote", () => {
    it.each([
        "plain",
        "with space",
        "it's",
        "a'b'c",
        "$HOME `id` $(id)",
        "back\\slash",
        "semi;colon && more",
        "new\nline"
    ])("passes %j to a shell as it is", (value) => {
        expect(execFileSync("sh", ["-c", `printf %s ${shellQuote(value)}`]).toString()).toBe(value);
    });
});

describe("escapePgpass", () => {
    it("escapes the separator and the escape character", () => {
        expect(escapePgpass("a:b")).toBe("a\\:b");
        expect(escapePgpass("a\\b")).toBe("a\\\\b");
        expect(escapePgpass("a\\:b")).toBe("a\\\\\\:b");
    });

    it("leaves other values alone", () => {
        expect(escapePgpass("plain-value_1")).toBe("plain-value_1");
        expect(escapePgpass("")).toBe("");
    });
});
