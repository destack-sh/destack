import { testEngine } from "../test/engine.ts";
import { testSimulation } from "../test/world.ts";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BuildCopy, Compiler, type PackageBuildOptions } from "../index.ts";
import { BuildManifest, type BuildReader } from "@destack/package/manifest";
import { request } from "../../tests/fixture/library/request.ts";
import {
    expectFiles,
    importBuilt,
    isNoteModule,
    type NoteModule,
} from "../../tests/fixture/fixture.ts";
import { present } from "@destack/schema";
import { LocalBuildStore } from "../store/local.ts";
import { Toolchain } from "@destack/check/toolchain";

/** The real time the shutdown test's compiler waits to exit after its input ends. */
const SHUTDOWN_MILLISECONDS = 300;

/** The real time a compiler may take to close warm bundles and exit: four times 115 ms. */
const CLOSE_MILLISECONDS = 500;

/** How long a cancelled build runs before it aborts: well inside the library's build. */
const CANCEL_MILLISECONDS = 100;

test("rebuild edited source", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const fixture = new URL("../../tests/fixture/library/", import.meta.url);
    const directory = await files.makeTemporaryDirectory("build-library-");
    const source = join(directory, "source");
    const destination = join(directory, "build");
    const library = { ...request, directory: source };

    try {
        // compile a real package
        await files.copy(fileURLToPath(new URL("source/", fixture)), source);
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(source, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });
        const { build } = await builder.build(library);

        // rebuild unchanged, edited, and restored source with the same compiler
        const { build: unchanged } = await builder.build(library);
        expect(unchanged.manifest).toEqual(build.manifest);
        await expectFiles(unchanged, build);
        const notePath = join(source, "src/note.ts");
        const note = await files.readTextFile(notePath);
        await files.writeTextFile(
            notePath,
            note
                .replace("complete: boolean", "complete: true")
                .replace("complete: false", "complete: true"),
        );
        const { build: edited } = await builder.build(library);
        const editDirectory = join(directory, "edited");
        await edited.writeDirectory(editDirectory, files);
        const editedModule = await importNotes(editDirectory, await rootExport(edited, "library"));
        expect(editedModule.createNote("Edited")).toEqual({ title: "Edited", complete: true });
        await files.writeTextFile(notePath, note);
        const { build: restoredSource } = await builder.build(library);
        expect(restoredSource.manifest).toEqual(build.manifest);
        await expectFiles(restoredSource, build);

        // remove source access before loading the distributed package
        await build.writeDirectory(destination, files);
        await files.remove(source, { recursive: true });
        const restored = await BuildCopy.read(destination, environment);
        expect(restored.manifest).toEqual(build.manifest);

        // preserve an existing distribution when the caller repeats a write
        expect(await refusal(build.writeDirectory(destination, files))).toEqual([
            "CONFLICT",
            "FILE_EXISTS",
            `cannot create ${destination}: EEXIST`,
        ]);
        expect((await BuildCopy.read(destination, environment)).manifest).toEqual(build.manifest);

        // refuse writing a file of a restored copy whose bytes of the same size no longer match its digest
        await using copied = await BuildCopy.restore(
            store,
            await build.digest(),
            join(directory, "copied"),
        );
        const entry = await rootExport(build, "library");
        const changed = present(
            (await copied.reader.references()).find((file) => file.path !== entry),
            "a distributed file besides the library",
        );
        const original = await files.readFile(join(copied.directory, changed.path));
        const flipped = Uint8Array.from(original, (byte, index) => (index === 0 ? byte ^ 1 : byte));
        await files.writeFile(join(copied.directory, changed.path), flipped);
        const corrupted = join(directory, "corrupted");
        expect(await refusal(copied.reader.writeDirectory(corrupted, files))).toEqual([
            "BAD_REQUEST",
            "FILE_INVALID",
            `file '${changed.path}' is invalid: its digest does not match`,
        ]);
        await files.writeFile(join(copied.directory, changed.path), original);

        // leave no published manifest when an output cannot be written
        const failed = join(directory, "failed");
        await files.remove(join(copied.directory, await rootExport(build, "library")));
        const removed = join(copied.directory, await rootExport(build, "library"));
        expect(await refusal(copied.reader.writeDirectory(failed, files))).toEqual([
            "NOT_FOUND",
            "FILE_NOT_FOUND",
            `cannot open ${removed}: ENOENT`,
        ]);
        expect(await refusal(files.readFile(join(failed, "manifest.json")))).toEqual([
            "NOT_FOUND",
            "FILE_NOT_FOUND",
            `cannot read ${join(failed, "manifest.json")}: ENOENT`,
        ]);

        const module = await importNotes(destination, await rootExport(restored.reader, "library"));
        expect(module.createNote("A note")).toEqual({ title: "A note", complete: false });

        // preserve the retained distribution on disposal
        await restored[Symbol.asyncDispose]();
        expect((await BuildCopy.read(destination, environment)).manifest).toEqual(
            restored.manifest,
        );
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("record the Destack version", async () => {
    // build the library at a release version, with and without the toolchain in the release
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-stamp-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const toolchain = import.meta.destack.package;
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        const library = { ...request, directory: source };
        const { build: alone } = await builder.build({
            ...library,
            versions: { [name]: "2026.11.0" },
        });
        const { build: released } = await builder.build({
            ...library,
            versions: { [name]: "2026.11.0", [toolchain.name]: "2026.11.0" },
        });

        // record the release's toolchain version, else the toolchain's own
        expect([alone.manifest.destack, released.manifest.destack]).toEqual([
            toolchain.version,
            "2026.11.0",
        ]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("build one content at every version", async () => {
    // build the library, reading its package, at two versions
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("build-version-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const note = join(source, "src/note.ts");
    const read = "\nexport const own = import.meta.destack.package.name;\n";
    await files.writeTextFile(note, (await files.readTextFile(note)) + read);
    const name = "@example/build-library";
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        const library = { ...request, directory: source };
        const { build: first } = await builder.build({
            ...library,
            versions: { [name]: "2026.11.0" },
        });
        const { build: second } = await builder.build({
            ...library,
            versions: { [name]: "2026.11.1" },
        });

        // keep the versions in the manifests alone, the content and its files the same
        const listed = async (built: typeof first) =>
            (await built.files()).map((file) => [file.path, file.digest]);
        expect({
            versions: [first.manifest.package.version, second.manifest.package.version],
            isSameContent:
                (await BuildManifest.content(first.manifest, crypto)) ===
                (await BuildManifest.content(second.manifest, crypto)),
            isSameFiles:
                JSON.stringify(await listed(first)) === JSON.stringify(await listed(second)),
        }).toEqual({
            versions: ["2026.11.0", "2026.11.1"],
            isSameContent: true,
            isSameFiles: true,
        });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("rebuild warm in development", async () => {
    // compile the library in development, stamped at the development version
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-develop-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const developing = {
        ...request,
        directory: source,
        mode: "development",
        isWarm: true,
        versions: { [name]: import.meta.destack.package.version },
    } satisfies PackageBuildOptions;
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        // build, then edit a module and build at once, before any watcher could settle
        const { build: first } = await builder.build(developing);
        const notePath = join(source, "src/note.ts");
        const note = await files.readTextFile(notePath);
        await files.writeTextFile(
            notePath,
            note
                .replace("complete: boolean", "complete: true")
                .replace("complete: false", "complete: true"),
        );
        const { build: edited } = await builder.build(developing);
        const editDirectory = join(directory, "edited");
        await edited.writeDirectory(editDirectory, files);
        const editedModule = await importNotes(editDirectory, await rootExport(edited, "library"));

        // restore the module and build at once, back to the first build's output
        await files.writeTextFile(notePath, note);
        const { build: restored } = await builder.build(developing);
        expect([editedModule.createNote("Edited"), restored.manifest]).toEqual([
            { title: "Edited", complete: true },
            first.manifest,
        ]);
        await expectFiles(restored, first);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("rebuild warm after a failed build", async () => {
    // compile the library in development
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-develop-failed-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const developing = {
        ...request,
        directory: source,
        mode: "development",
        isWarm: true,
        versions: { [name]: import.meta.destack.package.version },
    } satisfies PackageBuildOptions;
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        // export a module beside the notes, and build
        const indexPath = join(source, "src/index.ts");
        const index = await files.readTextFile(indexPath);
        await files.writeTextFile(join(source, "src/title.ts"), 'export const title = "Moved";\n');
        await files.writeTextFile(indexPath, `${index}export { title } from "./title.ts";\n`);
        await builder.build(developing);

        // move the module out from under its import, which fails the build
        await files.rename(join(source, "src/title.ts"), join(source, "src/heading.ts"));
        const failure = await refusal(builder.build(developing));

        // point the import at the moved module, which builds again
        await files.writeTextFile(indexPath, `${index}export { title } from "./heading.ts";\n`);
        const { build: moved } = await builder.build(developing);
        const movedDirectory = join(directory, "moved");
        await moved.writeDirectory(movedDirectory, files);
        const module = await importBuilt(movedDirectory, await rootExport(moved, "library"));
        expect([failure, "title" in module ? module.title : undefined]).toEqual([
            [
                "BAD_REQUEST",
                "BUNDLE_INVALID",
                "src/index.ts:2:23: [UNRESOLVED_IMPORT] Could not resolve './title.ts' in src/index.ts",
            ],
            "Moved",
        ]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("rebuild warm after a missing export", async () => {
    // compile the library in development
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-develop-export-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const developing: PackageBuildOptions = {
        ...request,
        outputs: { library: { kind: "module", runtime: "browser" } },
        directory: source,
        mode: "development",
        isWarm: true,
        versions: { [name]: import.meta.destack.package.version },
    };
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        // export a module beside the notes, and build
        const indexPath = join(source, "src/index.ts");
        const titlePath = join(source, "src/title.ts");
        const index = await files.readTextFile(indexPath);
        await files.writeTextFile(titlePath, 'export const title = "Title";\n');
        await files.writeTextFile(indexPath, `${index}export { title } from "./title.ts";\n`);
        await builder.build(developing);

        // import a name the module does not export yet, which fails the build
        await files.writeTextFile(indexPath, `${index}export { heading } from "./title.ts";\n`);
        const failure = await refusal(builder.build(developing));

        // export the name from the module alone, which builds again
        await files.writeTextFile(titlePath, 'export const heading = "Heading";\n');
        const { build: fixed } = await builder.build(developing);
        const fixedDirectory = join(directory, "fixed");
        await fixed.writeDirectory(fixedDirectory, files);
        const module = await importBuilt(fixedDirectory, await rootExport(fixed, "library"));
        expect([failure[1], "heading" in module ? module.heading : undefined]).toEqual([
            "BUNDLE_INVALID",
            "Heading",
        ]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("write server assets", async () => {
    // compile the library for bun in development, importing an image
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-develop-server-assets-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const developing = {
        directory: source,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        outputs: request.outputs,
        mode: "development",
        versions: { [name]: import.meta.destack.package.version },
    } as const;
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    // build, reading each output asset by its path without its hash and its size
    const build = async () => {
        const { build: built } = await builder.build(developing);
        const assets = (await built.files()).filter((file) =>
            /^output\/library\/assets?\/[^/]*(?<!\.map)$/u.test(file.path),
        );
        const read = await Promise.all(
            assets.map(async (file) => {
                const bytes = await built.load(file.path);

                return [
                    unhashed(file.path.slice("output/library/".length)),
                    bytes.byteLength,
                ] as const;
            }),
        );

        return Object.fromEntries(read);
    };

    try {
        // import the image, edit the script beside it, then drop the import
        const note = await files.readTextFile(join(source, "src/note.ts"));
        const write = (path: string, text: string) => files.writeTextFile(join(source, path), text);
        await files.writeFile(join(source, "src/logo.png"), new Uint8Array(3000).fill(9));
        const imported = `import logo from "./logo.png";\nexport const image = logo;\n${note}`;
        await write("src/note.ts", imported);
        const first = await build();
        await write("src/note.ts", `${imported}\n// edited\n`);
        const edited = await build();
        await write("src/note.ts", note);
        const dropped = await build();

        // expect the image in both builds that import it, and in none after
        const logo = { "asset/logo-*.png": 3000 };
        expect([first, edited, dropped]).toEqual([logo, logo, {}]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("build generated sources without source maps", async () => {
    // compile the library with a generated module
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-generated-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const definition = await files.readTextFile(join(source, "destack.json"));
    const generated = definition.replace('"runtimes"', '"generated": ["src/shape.ts"], "runtimes"');
    await files.writeTextFile(join(source, "destack.json"), generated);
    await files.writeTextFile(join(source, "src/shape.ts"), "export default { sides: 4 };\n");
    const index = await files.readTextFile(join(source, "src/index.ts"));
    const loader = 'export const shape = () => import("./shape.ts");\n';
    await files.writeTextFile(join(source, "src/index.ts"), `${index}${loader}`);
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        // build, then read the output's files and the generated chunk
        const { build } = await builder.build({
            directory: source,
            dependencies: {},
            links: {},
            engine: await testEngine(),
            outputs: request.outputs,
            mode: "release",
            isMapped: true,
            versions: { "@example/build-library": import.meta.destack.package.version },
        });
        const paths = (await build.files())
            .map((file) => unhashed(file.path))
            .filter((path) => path.startsWith("output/library/"));
        const maps = await store.maps(await build.digest());
        const mapTexts = await Promise.all(
            [...maps.values()].map(async (load) => new TextDecoder().decode(await load())),
        );
        const shape = present(
            (await build.files()).find((file) => file.path.includes("/shape-")),
            "the generated chunk",
        );
        const code = new TextDecoder().decode(await build.load(shape.path)).trim();

        // expect no maps in build files and attached maps for authored modules only, without sourcesContent
        expect({
            paths: paths.toSorted(),
            maps: [...maps.keys()].toSorted(),
            hasSourcesContent: mapTexts.some((text) => text.includes('"sourcesContent"')),
            last: code.split("\n").at(-1),
        }).toEqual({
            paths: [
                "output/library/chunk/rolldown-runtime-*.js",
                "output/library/chunk/shape-*.js",
                "output/library/src/index.js",
                "output/library/src/note.js",
            ],
            maps: ["output/library/src/index.js", "output/library/src/note.js"],
            hasSourcesContent: false,
            last: "export { shape_default as default };",
        });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("write warm assets", async () => {
    // compile the library for the browser in development
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-develop-assets-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const name = "@example/build-library";
    const developing = {
        directory: source,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        outputs: { library: { ...request.outputs.library, runtime: "browser" } },
        mode: "development",
        isWarm: true,
        versions: { [name]: import.meta.destack.package.version },
    } as const;
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    // build, reading each output asset by its path without its hash: a text's content, else its size
    const decoder = new TextDecoder();
    const build = async () => {
        const { build: built } = await builder.build(developing);
        const assets = (await built.files()).filter((file) =>
            /^output\/library\/assets?\/[^/]*(?<!\.map)$/u.test(file.path),
        );
        const read = await Promise.all(
            assets.map(async (file) => {
                const bytes = await built.load(file.path);
                const path = unhashed(file.path.slice("output/library/".length));
                const isText = /\.(?:css|js)$/u.test(path);
                const text = isText ? unhashed(decoder.decode(bytes).trim()) : bytes.byteLength;

                return [path, text] as const;
            }),
        );

        return Object.fromEntries(read);
    };

    try {
        // style the notes with an imported partial and a font, then edit the script and the partial
        const note = await files.readTextFile(join(source, "src/note.ts"));
        const write = (path: string, text: string) => files.writeTextFile(join(source, path), text);
        await files.writeFile(join(source, "src/font.woff2"), new Uint8Array(5000).fill(7));
        await write("src/base.css", ".base { margin: 0; }\n");
        await write(
            "src/note.css",
            '@import "./base.css";\n.note { background: url(./font.woff2); }\n',
        );
        await write("src/note.ts", `import "./note.css";\n${note}`);
        const styled = await build();
        await write("src/note.ts", `import "./note.css";\n${note}\n// edited\n`);
        const scripted = await build();
        await write("src/base.css", ".base { margin: 1px; }\n");
        const restyled = await build();

        // edit the partial and the script at once, as a save of two files does
        await write("src/base.css", ".base { margin: 2px; }\n");
        await write("src/note.ts", `import "./note.css";\n${note}\n// edited again\n`);
        const both = await build();

        // drop the import, then import another stylesheet
        await write("src/note.ts", note);
        const unstyled = await build();
        await write("src/card.css", ".card { color: green; }\n");
        await write("src/note.ts", `import "./card.css";\n${note}`);
        const carded = await build();

        // start a worker, edit the script beside it, edit the worker and a module it shares, then drop it
        const worker = `export const echo = () =>\n    new Worker(new URL("./echo.worker.ts", import.meta.url), { type: "module" });\n`;
        await write("src/echo.worker.ts", "self.postMessage(1);\n");
        await write("src/note.ts", `${note}\n${worker}`);
        const started = await build();
        await write("src/note.ts", `${note}\n${worker}// edited\n`);
        const kept = await build();
        await write("src/echo.worker.ts", "self.postMessage(2);\n");
        const reworked = await build();
        await write("src/count.ts", "export const count = 3;\n");
        await write(
            "src/echo.worker.ts",
            'import { count } from "./count.ts";\nself.postMessage(count);\n',
        );
        await write(
            "src/note.ts",
            `import { count } from "./count.ts";\n${note}\n${worker}export const total = count;\n`,
        );
        const shared = await build();
        await write("src/count.ts", "export const count = 4;\n");
        const recounted = await build();
        await write("src/note.ts", note);
        const stopped = await build();

        // expect each build to write exactly its sources' stylesheets and fonts
        const font = { "asset/font-*.woff2": 5000 };
        const zero = '.base {\n  margin: 0;\n}\n\n.note {\n  background: url("./font-*.woff2");\n}';
        expect([styled, scripted, restyled, both, unstyled, carded]).toEqual([
            { ...font, "asset/note-*.css": zero },
            { ...font, "asset/note-*.css": zero },
            { ...font, "asset/note-*.css": zero.replace("0;", "1px;") },
            { ...font, "asset/note-*.css": zero.replace("0;", "2px;") },
            {},
            { "asset/card-*.css": ".card {\n  color: green;\n}" },
        ]);

        // expect one worker kept across an edit beside it, replaced by its edit and dropped with its import
        const path = "asset/echo.worker-*.js";
        const echo = String(started[path]);
        expect([started, kept, reworked, shared, recounted, stopped]).toEqual([
            { [path]: echo },
            { [path]: echo },
            { [path]: echo.replace("postMessage(1)", "postMessage(2)") },
            { [path]: echo.replace("postMessage(1)", "postMessage(3)") },
            { [path]: echo.replace("postMessage(1)", "postMessage(4)") },
            {},
        ]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("recover from invalid outputs", async () => {
    // build once before any rejected request
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const source = fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url));
    const library = { ...request, directory: source };
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: first } = await builder.build(library);
    expect(
        await refusal(
            builder.build({
                directory: source,
                dependencies: {},
                links: {},
                engine: await testEngine(),
                mode: "release",
                outputs: {},
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "OUTPUT_INVALID",
        "build output set is invalid: a build requires at least one output",
    ]);
    expect(
        await refusal(
            builder.build({
                directory: source,
                dependencies: {},
                links: {},
                engine: await testEngine(),
                mode: "release",
                outputs: { Library: { kind: "module", runtime: "bun" } },
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "OUTPUT_INVALID",
        "output name 'Library' is invalid: must be a valid name",
    ]);

    // build the same package again with the same compiler after rejected requests
    const { build } = await builder.build(library);
    expect(build.manifest).toEqual(first.manifest);
});

test("cancel compilation", async () => {
    // run on the host, as a compiler's deadline bounds the host's time a build takes
    const environment = testHost();
    const directory = fileURLToPath(
        new URL("../../tests/fixture/library/source/", import.meta.url),
    );
    const library = { ...request, directory };
    const controller = new AbortController();
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    // cancel a build once the compiler has it, as the library's build takes over a second
    const pending = builder.build({ ...library, signal: controller.signal });
    void environment.clock.sleep(CANCEL_MILLISECONDS).then(() => controller.abort());
    expect(await refusal(pending)).toEqual([
        "CLIENT_CLOSED_REQUEST",
        "BUILD_CANCELLED",
        "build was cancelled",
    ]);

    // stop a compiler past its deadline, and build again with the same builder
    expect(await refusal(builder.build({ ...library, timeout: 1 }))).toEqual([
        "BAD_GATEWAY",
        "COMPILER_UNREACHABLE",
        "could not finish the build within 1 ms",
    ]);
    const { build: rebuilt } = await builder.build(library);
    expect(rebuilt.manifest.package.name).toBe("@example/build-library");
});

test("close a compiler", async () => {
    // start a compiler that fails a while after the end of its input
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(await files.makeTemporaryDirectory("destack-shutdown-"));
    const script = join(directory, "compiler.ts");
    await files.writeTextFile(
        script,
        `for await (const _chunk of process.stdin) {}
await Bun.sleep(${SHUTDOWN_MILLISECONDS});
process.exit(3);
`,
    );
    const source = fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url));
    await using store = await LocalBuildStore.temporary(environment);
    const builder = await Compiler.start(source, {
        command: {
            executable: environment.process.executable,
            arguments: ["run", "--no-env-file", script],
            read: [directory],
            variables: { DESTACK_VERSION: import.meta.destack.package.version },
        },
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    // close it, reporting the exit status it can know only once the shutdown has run
    try {
        const closing = simulation.wait(builder[Symbol.asyncDispose]());
        expect(await refusal(closing)).toEqual([
            "INTERNAL_SERVER_ERROR",
            "COMPILER_BROKEN",
            "compiler exited ('3'): ''",
        ]);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("close a compiler with warm bundles", async () => {
    // build the library in development, so the compiler keeps its bundles warm
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { clock } = testHost();
    const directory = await files.makeTemporaryDirectory("build-develop-close-");
    const source = join(directory, "source");
    await files.copy(
        fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
        source,
    );
    const developing = {
        ...request,
        directory: source,
        mode: "development",
        isWarm: true,
        versions: { "@example/build-library": import.meta.destack.package.version },
    } satisfies PackageBuildOptions;
    await using store = await LocalBuildStore.temporary(environment);
    const builder = await Compiler.start(source, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });

    try {
        // close its input, timing how long the compiler takes to close its bundles and exit
        await builder.build(developing);
        const started = clock.now();
        await simulation.wait(builder[Symbol.asyncDispose]());
        const closed = clock.now() - started;

        // see it exit cleanly within the bound
        expect(closed).toBeLessThan(CLOSE_MILLISECONDS);
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("compile with an extension", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-extension-"),
    );
    try {
        // write a package whose module reads a constant only its extension writes in
        const contents: Record<string, string> = {
            "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
            "destack.json": JSON.stringify({
                $schema: "https://destack.app/schemas/destack.json",
                id: "package-01996ab0-0000-7000-8000-00000000000e",
                role: "library",
                language: "typescript",
                runtimes: ["bun"],
                build: "./build#greetingExtension",
            }),
            "package.json": JSON.stringify({
                name: "@example/greeting",
                version: "2026.9.0",
                type: "module",
                exports: { ".": "./src/greeting.ts", "./build": "./src/build.ts" },
            }),
            "src/greeting.ts": [
                "/** The greeting the build extension writes in. */",
                "declare const GREETING: string;",
                "",
                "/** The greeting. */",
                "export const greeting: string = GREETING;",
                "",
            ].join("\n"),
            "src/build.ts": [
                "/** Write the greeting into the package's modules. */",
                "export const greetingExtension = {",
                "    transform: () => [",
                "        {",
                '            name: "greeting",',
                "            transform: (code: string) => ({",
                "                code: code.replaceAll('= GREETING', '= \"hello\"'),",
                "                map: null,",
                "            }),",
                "        },",
                "    ],",
                "};",
                "",
            ].join("\n"),
        };
        for (const [path, text] of Object.entries(contents)) {
            await files.mkdir(join(directory, path, ".."), { recursive: true });
            await files.writeTextFile(join(directory, path), text);
        }

        // build the package and read the greeting its extension wrote in
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(directory, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });
        const outputs = { library: { kind: "module", runtime: "bun" } } as const;
        const { build: built } = await builder.build({
            directory: directory,
            dependencies: {},
            links: {},
            engine: await testEngine(),
            mode: "release",
            outputs,
        });
        await built.writeDirectory(join(directory, "build"), files);
        const module = await importBuilt(
            join(directory, "build"),
            await rootExport(built, "library"),
        );
        expect({ ...module }).toEqual({ greeting: "hello" });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("bundle query imports", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-query-"),
    );
    try {
        // write a package whose module imports a dependency's text file through its extension's query
        const contents: Record<string, string> = {
            "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
            "destack.json": JSON.stringify({
                $schema: "https://destack.app/schemas/destack.json",
                id: "package-01996ab0-0000-7000-8000-00000000000f",
                role: "library",
                language: "typescript",
                runtimes: ["bun"],
                build: "./build#shoutExtension",
            }),
            "package.json": JSON.stringify({
                name: "@example/shout",
                version: "2026.9.0",
                type: "module",
                dependencies: { "@example/words": "1.0.0" },
                exports: { ".": "./src/shout.ts", "./build": "./src/build.ts" },
            }),
            "node_modules/@example/words/package.json": JSON.stringify({
                name: "@example/words",
                version: "1.0.0",
            }),
            "node_modules/@example/words/hello.txt": "hello",
            "src/shout.ts": [
                "// @ts-expect-error: the extension loads the query",
                'import hello from "@example/words/hello.txt?shout";',
                "",
                "/** The dependency's word, shouted. */",
                "export const shout: string = hello;",
                "",
            ].join("\n"),
            "src/build.ts": [
                'import { readFileSync } from "node:fs";',
                "",
                "/** Load each `?shout` import as its file's text in capitals. */",
                "export const shoutExtension = {",
                "    transform: () => [",
                "        {",
                '            name: "shout",',
                '            enforce: "pre",',
                "            load: (id: string) =>",
                '                id.endsWith("?shout")',
                "                    ? `export default ${JSON.stringify(",
                '                          readFileSync(id.slice(0, -"?shout".length), "utf8").toUpperCase(),',
                "                      )};`",
                "                    : null,",
                "        },",
                "    ],",
                "};",
                "",
            ].join("\n"),
        };
        for (const [path, text] of Object.entries(contents)) {
            await files.mkdir(join(directory, path, ".."), { recursive: true });
            await files.writeTextFile(join(directory, path), text);
        }

        // build the package and read the word its extension loaded
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(directory, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });
        const outputs = { library: { kind: "module", runtime: "bun" } } as const;
        const { build: built } = await builder.build({
            directory,
            dependencies: {},
            links: {},
            engine: await testEngine(),
            mode: "release",
            outputs,
        });
        await built.writeDirectory(join(directory, "build"), files);
        const module = await importBuilt(
            join(directory, "build"),
            await rootExport(built, "library"),
        );
        expect({ ...module }).toEqual({ shout: "HELLO" });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("compile commands", async () => {
    // write a package installing a command beside its root export
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-command-"),
    );
    const contents: Record<string, string> = {
        "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
        "destack.json": JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000011",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
        }),
        "package.json": JSON.stringify({
            name: "@example/greet",
            version: "2026.9.0",
            type: "module",
            bin: { greet: "./src/main.ts" },
            exports: { ".": "./src/index.ts" },
        }),
        "tsconfig.json": JSON.stringify({
            compilerOptions: { strict: true, module: "Preserve", moduleResolution: "Bundler" },
            include: ["src"],
        }),
        "src/index.ts": '/** The greeting. */\nexport const greeting = "hello";\n',
        "src/main.ts":
            '#!/usr/bin/env bun\nimport { greeting } from "./index.ts";\n\nconsole.log(greeting);\n',
    };
    for (const [path, text] of Object.entries(contents)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), text);
    }

    // build the Bun output and read the command's emitted module
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: built } = await builder.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { bun: { kind: "module", runtime: "bun" } },
    });
    const bins = built.manifest.outputs["bun"]?.bins;
    expect(bins).toEqual({
        greet: { path: "output/bun/src/main.js", imports: [], stylesheets: [], assets: [] },
    });
    await built.writeDirectory(join(directory, "build"), files);
    const emitted = await files.readTextFile(join(directory, "build/output/bun/src/main.js"));
    expect(emitted.split("\n")[0]).toBe("#!/usr/bin/env bun");
});

test("retain foreign declarations", async () => {
    // write a Bun package exporting ambient declarations for browsers
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-declaration-"),
    );
    const contents: Record<string, string> = {
        "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
        "destack.json": JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000012",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            exports: { "./browser": { runtimes: ["browser"] } },
        }),
        "package.json": JSON.stringify({
            name: "@example/ambient",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./src/index.ts", "./browser": "./src/browser.d.ts" },
        }),
        "tsconfig.json": JSON.stringify({
            compilerOptions: { strict: true, module: "Preserve", moduleResolution: "Bundler" },
            include: ["src"],
        }),
        "src/browser.d.ts": "/** A greeting browsers show. */\ndeclare const GREETING: string;\n",
        "src/index.ts": '/** The greeting. */\nexport const greeting = "hello";\n',
    };
    for (const [path, text] of Object.entries(contents)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), text);
    }

    // build the Bun output and read the declaration file from the written build
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: built } = await builder.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { bun: { kind: "module", runtime: "bun" } },
    });
    await built.writeDirectory(join(directory, "build"), files);
    expect(await files.readTextFile(join(directory, "build/src/browser.d.ts"))).toBe(
        contents["src/browser.d.ts"],
    );
});

test("require the engine that builds a package", async () => {
    // write a package on the engine that imports one of its packages
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-engine-"),
    );
    const contents: Record<string, string> = {
        "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
        "destack.json": JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000014",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
        }),
        "package.json": JSON.stringify({
            name: "@example/notes",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./src/index.ts" },
            engines: { destack: ">=2026.9.0" },
        }),
        "src/index.ts":
            'import { present } from "@destack/schema";\n\n/** The first note. */\nexport const first = present(["note"][0], "a note");\n',
    };
    for (const [path, text] of Object.entries(contents)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), text);
    }

    // build it on a later engine, whose packages have versions of their own
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const options: PackageBuildOptions = {
        directory,
        dependencies: {},
        links: {},
        engine: { ...(await testEngine()), versions: { "@destack/schema": "2026.12.5" } },
        mode: "release",
        outputs: { bun: { kind: "module", runtime: "bun" } },
    };
    const { build: built } = await builder.build(options);

    // require each package at the version built with or later
    const { destack, requires } = built.manifest;
    expect(requires).toEqual({ "@destack/schema": ">=2026.12.5" });

    // refuse a range without the building engine
    const older = contents["package.json"]?.replace(">=2026.9.0", "<2026.9.0") ?? "";
    await files.writeTextFile(join(directory, "package.json"), older);
    expect(await refusal(builder.build(options))).toEqual([
        "BAD_REQUEST",
        "MANIFEST_INVALID",
        `package '@example/notes' is invalid: requires Destack '<2026.9.0', built with '${destack}'`,
    ]);
});

test("retain type-only imports", async () => {
    // write a Bun package whose entry reaches five files through type-only imports and exports alone
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-types-"),
    );
    const contents: Record<string, string> = {
        "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
        "destack.json": JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000013",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
        }),
        "package.json": JSON.stringify({
            name: "@example/typed",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./src/index.ts", "./own": "./src/own.ts" },
        }),
        "tsconfig.json": JSON.stringify({
            compilerOptions: { strict: true, module: "Preserve", moduleResolution: "Bundler" },
            include: ["src"],
        }),
        "src/index.ts": [
            'import type { Shape } from "./shape.ts";',
            'import type { Own } from "@example/typed/own";',
            "/** The package's own type. */",
            "export type Owned = Own;",
            'export type * from "./star.ts";',
            'export { type Named } from "./named.ts";',
            "/** The default shape. */",
            'export const shape: Shape = { side: 1 } satisfies import("./query.ts").Query;',
            "",
        ].join("\n"),
        "src/shape.ts": "/** A shape. */\nexport type Shape = { readonly side: number };\n",
        "src/own.ts":
            "/** A type the package imports by its own name. */\nexport type Own = string;\n",
        "src/star.ts": "/** A starred type. */\nexport type Star = string;\n",
        "src/named.ts": "/** A named type. */\nexport type Named = string;\n",
        "src/query.ts": "/** A queried type. */\nexport type Query = { readonly side: number };\n",
        "src/unused.ts": "/** A type nothing imports. */\nexport type Unused = string;\n",
    };
    for (const [path, text] of Object.entries(contents)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), text);
    }

    // build the Bun output and list the sources the build keeps
    await using store = await LocalBuildStore.temporary(environment);
    await using builder = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: built } = await builder.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { bun: { kind: "module", runtime: "bun" } },
    });
    const kept = (await built.files())
        .map((file) => file.path)
        .filter((path) => path.startsWith("src/"))
        .toSorted();

    // keep every file the entry reaches for types, and leave out the one nothing imports
    expect(kept).toEqual([
        "src/index.ts",
        "src/named.ts",
        "src/own.ts",
        "src/query.ts",
        "src/shape.ts",
        "src/star.ts",
    ]);
});

/** Replace the content hash in each file name of a text, as output names hash their bytes. */
function unhashed(text: string): string {
    return text.replaceAll(/-[\w-]{8}\./gu, "-*.");
}

/** Read the file an output exports at its root, failing when the manifest lacks it. */
async function rootExport(build: BuildReader, output: string): Promise<string> {
    const path = (await build.output(output)).exports["."]?.path;
    if (path === undefined) {
        throw new Error(`the manifest has no root export of '${output}'`);
    }

    return path;
}

/** Import a written build's library module, requiring its createNote function. */
async function importNotes(destination: string, path: string): Promise<NoteModule> {
    const module = await importBuilt(destination, path);
    if (!isNoteModule(module)) {
        throw new TypeError(`'${path}' exports no createNote function`);
    }

    return module;
}

test("bundle page workers", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-worker-");
    const source = join(directory, "source");
    const browser = {
        directory: source,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { library: { ...request.outputs.library, runtime: "browser" } },
    } as const;

    try {
        // add an echo worker to the library
        await files.copy(
            fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
            source,
        );
        await files.writeTextFile(
            join(source, "src/echo.worker.ts"),
            'self.addEventListener("message", (event) => self.postMessage(event.data));\n',
        );
        const notePath = join(source, "src/note.ts");
        const note = await files.readTextFile(notePath);
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(source, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });

        // start it as a worker, then reference it as an asset
        await files.writeTextFile(
            notePath,
            `${note}\n/** Start the echo worker. */\nexport const echo = () =>\n    new Worker(new URL("./echo.worker.ts", import.meta.url), { type: "module" });\n`,
        );
        const { build: started } = await builder.build(browser);
        const workers = (await started.files()).filter((file) =>
            /echo\.worker[^/]*\.js$/u.test(file.path),
        );
        await files.writeTextFile(
            notePath,
            `${note}\n/** The echo worker's address. */\nexport const echo = new URL("./echo.worker.ts", import.meta.url).href;\n`,
        );
        const referenced = await refusal(builder.build(browser));

        // expect one bundled JavaScript worker, and the asset reference refused
        expect({
            workers: workers.map((file) => [file.path.endsWith(".js"), file.mediaType]),
            referenced: referenced === "done" ? referenced : referenced.slice(0, 2),
        }).toEqual({
            workers: [[true, "text/javascript"]],
            referenced: ["BAD_REQUEST", "ASSET_INVALID"],
        });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("run the browser baseline", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("build-baseline-");
    const source = join(directory, "source");
    const browser = {
        directory: source,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { library: { ...request.outputs.library, runtime: "browser" } },
    } as const;

    try {
        // start an echo worker from the library's note module
        await files.copy(
            fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
            source,
        );
        await files.writeTextFile(
            join(source, "src/echo.worker.ts"),
            'self.addEventListener("message", (event) => self.postMessage(event.data));\n',
        );
        const notePath = join(source, "src/note.ts");
        await files.writeTextFile(
            notePath,
            `${await files.readTextFile(notePath)}\n/** Start the echo worker. */\nexport const echo = () =>\n    new Worker(new URL("./echo.worker.ts", import.meta.url), { type: "module" });\n`,
        );
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(source, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });
        const { build: built } = await builder.build(browser);

        // read each emitted entry's code with the code of the modules it imports first
        const scripts = (await built.files()).filter((file) => file.path.endsWith(".js"));
        const texts = new Map<string, string>();
        for (const file of scripts) {
            texts.set(file.path, new TextDecoder().decode(await built.load(file.path)));
        }

        // expect the baseline's code to run before the worker's own, and in no library entry
        expect({
            note: runsBaselineFirst(texts, "output/library/src/note.js", "createNote"),
            index: runsBaselineFirst(texts, "output/library/src/index.js", "createNote"),
            worker: runsBaselineFirst(
                texts,
                [...texts.keys()].find((path) => /echo\.worker[^/]*\.js$/u.test(path)) ?? "",
                "addEventListener",
            ),
        }).toEqual({ note: false, index: false, worker: true });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

test("refuse a module importing from tests/", async () => {
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-unread-import-");
    const source = join(directory, "source");
    try {
        // import a fixture from tests/ inside a compiled source module
        await files.copy(
            fileURLToPath(new URL("../../tests/fixture/library/source/", import.meta.url)),
            source,
        );
        await files.mkdir(join(source, "tests/fixture"), { recursive: true });
        await files.writeTextFile(
            join(source, "tests/fixture/helper.ts"),
            'export const helper = "hidden";\n',
        );
        const notePath = join(source, "src/note.ts");
        await files.writeTextFile(
            notePath,
            `import { helper } from "../tests/fixture/helper.ts";\n${await files.readTextFile(notePath)}\nexport const fromTest = helper;\n`,
        );
        await using store = await LocalBuildStore.temporary(environment);
        await using builder = await Compiler.start(source, {
            store,
            toolchain: async () => Toolchain.workspace(),
        });

        // refuse the build loudly instead of caching an unhashed test module
        await expect(builder.build({ ...request, directory: source })).rejects.toMatchObject({
            reason: "BUNDLE_INVALID",
            message:
                "module 'tests/fixture/helper.ts' is invalid: builds cannot import unread test files",
        });
    } finally {
        await files.remove(directory, { recursive: true });
    }
});

/** Decide whether a built script runs the baseline before its own code. */
function runsBaselineFirst(texts: ReadonlyMap<string, string>, path: string, own: string): boolean {
    // follow the script's first import or re-export to the module that runs first
    const text = texts.get(path) ?? "";
    const first = /^(?:import|export)[^"']*["'](\.{1,2}\/[^"']+)["']/mu.exec(text)?.[1];
    const running = first === undefined ? text : (texts.get(join(dirname(path), first)) ?? "");

    // find the baseline's data in it before the code it runs as its own
    const marker = running.indexOf("javascript.builtins.Set.union");

    return marker !== -1 && marker < running.lastIndexOf(own);
}
