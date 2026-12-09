import { testSimulation } from "@destack/test/world";
import { fileURLToPath } from "node:url";
import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { expect, test } from "@destack/test";
import { Resolver } from "../resolver/index.ts";
import { type ModulePackage, ModuleTransformer } from "./transform.ts";
import { ModuleMetadata } from "../definition/metadata.ts";

/** The package whose metadata the transform injects. */
const owner: ModulePackage = {
    directory: "/package",
    metadata: ModuleMetadata.parse({
        package: {
            id: "package-01996ab0-0000-7000-8000-000000000001",
            name: "@example/notes",
            version: "2026.9.0",
        },
    }),
};

/** The version this process runs its source at, which unlisted source packages take. */
const SOURCE = import.meta.destack.package.version;

/** The schema every package definition references. */
const SCHEMA = "https://destack.app/schemas/destack.json";

/** Open a transformer of installed packages on files, at given versions. */
function transformer(
    files: FileSystem,
    versions: Readonly<Record<string, string>> = {},
): ModuleTransformer {
    return new ModuleTransformer({ resolver: new Resolver(files, { source: SOURCE, versions }) });
}

/** Write a Destack package declaring a version, with one module, into a directory. */
async function writePackage(
    files: FileSystem,
    directory: string,
    name: string,
    id: string,
): Promise<void> {
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({ name, version: "2026.9.0" }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({ $schema: SCHEMA, id, role: "library", language: "typescript" }),
    );
    await files.writeTextFile(join(directory, "src", "index.ts"), "export {};\n");
}

/** A module inside the fixture package declaring defineNote with its module third. */
const NOTE_PATH = fileURLToPath(new URL("tests/fixture/notes/note.ts", import.meta.url));

test("stamp the calling module", async () => {
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const code = [
        'import { defineNote } from "./declare.ts";',
        'import { defineKind } from "@destack/package";',
        'import * as notes from "./declare.ts";',
        'export const note = defineNote("note");',
        'export const other = notes.defineNote("other");',
        'export const owned = defineNote("owned", {}, import.meta.destack);',
        "export const notes = defineKind({});",
        "export const id = import.meta.destack.package.id;",
    ].join("\n");

    // pad omitted options before the module and keep explicit modules
    const transformed = await transformer(files).stamp(code, NOTE_PATH, owner);
    if (transformed === undefined) {
        throw new TypeError("the module was left unchanged");
    }
    expect(transformed.split("\n")).toEqual([
        `import __destackPackage from "#destack/package/${owner.metadata.package.id}"; const __destackModule = Object.freeze({ package: __destackPackage }); import { defineNote } from "./declare.ts";`,
        'import { defineKind } from "@destack/package";',
        'import * as notes from "./declare.ts";',
        'export const note = defineNote("note", undefined, __destackModule);',
        'export const other = notes.defineNote("other", undefined, __destackModule);',
        'export const owned = defineNote("owned", {}, __destackModule);',
        "export const notes = defineKind({}, __destackModule);",
        "export const id = __destackModule.package.id;",
    ]);
    expect(
        await transformer(files).stamp("export const plain = 1;", NOTE_PATH, owner),
    ).toBeUndefined();
});

test("pass the module to imported tags", async () => {
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const code = [
        'import { Note, note } from "./declare.ts";',
        'import * as notes from "./declare.ts";',
        "export const greeting = note`Hello ${name}`;",
        'export const title = Note.titled("heading")`Trips`;',
        'export const other = notes.Note.titled("heading")`Work`;',
        "export const plain = notes.note`Plain`;",
        'export const owned = Note.titled("heading", import.meta.destack)`Owned`;',
    ].join("\n");

    // call bare tags with the module, and append it to calls building tags
    const transformed = await transformer(files).stamp(code, NOTE_PATH, owner);
    expect(transformed?.split("\n")).toEqual([
        `import __destackPackage from "#destack/package/${owner.metadata.package.id}"; const __destackModule = Object.freeze({ package: __destackPackage }); import { Note, note } from "./declare.ts";`,
        'import * as notes from "./declare.ts";',
        "export const greeting = note.withModule(__destackModule)`Hello ${name}`;",
        'export const title = Note.titled("heading", __destackModule)`Trips`;',
        'export const other = notes.Note.titled("heading", __destackModule)`Work`;',
        "export const plain = notes.note.withModule(__destackModule)`Plain`;",
        'export const owned = Note.titled("heading", __destackModule)`Owned`;',
    ]);
});

test("keep the hashbang first", async () => {
    // read the package's id in a module run as a program
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const code = ["#!/usr/bin/env bun", "export const id = import.meta.destack.package.id;"].join(
        "\n",
    );
    const transformed = await transformer(files).stamp(code, NOTE_PATH, owner);

    // declare the binding below the hashbang, which only the first line may hold
    expect(transformed?.split("\n")).toEqual([
        "#!/usr/bin/env bun",
        `import __destackPackage from "#destack/package/${owner.metadata.package.id}"; const __destackModule = Object.freeze({ package: __destackPackage }); export const id = __destackModule.package.id;`,
    ]);
});

test("find source and installed packages at their versions", async () => {
    // write a listed and an unlisted source package, and an installation of the listed name
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("transform-");
    const packages = [
        { directory: join(root, "notes"), name: "@example/notes" },
        { directory: join(root, "tasks"), name: "@example/tasks" },
        {
            directory: join(root, "notes", "node_modules", "@example", "notes"),
            name: "@example/notes",
        },
    ];
    for (const [index, { directory, name }] of packages.entries()) {
        await writePackage(
            files,
            directory,
            name,
            `package-01996ab0-0000-7000-8000-00000000000${index + 1}`,
        );
    }

    // find each package with and without given versions
    const read = async (transform: ModuleTransformer) =>
        await Promise.all(
            packages.map(async ({ directory }) => {
                const found = await transform.package(join(directory, "src", "index.ts"));

                return found?.metadata.package.version;
            }),
        );

    expect({
        listed: await read(transformer(files, { "@example/notes": "2026.10.0" })),
        declared: await read(transformer(files)),
    }).toEqual({
        listed: ["2026.10.0", SOURCE, "2026.9.0"],
        declared: [SOURCE, SOURCE, "2026.9.0"],
    });
});
