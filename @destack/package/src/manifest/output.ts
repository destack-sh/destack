import { Digest, present, schema } from "@destack/schema";
import type { BuildReader } from "./reader.ts";
import { DependencyName, PeerDependency } from "../definition/index.ts";
import { PackagePath } from "../file/index.ts";
import { Runtime } from "../runtime/index.ts";
import { WorkloadDescription } from "./workload.ts";
import { ViewDescription } from "./view.ts";
import { DeclarationName } from "../definition/package.ts";
import { PackageError } from "../error/index.ts";

/** A compiled entry: its emitted file, and the specifiers and files its chunks import. */
export const PackageChunk = schema.object({
    /** The emitted file of the export. */
    path: PackagePath,
    /** The dependency specifiers the export's chunks import, such as `@destack/object/client`. */
    imports: schema.array(schema.string().min(1)),
    /** The stylesheets the export's chunks import, statically or on demand, which pages link. */
    stylesheets: schema.array(PackagePath),
    /** The other assets the export's chunks and stylesheets reference, such as fonts. */
    assets: schema.array(PackagePath),
});
/** A compiled entry: its emitted file, and the specifiers and files its chunks import. */
export type PackageChunk = schema.Infer<typeof PackageChunk>;

/** An output's compiled entries by exported subpath, a list beside the manifest. */
export const PackageExports = schema.record(schema.string().min(1), PackageChunk);
/** An output's compiled entries by exported subpath, a list beside the manifest. */
export type PackageExports = schema.Infer<typeof PackageExports>;

/** Compiled files and dependencies for one runtime. */
const output = schema.object({
    /** The runtime the output is compiled for. */
    runtime: Runtime,
    /** Whether this output is distributed for execution. */
    emit: schema.boolean(),
    /** Validated workloads keyed by their declared names. */
    workloads: schema.record(DeclarationName, WorkloadDescription),
    /** The views this output mounts, keyed by their declared names. */
    views: schema.record(DeclarationName, ViewDescription),
    /** The scenario page of a browser development build, which its origin serves at its path. */
    scenario: ViewDescription.pick({ entrypoint: true, stylesheets: true })
        .extend({
            /** The fixture apps the scenarios install. */
            fixtures: schema.array(DependencyName),
        })
        .exactOptional(),
    /** The output directory within the build. */
    directory: PackagePath,
    /** Generated entrypoints keyed by their exported names, a list beside a stored manifest. */
    exports: PackageExports,
    /** The peers its modules import, which each package depending on it provides beside it. */
    peers: schema.record(DependencyName, PeerDependency),
    /** The commands its package installs, each its emitted module by name, absent for none. */
    bins: schema.record(schema.string().min(1), PackageChunk).exactOptional(),
});

/** Compiled files and dependencies for one runtime. */
export const PackageOutput = Object.assign(output, {
    /** List the files of each page: its entry and mounted module, and the scenario page's. */
    pages(
        value: Pick<PackageOutput, "views" | "scenario">,
    ): { readonly name: string; readonly paths: readonly string[] }[] {
        return [
            ...Object.entries(value.views).map(([name, view]) => ({
                name,
                paths:
                    view.render.mode === "client"
                        ? [view.entrypoint, view.render.module]
                        : [view.entrypoint],
            })),
            ...(value.scenario === undefined
                ? []
                : [{ name: "scenario", paths: [value.scenario.entrypoint] }]),
        ];
    },
});

/** Compiled files for one execution target. */
export type PackageOutput = schema.Infer<typeof PackageOutput>;

/** A specifier a module resolves against its own path: one starting at a directory or the root. */
export const RELATIVE_SPECIFIER = /^(?:\.{1,2})?\//u;

