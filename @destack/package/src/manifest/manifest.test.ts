import { testSimulation } from "@destack/test/world";
import { toJsonShape } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { MANIFEST_FORMAT, BuildManifest } from "./manifest.ts";

/** A manifest's fields beside its package. */
const FIELDS = {
    format: MANIFEST_FORMAT.tag,
    role: "app",
    destack: "2026.11.0",
    language: "typescript",
    sideEffects: true,
    requires: {},
    lists: {
        files: {
            path: "manifest/files.json",
            digest: "0".repeat(64),
            size: 2,
            mediaType: "application/json",
        },
        sourceMaps: {
            path: "manifest/sourceMaps.json",
            digest: "0".repeat(64),
            size: 2,
            mediaType: "application/json",
        },
        declarations: {
            path: "manifest/declarations.json",
            digest: "0".repeat(64),
            size: 2,
            mediaType: "application/json",
        },
        relationships: {
            path: "manifest/relationships.json",
            digest: "0".repeat(64),
            size: 2,
            mediaType: "application/json",
        },
        tables: {
            path: "manifest/tables.json",
            digest: "0".repeat(64),
            size: 2,
            mediaType: "application/json",
        },
        outputs: {},
        exports: {},
    },
    interface: "0".repeat(64),
    outputs: {},
} as const;

test("read Destack package builds", async () => {
    // read a package's manifest, then an npm unit's
    const destack = BuildManifest.parse({
        ...FIELDS,
        package: {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
    });
    const npm = BuildManifest.parse({
        ...FIELDS,
        package: { name: "zod", version: "4.6.5", integrity: "sha512-fixture" },
    });

    expect([
        BuildManifest.package(destack),
        await refusal(Promise.resolve().then(() => BuildManifest.package(npm))),
    ]).toEqual([
        {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
        [
            "BAD_REQUEST",
            "BUILD_INVALID",
            "'zod@4.6.5' is invalid: an npm package build, not a Destack package build",
        ],
    ]);
});

test("digest the manifest beside its format", async () => {
    // compare the digest beside the tag: a changed shape takes a raised number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await MANIFEST_FORMAT.describe(toJsonShape(BuildManifest), crypto)).toEqual({
        format: "destack.package.manifest/13",
        oldest: 13,
        digest: "3da7cea157d2c4c324d951689048598be8c2e332cf596ad2f0222fb5c1f6d10b",
    });
});
