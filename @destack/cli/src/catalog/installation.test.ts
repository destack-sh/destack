import { expect, refusal, test } from "@destack/test";
import { PackageSpecifier } from "./installation.ts";

test("parse package and checkout arguments", async () => {
    expect({
        latest: PackageSpecifier.read("@ada/notes"),
        pinned: PackageSpecifier.read("@ada/notes@2026.11.0"),
        checkout: PackageSpecifier.read("./notes"),
        branched: await refusal(() => PackageSpecifier.read("@ada/notes#main")),
    }).toEqual({
        latest: { kind: "release", name: "@ada/notes", release: "latest" },
        pinned: { kind: "release", name: "@ada/notes", release: "2026.11.0" },
        checkout: { kind: "checkout", directory: "./notes" },
        branched: [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "package '@ada/notes#main' is invalid: use @scope/name[@version]",
        ],
    });
});
