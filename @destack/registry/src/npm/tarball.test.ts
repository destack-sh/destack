import { TestBuildStore } from "@destack/build/test";
import { BlobUpload } from "@destack/db/database";
import { type Compression, Pipe } from "@destack/environment";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { BuildImage } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import { PackageModule, PackageVersion } from "@destack/package";
import { type Digest, nth, present, Version } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { NpmTarball } from "./tarball.ts";

/** The app the fixture build releases. */
const NOTES = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-0000000000a1",
    name: "@example/notes",
    version: "2026.11.3",
});

/** The library the fixture build links. */
const OBJECT = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-0000000000a2",
    name: "@destack/object",
    version: "2026.11.2",
});

/** Encode text as a file's bytes. */
function bytes(text: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(text);
}

test("write an image's root build as an archive", async () => {
    // store a package that depends on a workspace package and an npm one, in an image with the first
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto, compression } = environment;
    await using store = await TestBuildStore.create(environment);
    // build the package file without its version, as build content has it
    const authored = {
        name: "@example/notes",
        exports: { "./package": "./src/package.ts" },
        dependencies: { "@destack/object": "workspace:*", zod: "4.1.0" },
        peerDependencies: { "@destack/test": "workspace:*" },
        peerDependenciesMeta: { "@destack/test": { optional: true } },
        devDependencies: { "@destack/test": "workspace:*" },
        engines: { bun: ">=1.5.0", destack: ">=2026.11.0" },
    };
    const root = await store.put(
        await MemoryBuild.write(
            new Map([
                ["src/package.ts", bytes("export {};\n")],
                ["package.json", bytes(`${JSON.stringify(authored)}\n`)],
            ]),
            { package: NOTES, role: "app" },
            crypto,
        ),
    );
    const linked = await store.put(
        await MemoryBuild.write(
            new Map([["package.json", bytes("{}\n")]]),
            { package: OBJECT, role: "library" },
            crypto,
        ),
    );
    const image = await store.putImage(
        BuildImage.of(root, { [root]: { "@destack/object": linked }, [linked]: {} }),
    );

    // write it twice, and read the archive back
    const written = await NpmTarball.write(store, image, environment);
    const again = await NpmTarball.write(store, image, environment);
    const archived = await store.blobs.bytes(written.tarball);
    const read: [string, string][] = [];
    const archive = Pipe.through(new Blob([archived]).stream(), compression.decompress("gzip"));
    for await (const entry of Tarball.read(archive)) {
        read.push([entry.path, new TextDecoder().decode(await TarballEntry.bytes(entry))]);
    }

    // release the package file at the build's version and engine
    const engine = Version.release((await store.get(root)).destack);
    const released = {
        ...authored,
        version: NOTES.version,
        dependencies: { "@destack/object": "latest", zod: "4.1.0" },
        peerDependencies: { "@destack/test": "*" },
        devDependencies: { "@destack/test": "latest" },
        engines: { bun: ">=1.5.0", destack: `>=${engine}` },
    };
    expect({
        read,
        listed: written.listed,
        again,
    }).toEqual({
        read: [
            ["package/destack.package.js", PackageModule.source(NOTES)],
            ["package/package.json", `${JSON.stringify(released, null, 4)}\n`],
            ["package/src/package.ts", "export {};\n"],
        ],
        listed: {
            manifest: {
                dependencies: released.dependencies,
                peerDependencies: released.peerDependencies,
                peerDependenciesMeta: authored.peerDependenciesMeta,
                engines: released.engines,
            },
            integrity: `sha512-${new Uint8Array(await crypto.digest("SHA-512", archived)).toBase64()}`,
        },
        again: written,
    });
});

/** Read a stored archive's files by path. */
async function filesOf(store: TestBuildStore, digest: Digest, compression: Compression) {
    const stored = new Blob([await store.blobs.bytes(digest)]).stream();
    const files = new Map<string, string>();
    for await (const entry of Tarball.read(Pipe.through(stored, compression.decompress("gzip")))) {
        files.set(entry.path, new TextDecoder().decode(await TarballEntry.bytes(entry)));
    }

    return files;
}

test("write equal archives however the files lie", async () => {
    // build a package of 400 files of 40 KiB, more bytes than a batch reads ahead
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto, compression } = environment;
    const sources = new Map<string, string>();
    for (let index = 0; index < 400; index++) {
        sources.set(`src/module-${index}.ts`, `export const line = ${index};\n`.repeat(1400));
    }

    // add a copy of one file, and two empty files
    sources.set("src/copy.ts", present(sources.get("src/module-7.ts"), "the seventh module"));
    sources.set("src/empty.ts", "");
    sources.set("styles/empty.css", "");
    const files = new Map([...sources].map(([path, text]) => [path, bytes(text)] as const));
    files.set("package.json", bytes(`${JSON.stringify({ name: NOTES.name })}\n`));
    const build = await MemoryBuild.write(files, { package: NOTES, role: "app" }, crypto);

    // archive it from a store with a pack for each file, and from one with its files in one pack
    const written = await Promise.all(
        [[...files.values()], []].map(async (first) => {
            await using store = await TestBuildStore.create(environment);
            for (const file of first.toReversed()) {
                await store.blobs.put([await BlobUpload.bytes(file, crypto)]);
            }
            const root = await store.put(build);
            const image = await store.putImage(BuildImage.of(root, { [root]: {} }));
            const { tarball, listed } = await NpmTarball.write(store, image, environment);
            const archived = await filesOf(store, tarball, compression);
            archived.delete("package/package.json");
            archived.delete(`package/${PackageModule.path}`);

            return { tarball, listed, archived };
        }),
    );

    // give both the same archive, with each source at its own path
    const [first, second] = written;
    expect([first, first?.archived]).toEqual([
        second,
        new Map([...sources].map(([path, text]) => [`package/${path}`, text])),
    ]);
});

test("refuse a read that omits or swaps files", async () => {
    // store a package of three files
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using store = await TestBuildStore.create(environment);
    const files = new Map([
        ["package.json", bytes(`${JSON.stringify({ name: NOTES.name })}\n`)],
        ["src/a.ts", bytes("export const a = 1;\n")],
        ["src/b.ts", bytes("export const b = 2;\n")],
    ]);
    const build = await MemoryBuild.write(
        files,
        { package: NOTES, role: "app" },
        environment.crypto,
    );
    const root = await store.put(build);
    const image = await store.putImage(BuildImage.of(root, { [root]: {} }));

    // archive it from reads that omit the first or the last file, or swap both
    const refusals: unknown[] = [];
    for (const order of [[1], [0], [1, 0]]) {
        const reading = {
            image: store.image.bind(store),
            get: store.get.bind(store),
            contents: store.contents.bind(store),
            blobs: store.blobs,
            read: (objects: Parameters<TestBuildStore["read"]>[0]) =>
                store.read(order.map((index) => nth(objects, index))),
        };
        refusals.push(await refusal(NpmTarball.write(reading, image, environment)));
    }

    // refuse each by the file or the count that differs
    const mismatch = "file 'src/a.ts' is invalid: its digest does not match";
    const omission = "npm tarball is invalid: has 1 of 2 files";
    expect(refusals).toEqual([
        ["BAD_REQUEST", "FILE_INVALID", mismatch],
        ["BAD_REQUEST", "TARBALL_INVALID", omission],
        ["BAD_REQUEST", "FILE_INVALID", mismatch],
    ]);
});
