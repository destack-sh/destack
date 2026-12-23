import { PackageVersion } from "@destack/package";
import { expect, test } from "@destack/test";
import { objectExtension, OBJECTS_MODULE } from "./build.ts";

/** The notes package. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e1",
    name: "@example/notes",
    version: "2026.9.0",
});

test("refuse handlers in pages", () => {
    // compile a browser output, and resolve a handler from each kind of module
    const compiled = objectExtension.compile?.({
        package: NOTES,
        packages: new Map(),
        fixtures: new Set(),
        requires: new Set(),
        directory: "/notes",
        runtime: "browser",
        mode: "development",
        exports: {},
        sandbox: {},
        declarations: [],
        locate: () => ({ file: "", export: "" }),
        definitions: async () => [],
        entry: () => {},
    });
    const [plugin] = [compiled].flat();
    if (typeof plugin !== "object" || plugin === null || !("resolveId" in plugin)) {
        throw new TypeError("expected the plugin resolving handlers");
    }
    const { resolveId } = plugin;
    const resolve = (importer: string): unknown =>
        typeof resolveId === "object"
            ? Reflect.apply(resolveId.handler, undefined, ["./note.handler.ts", importer, {}])
            : undefined;

    // take it in the generated types and in server code, and refuse it in a view
    expect([`\0${OBJECTS_MODULE}`, "/notes/src/server/server.ts"].map(resolve)).toEqual([
        null,
        null,
    ]);
    expect(() => resolve("/notes/src/view/main/root.tsx")).toThrow(
        "import of './note.handler.ts' in '/notes/src/view/main/root.tsx' is invalid: only devices and servers run handlers",
    );
});
