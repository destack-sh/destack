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

test("read manifests in the format's range", async () => {
    // write the manifest at a number of its format
    const { current, oldest, stem, tag } = MANIFEST_FORMAT;
    const read = (number: number) => {
        const written = { ...FIELDS, format: `${stem}/${number}` };

        return BuildManifest.deserialize(new TextEncoder().encode(JSON.stringify(written))).format;
    };

    // read the range's ends, and refuse the numbers beside it
    expect([
        read(oldest),
        read(current),
        await refusal(() => read(oldest - 1)),
        await refusal(() => read(current + 1)),
    ]).toEqual([
        `${stem}/${oldest}`,
        tag,
        [
            "BAD_REQUEST",
            "BUILD_INVALID",
            `manifest is invalid: its format is '${stem}/${oldest - 1}', not '${tag}'`,
        ],
        [
            "BAD_REQUEST",
            "BUILD_INVALID",
            `manifest is invalid: its format is '${stem}/${current + 1}', not '${tag}'`,
        ],
    ]);
});

test("digest the manifest beside its format", async () => {
    // compare the digest beside the tag: a changed shape takes a raised number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await MANIFEST_FORMAT.describe(toJsonShape(BuildManifest), crypto)).toEqual({
        format: "destack.package.manifest/10",
        oldest: 10,
        digest: "ddc0351b14aec7934a0fe1cc0116cd7b434614317721130ab4f3a82d11068888",
    });
});
