import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { toJsonSchema } from "@destack/schema";
import { Definition, PackageDefinition } from "./definition.ts";
import { PackagePath } from "../file/file.ts";

/** The path the tests read their destack.json from. */
const PATH = "/work/notes/destack.json";

/** The published JSON Schema of destack.json, served per release. */
const SCHEMA_FILE = fileURLToPath(new URL("../../schemas/destack.json", import.meta.url));

test("publish the destack.json schema", async () => {
    // compare the checkout's file with the declaration, which vitest's update rewrites
    const described = `${JSON.stringify(toJsonSchema(Definition), null, 4)}\n`;
    await expect(described).toMatchFileSnapshot(SCHEMA_FILE);
});

test("read build extension packages", () => {
    // read a definition listing the style extension, then one listing none
    expect([
        PackageDefinition.read(definition(["@destack/style"]), PATH).extensions,
        (() => {
            try {
                return PackageDefinition.read(definition([]), PATH);
            } catch (error) {
                return error instanceof Error ? error.message : error;
            }
        })(),
    ]).toEqual([
        ["@destack/style"],
        `definition '${PATH}' is invalid: extensions: Too small: expected array to have >=1 items`,
    ]);
});

test("read host start modules", () => {
    // read a definition listing a Worker script, then one listing none and one escaping the package
    expect([
        readEntrypoints(["src/worker.ts"]),
        readEntrypoints([]),
        readEntrypoints(["../outside.ts"]),
    ]).toEqual([
        ["src/worker.ts"],
        `definition '${PATH}' is invalid: entrypoints: Too small: expected array to have >=1 items`,
        `definition '${PATH}' is invalid: entrypoints.0: ${PackagePath.safeParse("../outside.ts").error?.issues[0]?.message}`,
    ]);
});

test("refuse invalid JSON", () => {
    // read a truncated definition
    const refused = (() => {
        try {
            return PackageDefinition.read("{", PATH);
        } catch (error) {
            return error instanceof Error ? error.message : error;
        }
    })();

    expect(refused).toEqual(`definition '${PATH}' is invalid: not JSON`);
});

/** Write a destack.json listing extensions. */
function definition(extensions: readonly string[]): string {
    return JSON.stringify({
        $schema: "https://destack.app/schemas/destack.json",
        id: "package-01996ab0-0000-7000-8000-0000000000a1",
        role: "library",
        language: "typescript",
        runtimes: ["browser"],
        extensions,
    });
}

/** Read the entrypoints of a definition listing some, or the name of its refusal. */
function readEntrypoints(entrypoints: readonly string[]) {
    try {
        return PackageDefinition.read(
            JSON.stringify({ ...JSON.parse(definition(["@destack/style"])), entrypoints }),
            PATH,
        ).entrypoints;
    } catch (error) {
        return error instanceof Error ? error.message : error;
    }
}

test("refuse misplaced imports", () => {
    // import each subpath from a builtin, an app and a test, refusing as the layout says
    const app = { name: "@example/notes", role: "app" } as const;
    const bridge = { name: "@example/feed", role: "bridge" } as const;
    const library = { name: "@example/kit", role: "library" } as const;
    const importers = {
        builtin: { name: "@destack/machine", role: "builtin", isTest: false },
        app: { name: "@example/board", role: "app", isTest: false },
        test: { name: "@example/board", role: "app", isTest: true },
        own: { name: "@example/notes", role: "app", isTest: false },
    } as const;
    const imports = [
        [app, "./client"],
        [app, "./server"],
        [app, "./provider/stripe"],
        [bridge, "./client"],
        [bridge, "./server"],
        [library, "./test"],
        [library, "."],
    ] as const;
    const outcomes = Object.fromEntries(
        Object.entries(importers).map(([key, importer]) => [
            key,
            imports.map(([imported, entry]) => {
                try {
                    PackageDefinition.requireImport(importer, imported, entry);

                    return "allowed";
                } catch (error) {
                    return error instanceof Error ? error.message : String(error);
                }
            }),
        ]),
    );

    // allow the importing package and tests everything, and an app only interfaces and libraries
    expect(outcomes).toEqual({
        builtin: [
            "builtin '@destack/machine' is invalid: imports app '@example/notes/client'",
            "'@destack/machine' is invalid: imports '@example/notes/server', private to its package",
            "'@destack/machine' is invalid: imports '@example/notes/provider/stripe', private to its package",
            "builtin '@destack/machine' is invalid: imports bridge '@example/feed/client'",
            "'@destack/machine' is invalid: imports '@example/feed/server', private to its package",
            "'@destack/machine' is invalid: imports '@example/kit/test' outside its tests",
            "allowed",
        ],
        app: [
            "allowed",
            "'@example/board' is invalid: imports '@example/notes/server', private to its package",
            "'@example/board' is invalid: imports '@example/notes/provider/stripe', private to its package",
            "allowed",
            "'@example/board' is invalid: imports '@example/feed/server', private to its package",
            "'@example/board' is invalid: imports '@example/kit/test' outside its tests",
            "allowed",
        ],
        test: Array.from(imports, () => "allowed"),
        own: [
            "allowed",
            "allowed",
            "allowed",
            "allowed",
            "'@example/notes' is invalid: imports '@example/feed/server', private to its package",
            "'@example/notes' is invalid: imports '@example/kit/test' outside its tests",
            "allowed",
        ],
    });
});

