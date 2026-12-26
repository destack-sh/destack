import { testSimulation } from "../test/world.ts";
import { Program } from "@destack/package/bun";
import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import { Project, readPackageJson } from "./source.ts";
import { testResolver } from "../test/engine.ts";
import { BuildEngine } from "../build/engine.ts";

/** Write a package whose destack.json overrides the runtimes of some exports. */
async function writePackage(overrides: readonly string[], files: FileSystem): Promise<string> {
    const directory = await files.makeTemporaryDirectory("source-");
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({
            name: "@example/source",
            version: "2026.9.0",
            exports: { ".": "./src/index.ts", "./server": "./src/server.ts" },
        }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000a01",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            exports: Object.fromEntries(overrides.map((name) => [name, { runtimes: ["workerd"] }])),
        }),
    );

    return directory;
}

test("override exports per runtime", async () => {
    // read an override of an export, and refuse one of a missing export
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const read = await readPackageJson(
        await writePackage(["./server"], files),
        testResolver(files),
    );
    const gone = await writePackage(["./gone"], files);
    expect(await refusal(readPackageJson(gone, testResolver(files)))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "export settings './gone' are invalid: destack.json sets an export missing from package.json",
    ]);
    expect(read.definition.exports).toEqual({ "./server": { runtimes: ["workerd"] } });
});

test("read a source package at its engine's version", async () => {
    // read one package on an engine shipping another version than the running code's
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const directory = await writePackage([], files);
    const engine = { packages: {}, versions: {}, version: "2026.12.2" };
    const read = await readPackageJson(directory, BuildEngine.resolver(engine, files));
    const asked = await readPackageJson(
        directory,
        BuildEngine.resolver(engine, files, { "@example/source": "2026.12.3" }),
    );

    // expect the engine's version, and a version asked for the package over it
    expect(import.meta.destack.package.version).not.toEqual("2026.12.2");
    expect([read.package.version, asked.package.version]).toEqual(["2026.12.2", "2026.12.3"]);
});

test("expand pattern exports", async () => {
    // write a package exporting its icons by a pattern, beside a file the pattern leaves out
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await writePackage([], files);
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({
            name: "@example/source",
            version: "2026.9.0",
            exports: { ".": "./src/index.ts", "./icons/*": "./src/icons/*.ts" },
        }),
    );
    await files.mkdir(join(directory, "src", "icons", "nested"), { recursive: true });
    for (const path of ["index.ts", "icons/a.ts", "icons/nested/b.ts", "icons/readme.md"]) {
        await files.writeTextFile(join(directory, "src", path), "export {};\n");
    }

    // open it, keying each matched module by the text the wildcard stands for
    const program = Program.of({}, environment.process.loader);
    const source = await Project.open(
        {
            directory,
            runtime: "bun",
            tree: {},
            engine: {
                packages: { "@destack/package": "/engine/package" },
                versions: {},
                version: "2026.12.0",
            },
        },
        environment,
        program,
    );
    expect(Object.keys(source.exports).toSorted()).toEqual([".", "./icons/a", "./icons/nested/b"]);
});

test("depend on the engine packages an app imports and refuse listed ones", async () => {
    // write an app on the engine importing two of its packages, one by a subpath and lazily,
    //  and tests importing a third
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const directory = await writePackage([], files);
    const module =
        'import { View } from "@destack/view";\nexport const ui = import("@destack/ui/button");\n';
    const tested = 'import { Store } from "@destack/object";\n';
    await files.mkdir(join(directory, "src/test"), { recursive: true });
    await files.writeTextFile(join(directory, "src/index.ts"), module);
    await files.writeTextFile(join(directory, "src/index.test.ts"), tested);
    await files.writeTextFile(join(directory, "src/test/kit.ts"), tested);
    const onEngine = {
        name: "@example/source",
        version: "2026.9.0",
        exports: { ".": "./src/index.ts" },
        engines: { destack: ">=2026.12.0" },
    };
    await files.writeTextFile(join(directory, "package.json"), JSON.stringify(onEngine));
    const names = ["@destack/ui", "@destack/view", "@destack/object"];
    const engine = new Map(names.map((name) => [name, `/engine/${name}`]));
    const read = await readPackageJson(directory, testResolver(files, engine));
    const unread = await refusal(readPackageJson(directory, testResolver(files)));

    // list the app's own engine package, as a stale app does
    const listed = { ...onEngine, dependencies: { "@destack/ui": "2026.9.0" } };
    await files.writeTextFile(join(directory, "package.json"), JSON.stringify(listed));

    // expect no dependency, the engine packages its shipped modules import at the engine's range,
    //  a read without the engine refused, and the listed one refused
    expect({
        dependencies: read.dependencies,
        imports: await Project.imports(directory, read, engine, files),
        unread,
        refused: await refusal(readPackageJson(directory, testResolver(files, engine))),
    }).toEqual({
        dependencies: {},
        imports: { "@destack/ui": ">=2026.12.0", "@destack/view": ">=2026.12.0" },
        unread: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "package '@example/source' is invalid: declares engines.destack, read without an engine",
        ],
        refused: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "package '@example/source' is invalid: lists engine package '@destack/ui', which the engine provides",
        ],
    });
});
