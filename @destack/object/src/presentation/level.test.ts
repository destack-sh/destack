import { expect, test } from "@destack/test";
import { AccessLevel } from "./level.ts";

test("read the level of permissions", () => {
    // read each level by its highest permission, and none for more or less than one
    const levels = [
        ["read"],
        ["list"],
        ["read", "comment"],
        ["write"],
        ["*"],
        ["read", "create"],
        [],
    ];
    expect(levels.map((names) => AccessLevel.of(names))).toEqual([
        "viewer",
        "viewer",
        "commenter",
        "editor",
        "manager",
        undefined,
        undefined,
    ]);
});
