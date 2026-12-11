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
        format: "destack.package.manifest/15",
        oldest: 14,
        digest: "8699f74eabedff4adbc76d1d6339d212bc8428040e3aeceae1f2df2f8c3d5734",
    });
});

test("read a manifest stored in format 14 in format 15", () => {
    // store a format 14 build with a scenario page and a server output
    const output = {
        emit: true,
        workloads: {},
        views: {},
        peers: {},
    };
    const page = { entrypoint: "browser/scenario.js", stylesheets: ["browser/scenario.css"] };
    const stored = {
        ...FIELDS,
        format: "destack.package.manifest/14",
        package: {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
        outputs: {
            browser: { ...output, runtime: "browser", directory: "browser", scenario: page },
            bun: { ...output, runtime: "bun", directory: "bun" },
        },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(stored));

    // read it parsed and deserialized: format 15, its scenario page serving no fixture apps
    const upgraded = {
        ...stored,
        format: "destack.package.manifest/15",
        outputs: {
            browser: { ...stored.outputs.browser, scenario: { ...page, fixtures: [] } },
            bun: stored.outputs.bun,
        },
    };
    expect([
        BuildManifest.parse(BuildManifest.upgrade(stored)),
        BuildManifest.deserialize(bytes),
    ]).toEqual([upgraded, upgraded]);
});