test("refuse invalid subpaths", () => {
    // check each role's exports, keeping each refusal's message
    const notes = PackageDefinition.parse({
        $schema: "https://destack.app/schemas/destack.json",
        id: "package-01996ab0-0000-7000-8000-000000000a01",
        role: "app",
        language: "typescript",
    });
    const outcome = (role: PackageDefinition["role"], entries: readonly string[]) => {
        try {
            PackageDefinition.requireExports({ ...notes, role }, "@example/notes", entries);

            return "allowed";
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };

    // allow an app's standard subpaths and providers, a builtin's free ones, and a library without a package
    expect({
        app: outcome("app", [
            "./package",
            "./object",
            "./server",
            "./provider/stripe",
            "./destack.json",
        ]),
        unpackaged: outcome("app", ["./object"]),
        root: outcome("app", ["./package", "."]),
        free: outcome("app", ["./package", "./oauth"]),
        bridge: outcome("bridge", ["./package", "./server"]),
        bare: outcome("bridge", ["./server"]),
        library: outcome("library", [".", "./package"]),
        builtin: outcome("builtin", [".", "./package", "./cloudflare"]),
    }).toEqual({
        app: "allowed",
        unpackaged: "app '@example/notes' is invalid: missing ./package export",
        root: "app '@example/notes' is invalid: exports '.', outside the standard subpaths",
        free: "app '@example/notes' is invalid: exports './oauth', outside the standard subpaths",
        bridge: "allowed",
        bare: "bridge '@example/notes' is invalid: missing ./package export",
        library: "library '@example/notes' is invalid: exports ./package",
        builtin: "allowed",
    });
});

test("refuse runtime-incomplete exports", () => {
    // declare a builtin on Bun and workerd defining the object kind, its comparison in ./inspect
    const objects = PackageDefinition.parse({
        $schema: "https://destack.app/schemas/destack.json",
        id: "package-01996ab0-0000-7000-8000-000000000a02",
        role: "builtin",
        language: "typescript",
        runtimes: ["bun", "workerd"],
        declarations: {
            defineSetting: {
                describes: [
                    {
                        kind: "setting",
                        function: "./inspect#describeSetting",
                        compare: "./inspect#compareSetting",
                    },
                ],
            },
        },
        kinds: [
            {
                kind: "object",
                function: "./inspect#describeObject",
                compare: "./inspect#compareObject",
            },
        ],
    });
    const outcome = (runtimes: PackageDefinition["runtimes"]) => {
        try {
            const exports = runtimes === undefined ? {} : { "./inspect": { runtimes } };
            PackageDefinition.requireExports({ ...objects, exports }, "@example/objects", [
                "./inspect",
            ]);

            return "allowed";
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };

    // allow the comparisons on every server runtime, and refuse them on Bun alone, the declaration's first
    expect({
        inherited: outcome(undefined),
        both: outcome(["bun", "workerd"]),
        bun: outcome(["bun"]),
    }).toEqual({
        inherited: "allowed",
        both: "allowed",
        bun: "package '@example/objects' is invalid: './inspect' compares setting declarations without 'workerd', where machines compare releases",
    });
});
