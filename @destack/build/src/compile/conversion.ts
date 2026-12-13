import type { Environment } from "@destack/environment";
import { isBuiltin } from "node:module";
import { dirname, join, posix, relative, sep } from "node:path";
import * as lexer from "cjs-module-lexer";
import MagicString from "magic-string";
import { type Plugin, rolldown } from "rolldown";
import { type ESTree, parseSync } from "rolldown/utils";
import { children } from "@destack/package/vite";
import { DependencyName } from "@destack/package";
import { type BuildMode, runtimeConditions } from "@destack/package/build";
import { HostModuleResolver, isHostModule } from "@destack/package/bun";
import { present, schema } from "@destack/schema";
import { type Runtime, WORKERD_SCHEME } from "@destack/package/runtime";
import { BuildError } from "../error/index.ts";

/** The JavaScript module files a conversion turns into ESM, by extension. */
const MODULE_PATTERN = /\.[cm]?js$/u;

/** A file a framework compiles rather than JavaScript loads, such as a `.svelte` component. */
const FOREIGN_PATTERN = /\.(?:svelte|vue|astro|css|scss|sass|less|styl)$/u;

/** A file a module loads at runtime by its URL relative to the module, as bundlers detect it. */
const URL_REFERENCE = /new URL\(\s*(["'`])(\.{1,2}\/[^"'`]+)\1\s*,\s*import\.meta\.url\s*\)/gu;

/** A license file at a package's root, which a redistributed copy keeps. */
const LICENSE_PATTERN = /^(?:licen[cs]e|copying|notice)(?:[.-][^/]*)?$/iu;

/** A file an ES module importer never takes from a published package: CommonJS or types. */
const UNIMPORTED_PATTERN = /\.(?:cjs|d\.[cm]?ts)$/u;

/** A bare specifier, which names another package or a runtime module and stays external. */
const BARE_PATTERN = /^[^./\0#]/u;

/** The read of the mode npm packages branch on, which bundlers replace, as browsers lack it. */
const MODE_READ = "process.env.NODE_ENV";

/** The directory a conversion writes rolldown's runtime helper modules into. */
const HELPER_DIRECTORY = "_rolldown";

/** The prefix of the module standing in for a require of a package or runtime module. */
const REQUIRE_PREFIX = "\0destack-require:";

/** The prefix of the module standing in for a require of an optional dependency left out. */
const ABSENT_PREFIX = "\0destack-absent:";

/** The module standing in for a host module a package's `browser` field replaces with nothing. */
const EMPTY_MODULE = "\0destack-empty";

/** The module export of a converted CommonJS module, as rolldown renders it. */
const CONVERTED_EXPORT = /^export default (require_[\w$]+)\(\);$/mu;

/** The names a converted module exports itself, which Node's lexer also reports. */
const IMPLIED_EXPORTS: ReadonlySet<string> = new Set(["default", "module.exports", "__esModule"]);

/** The suffixes Node tries for a relative require, in order. */
const RESOLVED_SUFFIXES = ["", ".js", ".cjs", ".json", "/index.js", "/index.cjs"];

/** A package file holding a module, which a package without exports lets importers name by path. */
const MODULE_FILE = /\.[cm]?js$/u;

/** A file a module names by URL beside itself, as a worker's script or a wasm binary. */
const URL_FILE = /new URL\(\s*["'`]([^"'`]+)["'`]\s*,\s*import\.meta\.url\s*\)/gu;

/** The package.json fields with a package's main module, browser first as bundlers read them. */
const MAIN_FIELDS = ["browser", "module", "main"];

/** The package.json fields declaring a package's entries. */
const EntryManifest = schema.looseObject({
    exports: schema.unknown().exactOptional(),
    browser: schema.unknown().exactOptional(),
    module: schema.string().exactOptional(),
    main: schema.string().exactOptional(),
});

/** A file a conversion wrote: a bundled module, or an installed file one loads by its URL. */
interface ConvertedFile {
    /** The file's path in the package. */
    readonly path: string;
    /** The file's bytes. */
    readonly bytes: Uint8Array<ArrayBuffer>;
}

/** An npm package converted for a runtime: its files, its exports' modules and its imports. */
export interface ConvertedPackage {
    /** The converted modules, the files they reference and the license files, by package path. */
    readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    /** The module each export subpath resolves to. */
    readonly exports: Readonly<Record<string, string>>;
    /** The installed packages and peers its converted modules import. */
    readonly imported: ReadonlySet<string>;
}

/** The conversion of one npm package to ESM for a runtime. */
export class NpmConversion {
    /** The package's name. */
    readonly name: string;
    /** The runtime the converted modules load on. */
    readonly runtime: Runtime;
    /** The mode the converted modules run in, which their conditions and reads of the mode take. */
    readonly mode: BuildMode;
    /** The installed packages it requires, which stay external. */
    readonly dependencies: ReadonlySet<string>;
    /** The peers it declares, which the tree it sits in provides. */
    readonly peers: ReadonlySet<string>;
    /** The files the conversion reads and writes, and the scheduler its bundler runs under. */
    readonly #environment: Pick<Environment<"files">, "files" | "scheduler">;

    /** Store a package's name, dependencies and peers. */
    constructor(
        name: string,
        dependencies: readonly string[],
        peers: readonly string[],
        runtime: Runtime,
        mode: BuildMode,
        environment: Pick<Environment<"files">, "files" | "scheduler">,
    ) {
        // store the package's requirements, its runtime and mode, and the environment it converts in
        this.name = name;
        this.runtime = runtime;
        this.mode = mode;
        this.dependencies = new Set(dependencies);
        this.peers = new Set(peers);
        this.#environment = environment;
    }

    /** Convert an installed copy's exported modules in place: its files, exports and imports. */
    async convert(
        directory: string,
        installed: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        schedule: <Result>(work: () => Promise<Result>) => Promise<Result> = (work) => work(),
    ): Promise<ConvertedPackage> {
        // read the installed copy where it lies, keying its modules by their paths below it
        const { files, scheduler } = this.#environment;
        const root = await files.realPath(directory);

        // publish a package of plain ES modules as it is, which a link then reads as its source
        const exports = this.#exports(installed);
        const published = this.#publishMaybe(installed, exports);
        if (published !== undefined) {
            return published;
        }

        // convert every other package's modules its exports import, noting the files they import that JavaScript does not load
        const targets = [...new Set(exports.values())].toSorted();
        const modules = targets.filter((path) => MODULE_PATTERN.test(path));
        const imported = new Set<string>();
        const foreign = new Set<string>();
        const converted = new Map<string, Uint8Array<ArrayBuffer>>();
        if (modules.length > 0) {
            // bundle under the caller's scheduler, as its plugin reads the world's files
            const bundled = schedule(() =>
                scheduler.waitUntil(
                    lexer
                        .init()
                        .then(() => this.#rolldown(root, modules, installed, imported, foreign)),
                ),
            );
            for (const { path, bytes } of await bundled) {
                converted.set(path, bytes);
            }
        }

        // keep exported data, referenced files and licenses
        const data = targets.filter((path) => !MODULE_PATTERN.test(path));
        const licenses = [...installed.keys()].filter((path) => LICENSE_PATTERN.test(path));
        for (const path of [...data, ...foreign, ...licenses]) {
            converted.set(path, present(installed.get(path), `${this.name}'s ${path}`));
        }
        NpmConversion.#keepReferenced(converted, installed);

        return { files: converted, exports: Object.fromEntries(exports), imported };
    }

    /** Publish a package as it is when its exports reach plain ES modules alone. */
    #publishMaybe(
        installed: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        exports: ReadonlyMap<string, string>,
    ): ConvertedPackage | undefined {
        // convert a package whose browser field maps its files
        const manifest = EntryManifest.parse(
            JSON.parse(
                new TextDecoder().decode(present(installed.get("package.json"), "package.json")),
            ),
        );
        if (typeof manifest.browser === "object" && manifest.browser !== null) {
            return undefined;
        }

        // leave out exports of CommonJS files and type declarations
        const published = new Map(
            [...exports].filter(([, target]) => !UNIMPORTED_PATTERN.test(target)),
        );

        // follow the modules the exports reach, refusing any a link cannot read as it is
        const targets = [...new Set(published.values())].toSorted();
        const kept = new Map<string, Uint8Array<ArrayBuffer>>();
        const imported = new Set<string>();
        const pending = targets.filter((path) => MODULE_PATTERN.test(path));
        for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
            // refuse a module the installed copy lacks
            const bytes = installed.get(path);
            if (bytes === undefined) {
                return undefined;
            }
            kept.set(path, this.#defined(path, bytes));

            // take its imports, refusing a module without ES module syntax or with a require
            const specifiers = NpmConversion.#moduleImports(path, new TextDecoder().decode(bytes));
            if (specifiers === undefined) {
                return undefined;
            }
            for (const specifier of specifiers) {
                // follow a relative import to the exact module file it names, as a URL names it too
                if (specifier.startsWith(".")) {
                    const target = posix.normalize(posix.join(posix.dirname(path), specifier));
                    const isUrl = new URL(specifier, `file:///${path}`).pathname === `/${target}`;
                    if (!isUrl || !MODULE_PATTERN.test(target) || !installed.has(target)) {
                        return undefined;
                    }
                    if (!kept.has(target) && !pending.includes(target)) {
                        pending.push(target);
                    }
                }
                // take an installed package or peer, refusing a host module and anything else
                else {
                    const name = DependencyName.of(specifier);
                    const isKnown = this.dependencies.has(name) || this.peers.has(name);
                    if (isHostModule(specifier) || !BARE_PATTERN.test(specifier) || !isKnown) {
                        return undefined;
                    }
                    imported.add(name);
                }
            }
        }

        // keep exported data, referenced files and licenses beside the modules
        const data = targets.filter((path) => !MODULE_PATTERN.test(path));
        const licenses = [...installed.keys()].filter((path) => LICENSE_PATTERN.test(path));
        for (const path of [...data, ...licenses]) {
            kept.set(path, present(installed.get(path), `${this.name}'s ${path}`));
        }
        NpmConversion.#keepReferenced(kept, installed);

        return { files: kept, exports: Object.fromEntries(published), imported };
    }

    /** Replace a module's reads of the mode with its string, padded to keep its map's columns. */
    #defined(path: string, bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
        // leave a module that never reads the mode
        const code = new TextDecoder().decode(bytes);
        if (!code.includes(MODE_READ)) {
            return bytes;
        }

        // replace each read with the mode's string
        const { program } = parseSync(path, code, { lang: "js", sourceType: "module" });
        const defined = new MagicString(code);
        const text = JSON.stringify(this.mode);
        const pending: ESTree.Node[] = [program];
        for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
            if (node.type === "MemberExpression" && isModeRead(node)) {
                defined.overwrite(node.start, node.end, text.padEnd(node.end - node.start));
            }
            pending.push(...children(node));
        }

        return new TextEncoder().encode(defined.toString());
    }

    /** List an ES module's imports, absent without module syntax or with a require. */
    static #moduleImports(path: string, code: string): string[] | undefined {
        // read the module's static imports and re-exports
        const { program } = parseSync(path, code, { lang: "js", sourceType: "module" });
        const specifiers: string[] = [];
        let isModule = code.includes("import.meta");
        for (const statement of program.body) {
            const isDeclaration =
                statement.type === "ImportDeclaration" ||
                statement.type === "ExportAllDeclaration" ||
                statement.type === "ExportNamedDeclaration" ||
                statement.type === "ExportDefaultDeclaration";
            isModule ||= isDeclaration;
            if (
                isDeclaration &&
                "source" in statement &&
                statement.source !== null &&
                statement.source !== undefined
            ) {
                specifiers.push(statement.source.value);
            }
        }

        // read its dynamic imports, refusing a computed one and a require
        const pending: ESTree.Node[] = [program];
        for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
            const isRequire =
                node.type === "CallExpression" &&
                node.callee.type === "Identifier" &&
                node.callee.name === "require";
            if (isRequire) {
                return undefined;
            }
            // take a literal dynamic import
            else if (node.type === "ImportExpression") {
                if (node.source.type !== "Literal" || typeof node.source.value !== "string") {
                    return undefined;
                }
                specifiers.push(node.source.value);
            }
            pending.push(...children(node));
        }

        return isModule ? specifiers : undefined;
    }

    /** Keep each installed file a kept module loads by its URL, and those its files load. */
    static #keepReferenced(
        kept: Map<string, Uint8Array<ArrayBuffer>>,
        installed: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    ): void {
        const pending = [...kept.keys()].filter((path) => MODULE_PATTERN.test(path));
        for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
            // read the URLs a module loads relative to itself
            const code = new TextDecoder().decode(present(kept.get(path), path));
            const referenced = [...code.matchAll(URL_REFERENCE)].map((match) =>
                join(dirname(path), present(match[2], `a URL in ${path}`)),
            );

            // keep each installed one once, reading the modules among them in turn
            for (const target of referenced) {
                const bytes = installed.get(target);
                if (bytes !== undefined && !kept.has(target)) {
                    kept.set(target, bytes);
                    if (MODULE_PATTERN.test(target)) {
                        pending.push(target);
                    }
                }
            }
        }
    }

    /** Resolve a converted module's imports by Node's rules. */
    #plugin(
        root: string,
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        seen: Set<string>,
        foreign: Set<string>,
    ): Plugin {
        // leave runtime modules, empty replaced ones, and take requires as Node's require(esm) does
        const hosts = new HostModuleResolver(this.runtime, this.#environment.files);
        const { name, runtime } = this;
        const known = new Set([name, ...this.dependencies, ...this.peers]);

        return {
            name: `destack-npm-${runtime}`,
            resolveId: async (specifier, importer, options) => {
                // leave a relative import of a file JavaScript does not load, such as a component's source, keeping the file
                if (specifier.startsWith(".") && FOREIGN_PATTERN.test(specifier)) {
                    if (importer !== undefined && !importer.startsWith("\0")) {
                        foreign.add(relative(root, join(dirname(importer), specifier)));
                    }

                    return { id: specifier, external: true };
                }
                // keep a stand-in's import of the package it requires external, as the installed copy's neighbors would resolve it
                else if (
                    importer?.startsWith(REQUIRE_PREFIX) === true &&
                    BARE_PATTERN.test(specifier)
                ) {
                    return { id: specifier, external: true };
                }
                // leave relative, package-internal and stand-in modules, and rolldown's helpers' imports, to rolldown
                else if (
                    importer === undefined ||
                    importer.startsWith("\0") ||
                    !BARE_PATTERN.test(specifier)
                ) {
                    return null;
                }
                const isRequire = options.kind === "require-call";
                const resolution =
                    runtime === "workerd" && WORKERD_SCHEME.test(specifier)
                        ? "external"
                        : await hosts.classify(specifier, importer);
                const imported = DependencyName.of(specifier);
                // leave a runtime module, and empty one a `browser` field replaces
                if (resolution === "external" || resolution === "empty") {
                    const required = isRequire ? `${REQUIRE_PREFIX}${specifier}` : null;

                    return resolution === "empty"
                        ? EMPTY_MODULE
                        : (required ?? { id: specifier, external: true });
                }
                // fail a require of what the runtime lacks when it runs, as Node fails a missing module
                else if ((resolution === "unavailable" || !known.has(imported)) && isRequire) {
                    return `${ABSENT_PREFIX}${specifier}`;
                }
                // leave an import of what the runtime lacks, which fails once the runtime loads it
                else if (resolution === "unavailable" || !known.has(imported)) {
                    return { id: specifier, external: true };
                }
                // mark an installed package or peer external, required through its stand-in
                else {
                    seen.add(imported);

                    return isRequire
                        ? `${REQUIRE_PREFIX}${specifier}`
                        : { id: specifier, external: true };
                }
            },
            transform(code, id) {
                // load each installed file a module references by its URL from wherever the bundle puts the module
                if (id.startsWith("\0") || !id.startsWith(`${root}${sep}`)) {
                    return null;
                }
                const path = relative(root, id);
                const rewritten = new MagicString(code);
                for (const match of code.matchAll(URL_REFERENCE)) {
                    const target = join(dirname(path), present(match[2], `a URL in ${path}`));
                    const source = files.get(target);
                    if (source !== undefined) {
                        const reference = this.emitFile({
                            type: "asset",
                            fileName: target,
                            source,
                        });
                        rewritten.overwrite(
                            match.index,
                            match.index + match[0].length,
                            `new URL(import.meta.ROLLUP_FILE_URL_${reference})`,
                        );
                    }
                }

                return rewritten.hasChanged()
                    ? { code: rewritten.toString(), map: rewritten.generateMap({ hires: true }) }
                    : null;
            },
            load: (id) => {
                // load a stand-in as JavaScript, whatever its specifier's extension
                const code = NpmConversion.#standIn(id, runtime);

                return code === null ? null : { code, moduleType: "js" };
            },
            renderChunk(code, chunk) {
                // export a module rolldown read as CommonJS by its names
                const facade = chunk.facadeModuleId;
                const isCommonJS =
                    facade !== null && this.getModuleInfo(facade)?.inputFormat === "cjs";

                return NpmConversion.#exportConverted(code, facade, isCommonJS, root, files);
            },
        };
    }

    /** Write the module standing in for a require, an absent package or an emptied host module. */
    static #standIn(id: string, runtime: Runtime): string | null {
        // require a runtime module by its default, and a package by its `module.exports` export
        if (id.startsWith(REQUIRE_PREFIX)) {
            const specifier = JSON.stringify(id.slice(REQUIRE_PREFIX.length));
            const exported = isBuiltin(id.slice(REQUIRE_PREFIX.length))
                ? "m.default"
                : 'Object.hasOwn(m, "module.exports") ? m["module.exports"] : m';

            return `import * as m from ${specifier};\nmodule.exports = ${exported};\n`;
        }
        // fail a require of what the runtime lacks when the require runs
        else if (id.startsWith(ABSENT_PREFIX)) {
            const specifier = id.slice(ABSENT_PREFIX.length);
            const message = JSON.stringify(
                isHostModule(specifier)
                    ? `host module is unavailable on ${runtime}: ${specifier}`
                    : `Cannot find module '${specifier}'`,
            );

            return `module.exports = {};\nthrow Object.assign(new Error(${message}), { code: "MODULE_NOT_FOUND" });\n`;
        }
        // export nothing for an emptied host module
        else if (id === EMPTY_MODULE) {
            return "module.exports = {};\n";
        }

        return null;
    }

    /** The conditions the package's imports resolve under, as an ES module importer's. */
    get conditions(): string[] {
        return [...runtimeConditions(this.runtime, this.mode), "import", "default"];
    }

    /** Map each export subpath to the file it resolves to under the runtime's conditions. */
    #exports(files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>): Map<string, string> {
        // read the package's exports by subpath, else its first main field
        const manifest = EntryManifest.parse(
            JSON.parse(
                new TextDecoder().decode(present(files.get("package.json"), "package.json")),
            ),
        );
        const main = MAIN_FIELDS.map((field) => Reflect.get(manifest, field)).find(
            (value): value is string => typeof value === "string",
        );

        // export a package without exports at its main module and its other modules by path, as Node resolves them
        const paths = [...files.keys()].filter((path) => path !== "package.json");
        const subpaths =
            manifest.exports === undefined
                ? [
                      [".", main ?? "index.js"] as const,
                      ...NpmConversion.#importable(
                          paths,
                          files,
                          Reflect.get(manifest, "browser"),
                      ).map((path) => [`./${path}`, `./${path}`] as const),
                  ]
                : this.#subpaths(manifest.exports);
        const exported = new Map<string, string>();
        for (const [subpath, target] of subpaths) {
            // take a plain target
            const path = target.replace(/^\.\//u, "");
            if (!path.includes("*")) {
                const module = NpmConversion.#moduleAt(path, files);
                if (module !== undefined && module !== "package.json") {
                    exported.set(subpath, module);
                }
            }
            // take each file a pattern matches
            else {
                const [prefix = "", suffix = ""] = path.split("*");
                const [before = "", after = ""] = subpath.split("*");
                for (const module of paths) {
                    if (module.startsWith(prefix) && module.endsWith(suffix)) {
                        const match = module.slice(prefix.length, module.length - suffix.length);
                        exported.set(`${before}${match}${after}`, module);
                    }
                }
            }
        }

        return exported;
    }

    /** List the modules others may import by path, but URL-loaded and browser-mapped ones. */
    static #importable(
        paths: readonly string[],
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        browser: unknown,
    ): string[] {
        // read the files the browser field maps to another module or to none, named with or without their extension
        const mapped = new Set(
            typeof browser === "object" && browser !== null
                ? Object.keys(browser).map((path) => NpmConversion.#bare(path))
                : [],
        );

        // read the files each module names by URL beside itself
        const modules = paths.filter((path) => MODULE_FILE.test(path));
        const loaded = new Set(
            modules.flatMap((path) =>
                [...new TextDecoder().decode(files.get(path)).matchAll(URL_FILE)].map(
                    ([, url = ""]) => posix.normalize(posix.join(posix.dirname(path), url)),
                ),
            ),
        );

        return modules.filter(
            (path) => !loaded.has(path) && !mapped.has(NpmConversion.#bare(path)),
        );
    }

    /** Name a package path as resolution reads it, its module extension left off. */
    static #bare(path: string): string {
        return posix.normalize(path).replace(MODULE_FILE, "");
    }

    /** List an exports field's subpaths with the target each maps to. */
    #subpaths(exports: unknown): (readonly [string, string])[] {
        // read a subpath map by its keys, and any other form as the package's root
        const isSubpaths =
            typeof exports === "object" &&
            exports !== null &&
            !Array.isArray(exports) &&
            Object.keys(exports).some((key) => key.startsWith("."));
        const entries = isSubpaths ? Object.entries(exports) : [[".", exports] as const];

        return entries.flatMap(([subpath, value]) => {
            const [target] = this.#exportTargets(value);

            return target === undefined ? [] : [[subpath, target] as const];
        });
    }

    /** List the file an export's conditions map to under the runtime's conditions. */
    #exportTargets(exports: unknown): string[] {
        // take a path, the first alternative that maps, or the first condition the runtime matches
        if (typeof exports === "string") {
            return [exports];
        } else if (Array.isArray(exports)) {
            return exports.flatMap((each) => this.#exportTargets(each)).slice(0, 1);
        } else if (typeof exports !== "object" || exports === null) {
            return [];
        }
        const { conditions } = this;
        const matched = Object.entries(exports).find(([condition]) =>
            conditions.includes(condition),
        );

        return matched === undefined ? [] : this.#exportTargets(matched[1]);
    }

    /** Export a converted CommonJS module by default, by `module.exports` and by name. */
    static #exportConverted(
        code: string,
        id: string | null,
        isCommonJS: boolean,
        root: string,
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    ): string {
        // match rolldown's export of a converted module
        const match = CONVERTED_EXPORT.exec(code);

        // refuse a CommonJS module rendered without rolldown's wrapper
        if (match === null && isCommonJS) {
            throw BuildError.of(
                "BUNDLE_INVALID",
                `CommonJS export of '${id}' is invalid: unrecognized`,
            );
        }
        // leave an ES module
        else if (match === null) {
            return code;
        }
        // evaluate an absent dependency's stand-in only when required
        else if (id?.startsWith(ABSENT_PREFIX) === true) {
            return code.replace(CONVERTED_EXPORT, "");
        }

        // export the exports by default, or their default once transpiled from ESM, as bundlers do
        const required = match[1];
        const lines = [
            `const exported = ${required}();`,
            "const exportedDefault = exported?.__esModule === true ? exported.default : exported;",
            'export { exportedDefault as default, exported as "module.exports" };',
        ];

        // export each name Node's lexer finds, following the package's re-exports
        const path = id !== null && id.startsWith(`${root}${sep}`) ? relative(root, id) : undefined;
        const names =
            path === undefined
                ? []
                : NpmConversion.#namesOf(path.split(sep).join("/"), files, new Set());
        for (const [index, name] of names.entries()) {
            lines.push(`const named${index} = exported[${JSON.stringify(name)}];`);
            lines.push(`export { named${index} as ${JSON.stringify(name)} };`);
        }

        // replace with a function, as a wrapper name's `$` would read as a replacement pattern
        return code.replace(CONVERTED_EXPORT, () => lines.join("\n"));
    }

    /** List the names a CommonJS module exports as Node's lexer reads them, re-exports included. */
    static #namesOf(
        path: string,
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        visited: Set<string>,
    ): string[] {
        // read each module once
        const source = files.get(path);
        if (source === undefined || visited.has(path)) {
            return [];
        }
        visited.add(path);

        // take the module's names, then the names of the package modules it re-exports
        const lexed = lexer.parse(new TextDecoder().decode(source));
        const names = new Set(lexed.exports.filter((name) => !IMPLIED_EXPORTS.has(name)));
        for (const reexport of lexed.reexports.filter((each) => each.startsWith("."))) {
            const target = NpmConversion.#moduleAt(
                join(dirname(path), reexport).split(sep).join("/"),
                files,
            );
            for (const name of target === undefined
                ? []
                : NpmConversion.#namesOf(target, files, visited)) {
                names.add(name);
            }
        }

        return [...names].toSorted();
    }

    /** Find the module a relative require names, trying Node's extensions and index files. */
    static #moduleAt(
        path: string,
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    ): string | undefined {
        return RESOLVED_SUFFIXES.map((suffix) => `${path}${suffix}`).find((each) =>
            files.has(each),
        );
    }

    /** Bundle the exported modules below a root to ESM, a chunk each, sharing the rest. */
    async #rolldown(
        root: string,
        modules: readonly string[],
        files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
        imported: Set<string>,
        foreign: Set<string>,
    ): Promise<ConvertedFile[]> {
        // resolve imports as the bundled form did, leaving other packages external
        const bundle = await rolldown({
            input: Object.fromEntries(modules.map((path) => [path, join(root, path)])),
            cwd: root,
            // read no tsconfig a package publishes, whose extends name absent development packages
            tsconfig: false,
            // shim requires with Node's module on workerd, which has it, and inline them for the browser
            platform: this.runtime === "browser" ? "browser" : "node",
            // run its reads of the mode in the conversion's mode
            transform: { define: { [MODE_READ]: JSON.stringify(this.mode) } },
            logLevel: "silent",
            resolve: {
                conditionNames: this.conditions,
                mainFields: MAIN_FIELDS,
                aliasFields: [["browser"]],
            },
            plugins: [this.#plugin(root, files, imported, foreign)],
        });
        try {
            // key each export's chunk by its module's path, and shared chunks below the helpers' directory
            const rooted = `${root}${sep}`.replaceAll(/[^\w]/gu, "_");
            const shared = (name: string) =>
                `${HELPER_DIRECTORY}/${name.replaceAll(/[^\w]/gu, "_").replace(rooted, "")}-[hash].js`;
            const generated = await bundle.generate({
                format: "esm",
                // name an export's chunk by the export's path, which a browser field may alias to another module
                entryFileNames: (chunk) =>
                    modules.includes(chunk.name) ? chunk.name : shared(chunk.name),
                chunkFileNames: (chunk) => shared(chunk.name),
            });

            // answer each chunk's code, and each file a module loads by its URL
            return generated.output.map((file) =>
                file.type === "chunk"
                    ? { path: file.fileName, bytes: new TextEncoder().encode(file.code) }
                    : {
                          path: file.fileName,
                          bytes:
                              typeof file.source === "string"
                                  ? new TextEncoder().encode(file.source)
                                  : new Uint8Array(file.source),
                      },
            );
        } finally {
            await bundle.close();
        }
    }
}

/** Report whether a member expression reads `process.env.NODE_ENV`. */
function isModeRead(node: ESTree.MemberExpression): boolean {
    // match `process.env` as its object
    const { object } = node;
    const isEnvironment =
        object.type === "MemberExpression" &&
        !object.computed &&
        object.object.type === "Identifier" &&
        object.object.name === "process" &&
        object.property.type === "Identifier" &&
        object.property.name === "env";

    // match `NODE_ENV` as its key
    const isNamed =
        !node.computed && node.property.type === "Identifier" && node.property.name === "NODE_ENV";

    return isEnvironment && isNamed;
}