/** The start of an import expression, which a module may give a computed name. */
const IMPORT_CALL = /^import\s*\(/u;

/** The characters read at an import to tell an import expression: the word, spaces, a bracket. */
const IMPORT_CALL_LENGTH = 16;

/** A file a module names by URL against its own, as a worker's script is named. */
const META_URL = /new URL\(\s*["'`]([^"'`]+)["'`]\s*,\s*import\.meta\.url\s*\)/gu;

/** The origin a module's path resolves a relative specifier under, dropped from the result. */
const URL_BASE = "file://";

/** What a module imports: the modules it reaches, and whether it imports one by a computed name. */
export interface ModuleImports {
    /** The paths of the modules its literal imports resolve to. */
    readonly modules: readonly string[];
    /** The paths of the modules it imports statically. */
    readonly statics: readonly string[];
    /** The paths of the modules it imports on demand. */
    readonly dynamics: readonly string[];
    /** Whether it imports a module by a computed name, which reaches any module beside it. */
    readonly isOpen: boolean;
}

/** What a map's modules are read from: a build's manifest, its modules and a file's bytes. */
export type ModuleReader = Pick<BuildReader, "manifest" | "modules" | "load">;

/** An import map, as browsers read it: module specifiers to URLs, with scopes by URL prefix. */
const importMap = schema.object({
    /** The URL of each specifier the page's own modules import. */
    imports: schema.record(schema.string().min(1), schema.string()),
    /** The URL of each specifier the modules below a URL prefix import, by prefix. */
    scopes: schema.record(
        schema.string().min(1),
        schema.record(schema.string().min(1), schema.string()),
    ),
});
/** An import map, as browsers read it: module specifiers to URLs, with scopes by URL prefix. */
export const ImportMap = Object.assign(importMap, {
    /** Resolve a specifier a module imports as browsers do, absent for one the map leaves. */
    resolve(map: ImportMap, specifier: string, referrer: string): string | undefined {
        return resolveAlong(chainOf(map, referrer), specifier);
    },

    /** Report whether a specifier is bare, neither a URL nor a path, as HTML reads it. */
    isBare(specifier: string): boolean {
        return !RELATIVE_SPECIFIER.test(specifier) && !URL.canParse(specifier);
    },

    /** Rewrite the specifiers a module imports to where the map resolves them, ahead of loading. */
    apply(
        map: ImportMap,
        code: string,
        imports: readonly ImportSpecifier[],
        referrer: string,
    ): string {
        // find each literal specifier of a static, re-exporting or dynamic import, the module's scopes read once
        const chain = chainOf(map, referrer);
        const parts: string[] = [];
        let cursor = 0;
        for (const imported of imports) {
            const { specifier } = imported;
            const isLiteral =
                typeof specifier === "string" && !("glob" in imported && imported.glob);
            const resolved = isLiteral ? resolveAlong(chain, specifier) : undefined;

            // replace a mapped one, keeping the quotes a dynamic import's span may include
            if (resolved !== undefined) {
                const isQuoted = /["'`]/u.test(code[imported.start] ?? "");
                const text = isQuoted ? JSON.stringify(resolved) : resolved;
                parts.push(code.slice(cursor, imported.start), text);
                cursor = imported.end;
            }
        }

        // append the code after the last mapped import
        parts.push(code.slice(cursor));

        return parts.join("");
    },

    /** List the modules a module imports as the map and its own path resolve them. */
    imports(
        map: ImportMap,
        code: string,
        imports: readonly ImportSpecifier[],
        referrer: string,
    ): ModuleImports {
        // resolve each literal specifier through the map, a relative one against the module
        const chain = chainOf(map, referrer);
        const modules: string[] = [];
        const statics: string[] = [];
        const dynamics: string[] = [];
        let isOpen = false;
        for (const imported of imports) {
            const { specifier } = imported;
            const isLiteral =
                typeof specifier === "string" && !("glob" in imported && imported.glob);
            if (!isLiteral) {
                // leave an import of a computed name open, as no reader can list what it loads
                isOpen ||= IMPORT_CALL.test(
                    code.slice(imported.importStart, imported.importStart + IMPORT_CALL_LENGTH),
                );
                continue;
            }
            const mapped = resolveAlong(chain, specifier);
            const resolved =
                mapped ??
                (RELATIVE_SPECIFIER.test(specifier)
                    ? new URL(specifier, `${URL_BASE}${referrer}`).pathname
                    : undefined);
            if (resolved !== undefined) {
                modules.push(resolved);
            }
            if (
                resolved !== undefined &&
                (imported.type === "static" || imported.type === "reexport-star")
            ) {
                statics.push(resolved);
            } else if (resolved !== undefined && imported.type === "dynamic") {
                dynamics.push(resolved);
            }
        }

        // add each file the module names by URL beside itself, as a worker's script is
        for (const [, specifier = ""] of code.matchAll(META_URL)) {
            modules.push(new URL(specifier, `${URL_BASE}${referrer}`).pathname);
        }

        return { modules, statics, dynamics, isOpen };
    },

    /** Merge maps into one, refusing a specifier two of them map apart in one scope. */
    merge(maps: readonly ImportMap[]): ImportMap {
        const merged: ImportMap = { imports: {}, scopes: {} };
        for (const map of maps) {
            // merge the top-level imports
            merged.imports = mergeScope("imports", merged.imports, map.imports);

            // merge each scope
            for (const [prefix, scope] of Object.entries(map.scopes)) {
                merged.scopes[prefix] = mergeScope(prefix, merged.scopes[prefix] ?? {}, scope);
            }
        }

        return merged;
    },

    /** Read each module some entries import through a map, directly or through others, by path. */
    async modules(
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
    },

    /** List the builds a map's URLs point into below a URL prefix, except the root's build. */
    builds(map: ImportMap, base: string): Set<Digest> {
        // read the build digest leading each URL below the prefix
        const urls = [
            ...Object.values(map.imports),
            ...Object.values(map.scopes).flatMap((scope) => Object.values(scope)),
        ];
        const digests = urls.flatMap((url) =>
            url.startsWith(base) ? [url.slice(base.length).split("/")[0] ?? ""] : [],
        );

        return new Set(digests.map((digest) => Digest.parse(digest)));
    },
});
/** An import map, as browsers read it: module specifiers to URLs, with scopes by URL prefix. */
export type ImportMap = schema.Infer<typeof importMap>;

