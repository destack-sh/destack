import { testSimulation } from "@destack/test/world";
import { dirname, join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { Digest, found } from "@destack/schema";
import { PackageVersion } from "../definition/package.ts";
import { PackageError } from "../error/error.ts";
import { MemoryBuild } from "./memory.ts";
import { BuildListCache, BuildReader } from "./reader.ts";
import { BuildWriter } from "./writer.ts";

/** The package whose builds the reader opens. */
const app = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-000000000002",
    name: "@example/app",
    version: "2026.9.0",
});

test("refuse mismatched files", async () => {
    // serve a build's file as other bytes of its length, then as longer bytes
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const source = new TextEncoder().encode("export {};\n");
    const build = await MemoryBuild.write(
        new Map([["src/notes.js", source]]),
        { package: app, role: "app" },
        crypto,
    );
    const serving = (bytes: Uint8Array<ArrayBuffer>) =>
        new BuildReader(
            build.bytes,
            (path) =>
                path === "src/notes.js"
                    ? Promise.resolve(new Blob([bytes]).stream())
                    : build.stream(path),
            crypto,
            new BuildListCache(),
        );
    const changed = new TextEncoder().encode("export {}!\n");
    const longer = new TextEncoder().encode("export {};\nexport {};\n");

    // refuse each, and a path the build does not list
    expect([
        await refusal(serving(changed).load("src/notes.js")),
        await refusal(serving(longer).load("src/notes.js")),
        await refusal(build.load("src/missing.js")),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "FILE_INVALID",
            "file 'src/notes.js' is invalid: its digest does not match",
        ],
        ["BAD_REQUEST", "FILE_INVALID", "file 'src/notes.js' is invalid: its size does not match"],
        ["BAD_REQUEST", "FILE_INVALID", "package file 'src/missing.js' is invalid: not listed"],
    ]);
});

test("open remote builds safely", async () => {
    // serve a build's manifest and its distributed files over a fake endpoint
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const content = new TextEncoder().encode("export {};");
    const build = await MemoryBuild.write(
        new Map([["src/index.js", content]]),
        { package: app, role: "app" },
        crypto,
    );
    const bytes = new Uint8Array(
        await new Response(await build.stream("manifest.json")).arrayBuffer(),
    );
    const files = await Promise.all(
        (await build.references()).map(
            async (file) =>
                [
                    `https://registry.example/build/files/${file.path}`,
                    await build.load(file.path),
                ] as const,
        ),
    );
    const served = new Map([["https://registry.example/build/manifest.json", bytes], ...files]);
    const fetch = async (input: URL) => {
        const body = served.get(input.href);

        return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
    };
    const digest = await Digest.of(bytes, crypto);

    // read the manifest and a file below the base, which gains its trailing slash
    const reader = await BuildReader.open(
        { manifest: digest, url: "https://registry.example/build" },
        fetch,
        crypto,
        new BuildListCache(),
    );
    expect([reader.manifest, await reader.load("src/index.js")]).toEqual([build.manifest, content]);

    // refuse a manifest of other bytes, an address with credentials and a failed read
    expect(
        await refusal(
            BuildReader.open(
                {
                    manifest: await Digest.of(content, crypto),
                    url: "https://registry.example/build/",
                },
                fetch,
                crypto,
                new BuildListCache(),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        "file 'manifest.json' is invalid: its digest does not match",
    ]);
    expect(
        await refusal(
            BuildReader.open(
                { manifest: digest, url: "https://user:secret@registry.example/build/" },
                fetch,
                crypto,
                new BuildListCache(),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        "package URL is invalid: must be HTTP without credentials, query or fragment",
    ]);
    expect(
        await refusal(
            BuildReader.open(
                { manifest: digest, url: "https://registry.example/missing/" },
                fetch,
                crypto,
                new BuildListCache(),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        "package read failed: HTTP 404 at https://registry.example/missing/manifest.json",
    ]);
});

test("read lists once", async () => {
    // build an app declaring one declaration, and fail its first read of the file list
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const build = await MemoryBuild.of(
        app,
        [
            {
                kind: "feature",
                kindPackageId: app.id,
                name: "export",
                description: { label: "Export" },
            },
        ],
        crypto,
    );
    const loaded: string[] = [];
    let isFailing = true;
    const reader = new BuildReader(
        build.bytes,
        async (path) => {
            loaded.push(path);
            if (path === build.manifest.lists.files.path && isFailing) {
                isFailing = false;
                throw PackageError.of(
                    "FILE_INVALID",
                    `package file '${path}' is invalid: its read failed`,
                );
            }

            return await build.stream(path);
        },
        crypto,
        new BuildListCache(),
    );
    const { lists } = build.manifest;
    expect(await refusal(reader.files())).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        `package file '${lists.files.path}' is invalid: its read failed`,
    ]);

    // read every list and the declarations twice, loading each file once after the failed read
    const read = () => Promise.all([reader.files(), reader.declarations()]);
    const first = await read();
    const second = await read();
    expect(loaded.toSorted()).toEqual(
        [lists.files.path, lists.files.path, lists.declarations.path].toSorted(),
    );

    // answer the second reads with the first reads' lists, deriving the same declarations
    expect([second[0] === first[0], second[1]]).toEqual([true, first[1]]);
});

test("refuse a declaration of another package", async () => {
    // write a build by hand whose declaration another package stamps
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const other = { ...app, id: "package-019f5530-8000-7000-8000-0000000000f8" };
    const build = await MemoryBuild.of(
        app,
        [
            {
                kind: "feature",
                kindPackageId: app.id,
                name: "export",
                description: { label: "Export", package: PackageVersion.parse(other) },
            },
        ],
        crypto,
    );
    expect(await refusal(build.declarations())).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        `declaration 'export' is invalid: another package than '${app.name}' declares it`,
    ]);
});

