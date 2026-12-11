import { testSimulation } from "@destack/test/world";
import { toJsonShape } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { MANIFEST_FORMAT, BuildManifest } from "./manifest.ts";
import { writeManifest } from "./canonical.ts";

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
        shares: [],
        package: {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
    });
    const npm = BuildManifest.parse({
        ...FIELDS,
        shares: [],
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
        digest: "769e2bea73631146c1c9053adba00f02549b2d21990fa78d3e55f935ef44ea22",
    });
});

test("read a manifest stored in format 14 in format 16", () => {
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

    // read it parsed and deserialized: format 16, its scenario page serving no fixture apps, sharing nothing
    const upgraded = {
        ...stored,
        format: "destack.package.manifest/16",
        shares: [],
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

test("write a manifest in format 15 for stores of the release before", () => {
    // write a build sharing solid-js in the current shape
    const { format: _format, ...fields } = FIELDS;
    const manifest = BuildManifest.parse({
        ...fields,
        format: "destack.package.manifest/16",
        package: {
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        },
        shares: ["solid-js"],
    });
    const bytes = writeManifest(manifest);

    // store format 15 without the shares, and read it back sharing nothing
    const { shares: _shares, ...stored } = manifest;
    expect([JSON.parse(new TextDecoder().decode(bytes)), BuildManifest.deserialize(bytes)]).toEqual(
        [
            { ...stored, format: "destack.package.manifest/15" },
            { ...stored, format: "destack.package.manifest/16", shares: [] },
        ],
    );
});

test("serialize only a written manifest", () => {
    // leave read manifests without a serializer, as a build's stored bytes are its identity
    const isSerialized: "serialize" extends keyof typeof BuildManifest ? true : false = false;
    expect([isSerialized, "serialize" in BuildManifest]).toEqual([false, false]);
});