/** Merge one scope's imports into another's, refusing a specifier they map apart. */
function mergeScope(
    scope: string,
    merged: Readonly<Record<string, string>>,
    added: Readonly<Record<string, string>>,
): Record<string, string> {
    for (const [specifier, url] of Object.entries(added)) {
        const known = merged[specifier];
        if (known !== undefined && known !== url) {
            throw PackageError.of(
                "BUILD_INVALID",
                `import map is invalid: '${specifier}' in '${scope}' maps to both '${known}' and '${url}'`,
            );
        }
    }

    return { ...merged, ...added };
}

/** List the maps a module resolves along: its scopes, most specific first, then the imports. */
function chainOf(map: ImportMap, referrer: string): Readonly<Record<string, string>>[] {
    const scopes = Object.keys(map.scopes)
        .filter((prefix) => referrer.startsWith(prefix))
        .toSorted((left, right) => right.length - left.length)
        .map((prefix) => map.scopes[prefix] ?? {});

    return [...scopes, map.imports];
}

/** Resolve a specifier along a chain of specifier maps, absent where none maps it. */
function resolveAlong(
    chain: readonly Readonly<Record<string, string>>[],
    specifier: string,
): string | undefined {
    // take the first map resolving it
    for (const specifiers of chain) {
        const resolved = resolveIn(specifiers, specifier);
        if (resolved !== undefined) {
            return resolved;
        }
    }

    return undefined;
}

/** Resolve a specifier in one specifier map: its exact entry, else its longest slash prefix. */
function resolveIn(
    specifiers: Readonly<Record<string, string>>,
    specifier: string,
): string | undefined {
    // take the longest key ending in a slash that starts the specifier, unless one matches exactly
    const exact = specifiers[specifier];
    const prefix = Object.keys(specifiers)
        .filter((key) => key.endsWith("/") && specifier.startsWith(key))
        .toSorted((left, right) => right.length - left.length)[0];

    // answer the exact entry, else the prefix's target with the rest of the specifier
    if (exact !== undefined) {
        return exact;
    } else if (prefix !== undefined) {
        return `${present(specifiers[prefix], prefix)}${specifier.slice(prefix.length)}`;
    } else {
        return undefined;
    }
}

/** An import in a module's code, as read by the lexer. */
export type ImportSpecifier = Awaited<ReturnType<typeof parseImports>>[0][number];

/** Parse a module's imports, loading the lexer only once a caller reads a module. */
export async function parseImports(
    code: string,
): Promise<ReturnType<typeof import("es-module-lexer/js").parse>> {
    const lexer = await import("es-module-lexer/js");
    await lexer.init();

    return lexer.parse(code);
}