test("share frozen parsed lists", async () => {
    // open the same build twice over one cache, counting the loads of its file list
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const build = await MemoryBuild.of(app, [], crypto);
    const lists = new BuildListCache();
    const loaded: string[] = [];
    const open = () =>
        new BuildReader(
            build.bytes,
            async (path) => {
                loaded.push(path);

                return await build.stream(path);
            },
            crypto,
            lists,
        );

    // read the file list through both readers, loading it once, and refuse changing it
    const [first, second] = [await open().files(), await open().files()];
    const path = build.manifest.lists.files.path;
    expect({
        loads: loaded.filter((each) => each === path).length,
        isShared: first === second,
        isFrozen: Object.isFrozen(first),
    }).toEqual({ loads: 1, isShared: true, isFrozen: true });
});

test("forget the least recently read lists with their derived values", async () => {
    // read and derive three lists of 1.5 MiB, a value and a derived one each
    const lists = new BuildListCache();
    const runs: string[] = [];
    const deriver = {};
    const take = async (name: string) => {
        const file = {
            path: `${name}.json`,
            size: 1.5 * 1024 * 1024,
            digest: Digest.parse(name.repeat(64)),
            mediaType: "application/json",
        };
        const value = await lists.derive(file, "app@1", deriver, async () => {
            runs.push(`derive ${name}`);

            return await lists.read(file, async () => {
                runs.push(`read ${name}`);

                return [name];
            });
        });

        return value;
    };
    const first = await take("a");
    const again = await take("a");
    const second = await take("b");

    // forget the first list for the second, then read it anew
    const third = await take("a");
    expect({ first, isKept: first === again, second, third, runs }).toEqual({
        first: ["a"],
        isKept: true,
        second: ["b"],
        third: ["a"],
        runs: ["derive a", "read a", "derive b", "read b", "derive a", "read a"],
    });
});

test("read a directory build", async () => {
    // write a build with one file into a directory
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const { files } = world;
    const directory = await files.makeTemporaryDirectory("read-build-");
    const writer = new BuildWriter(
        {
            write: async (path, bytes) => {
                await files.mkdir(dirname(join(directory, path)), { recursive: true });
                await files.writeFile(join(directory, path), bytes);
            },
        },
        world.crypto,
    );
    await writer.write("output/bun/index.js", new TextEncoder().encode("export {};\n"));
    const written = await writer.finish({
        destack: "2026.11.0",
        singletons: [],
        role: "app",
        sideEffects: true,
        package: PackageVersion.parse({
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            name: "@example/notes",
            version: "2026.9.0",
        }),
    });

    // read it back through the directory
    const build = await BuildReader.openDirectory(
        directory,
        files,
        world.crypto,
        new BuildListCache(),
    );
    expect({
        manifest: build.bytes,
        files: (await build.files()).map((file) => file.path),
        bytes: new TextDecoder().decode(await build.load("output/bun/index.js")),
    }).toEqual({ manifest: written, files: ["output/bun/index.js"], bytes: "export {};\n" });
});

/** Encode a module's code as a build file's bytes. */
function moduleBytes(code: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(code);
}

test("keep shared-byte modules", async () => {
    // write a library whose browser and workerd outputs have the same module, and one module only workerd has
    const { crypto } = testSimulation().environment("test");
    const output = {
        emit: true,
        workloads: {},
        views: {},
        exports: {},
        peers: {},
    } as const;
    const shared = moduleBytes("export const web = 1;");
    const kit = await MemoryBuild.write(
        new Map([
            ["output/browser/web.js", shared],
            ["output/workerd/web.js", shared],
            ["output/workerd/server.js", moduleBytes("export const server = 1;")],
        ]),
        {
            role: "library",
            package: { name: "@example/kit", version: "1.0.0", integrity: "sha512-kit" },
            outputs: {
                browser: { ...output, runtime: "browser", directory: "output/browser" },
                workerd: { ...output, runtime: "workerd", directory: "output/workerd" },
            },
        },
        crypto,
    );

    // reach only the browser's copy
    const digest = await kit.digest();
    const unreached = await kit.unused(
        await kit.files(),
        new Set([`${digest}/output/browser/web.js`]),
    );

    // leave out the workerd-only module alone, keeping the shared bytes the browser's copy needs
    const paths = new Map((await kit.files()).map((file) => [file.digest, file.path]));
    expect([...unreached].map((each) => found(paths, each))).toEqual(["output/workerd/server.js"]);
});
