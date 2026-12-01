import { testSimulation } from "@destack/test/world";
import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { PackageLocator, type ModulePackage } from "../locator/index.ts";
import { transformModule } from "./transform.ts";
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
    const transformed = await transformModule(
        code,
        NOTE_PATH,
        owner,
        new PackageLocator(files, import.meta.destack.package.version),
    );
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
        await transformModule(
            "export const plain = 1;",
            NOTE_PATH,
            owner,
            new PackageLocator(files, import.meta.destack.package.version),
        ),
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
    const transformed = await transformModule(
        code,
        NOTE_PATH,
        owner,
        new PackageLocator(files, import.meta.destack.package.version),
    );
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
    const transformed = await transformModule(
        code,
        NOTE_PATH,
        owner,
        new PackageLocator(files, import.meta.destack.package.version),
    );

    // declare the binding below the hashbang, which only the first line may hold
    expect(transformed?.split("\n")).toEqual([
        "#!/usr/bin/env bun",
        `import __destackPackage from "#destack/package/${owner.metadata.package.id}"; const __destackModule = Object.freeze({ package: __destackPackage }); export const id = __destackModule.package.id;`,
    ]);
});
