import { testSimulation } from "@destack/test/world";
import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import { PackageId } from "../definition/package.ts";
import * as graph from "../graph/index.ts";
import { Moniker } from "../graph/moniker.ts";
import { MemoryBuild } from "../manifest/memory.ts";
import { Stack } from "./stack.ts";

/** The package the note module belongs to. */
const PACKAGE_ID = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

/** The note module's source: a class with a rename method, and a helper outside it. */
const SOURCE = [
    "export class Note {",
    "    rename(title: string) {",
    "        return check(title);",
    "    }",
    "}",
    "function check(title: string) {",
    "    return title;",
    "}",
].join("\n");

/** The note module's package and moniker prefix. */
const AT = `${PACKAGE_ID}/src/note.ts`;

/** Offset of a source line's start. */
const lineAt = (line: number) =>
    SOURCE.split("\n")
        .slice(0, line - 1)
        .join("\n").length + (line > 1 ? 1 : 0);

/** The note module's graph file: its declarations and symbols. */
const module = graph.Module.parse({
    path: "src/note.ts",
    digest: "0000000000000000000000000000000000000000000000000000000000000000",
    imports: [],
    exports: [],
    declarations: [
        {
            moniker: `${AT}#Note:object:note`,
            symbol: `${AT}#Note`,
            kind: "object",
            kindPackageId: "package-01996ab0-0000-7000-8000-000000000002",
            name: "note",
            description: {},
        },
        {
            moniker: `${AT}#Note:object:note.rename:method`,
            symbol: `${AT}#Note`,
            kind: "method",
            kindPackageId: "package-01996ab0-0000-7000-8000-000000000002",
            name: "rename",
            description: {},
        },
    ],
    symbols: [
        {
            moniker: `${AT}#Note`,
            declarations: [
                {
                    kind: "class",
                    source: { file: "src/note.ts", start: 0, end: lineAt(6) - 1 },
                    signature: "class Note",
                },
            ],
            isExported: true,
        },
        {
            moniker: `${AT}#Note.rename`,
            declarations: [
                {
                    kind: "method",
                    source: { file: "src/note.ts", start: lineAt(2), end: lineAt(5) - 1 },
                    signature: "rename(title)",
                },
            ],
            isExported: true,
        },
        {
            moniker: `${AT}#check`,
            declarations: [
                {
                    kind: "function",
                    source: { file: "src/note.ts", start: lineAt(6), end: SOURCE.length },
                    signature: "check(title)",
                },
            ],
            isExported: false,
        },
    ],
    monikers: [],
    edges: [],
});

/** The workload's source map without sourcesContent. */
const MAP = JSON.stringify({
    version: 3,
    sources: ["../../src/note.ts", "../../node_modules/@example/pad/index.js"],
    names: [],
    // generated 1:0 → note.ts 3:8; 2:0 → note.ts 7:4; 3:0 → pad index.js 1:0
    mappings: "AAEQ;AAIJ;ACNJ",
});

test("symbolicate and attribute in-app frames", async () => {
    // resolve generated frames through the build's source map and module graph in one pass
    const encoder = new TextEncoder();
    const build = { load: async () => encoder.encode(SOURCE) };
    const maps = new Map([["output/bun/workload.js", async () => encoder.encode(MAP)]]);
    const stack = new Stack(build, maps, [module]);
    const resolved = await stack.resolve([
        ...[1, 2, 3].map((line) => ({
            function: "a",
            file: "file:///srv/output/bun/workload.js",
            line,
            column: 1,
            isInApp: true,
        })),
        { function: "c", file: "file:///srv/elsewhere.js", line: 1, column: 1, isInApp: true },
    ]);

    // name the method's declaration, the helper without one, and leave dependency and unmapped frames out of the app
    expect(
        resolved.map(({ path, line, column, isInApp, moniker, declaration }) => ({
            path,
            line,
            column,
            isInApp,
            moniker,
            declaration,
        })),
    ).toEqual([
        {
            path: "src/note.ts",
            line: 3,
            column: 9,
            isInApp: true,
            moniker: `${AT}#Note.rename`,
            declaration: {
                moniker: `${AT}#Note:object:note.rename:method`,
                kind: "method",
                name: "rename",
            },
        },
        {
            path: "src/note.ts",
            line: 7,
            column: 5,
            isInApp: true,
            moniker: `${AT}#check`,
            declaration: undefined,
        },
        {
            path: "node_modules/@example/pad/index.js",
            line: 1,
            column: 1,
            isInApp: false,
            moniker: undefined,
            declaration: undefined,
        },
        {
            path: undefined,
            line: 1,
            column: 1,
            isInApp: false,
            moniker: undefined,
            declaration: undefined,
        },
    ]);
});

test("attribute frames already mapped to a source path", async () => {
    // build the note module and attribute frames with no source maps attached
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const bytes = new TextEncoder().encode(SOURCE);
    const digest = await Digest.of(bytes, crypto);
    const owner = { id: PACKAGE_ID, name: "@example/note", version: "2026.10.0" };
    const build = await MemoryBuild.write(
        new Map([["src/note.ts", bytes]]),
        { package: owner, role: "app" },
        crypto,
    );
    const stack = new Stack(build, new Map(), [{ ...module, digest }]);
    const inside = { file: "workload.js", line: 3, column: 9, isInApp: true, path: "src/note.ts" };
    const elsewhere = { ...inside, path: "src/other.ts" };
    const dependency = { file: "node_modules/x/index.js", line: 1, column: 1, isInApp: false };

    expect(await stack.resolve([inside, elsewhere, dependency])).toEqual([
        {
            ...inside,
            moniker: Moniker.of({
                packageId: PACKAGE_ID,
                module: "src/note.ts",
                name: "Note.rename",
            }),
            declaration: {
                moniker: `${AT}#Note:object:note.rename:method`,
                kind: "method",
                name: "rename",
            },
        },
        elsewhere,
        dependency,
    ]);
});
