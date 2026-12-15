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
        states: {},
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
        singletons: [],
        package: {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
    });
    const npm = BuildManifest.parse({
        ...FIELDS,
        singletons: [],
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
        format: "destack.package.manifest/1",
        oldest: 1,
        digest: "7184ee9e877d93ed482569b88aa966b428bf27c2721bb78b0b210dc4846de6e3",
    });
});
