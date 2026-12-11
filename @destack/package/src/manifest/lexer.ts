import { Digest } from "@destack/schema";
import type { Runtime } from "../runtime/index.ts";
import { ImportMap, type ModuleReader } from "./output.ts";

/** An import a module's code makes, as the lexer reads it. */
export type ImportSpecifier = Awaited<ReturnType<typeof parseImports>>[0][number];

/** Parse a module's imports, loading the lexer only once a caller reads a module. */
export async function parseImports(
    code: string,
): Promise<ReturnType<typeof import("es-module-lexer/js").parse>> {
    const lexer = await import("es-module-lexer/js");
    await lexer.init();

    return lexer.parse(code);
}

/** Read each module some entries import through a map, directly or through others, by path. */
export async function readModules(
    map: ImportMap,
    base: string,
    runtime: Runtime,
    entries: readonly string[],
    contents: (build: Digest) => Promise<ModuleReader>,
): Promise<Map<string, string>> {
    // start at the entries, and follow what each module imports
    const read = new Map<string, string>();
    const readers = new Map<Digest, ModuleReader>();
    const listed = new Map<Digest, ReadonlySet<string>>();
    const pending = [...entries];
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
        // read a module once
        if (read.has(name)) {
            continue;
        }

        // open each build once, as a reader locates all its files on its first read
        const [digest = "", ...path] = name.split("/");
        const build = Digest.parse(digest);
        const reader = readers.get(build) ?? (await contents(build));
        readers.set(build, reader);
        const names = listed.get(build) ?? (await reader.modules(runtime));
        listed.set(build, names);

        // leave a path that is no module of its build on the runtime
        if (!names.has(name)) {
            continue;
        }

        // reach each module it imports, or its whole build where it imports by a computed name
        const code = new TextDecoder().decode(await reader.load(path.join("/")));
        read.set(name, code);
        const [imports] = await parseImports(code);
        const imported = ImportMap.imports(map, code, imports, `${base}${name}`);
        pending.push(
            ...imported.modules.map((module) => module.slice(base.length)),
            ...(imported.isOpen ? names : []),
        );
    }

    return read;
}
