import { createHash } from "node:crypto";
import type MagicString from "magic-string";
import type { ESTree } from "rolldown/utils";
import { dirname, relative, sep } from "node:path";
import type { DeclarationSite } from "../definition/declaration.ts";
import { ModuleMetadata, PackageModule } from "../definition/metadata.ts";
import { DeclarationName, DependencyName } from "../definition/package.ts";
import { canonicalize, Digest, nth, schema } from "@destack/schema";
import type { TransformCache } from "../build/build.ts";
import type { Resolver } from "../resolver/index.ts";

/** The module-local binding with injected metadata. */
const BINDING = "__destackModule";

/** The module recording declarations: a pass-through, except where a build evaluates them. */
export const DECLARED_MODULE = "virtual:destack-declared";

/** The pass-through declaration recorder, which leaves each declaration as it is. */
export const DECLARED_PASSTHROUGH = "export const declare = (value) => value;\n";

/** The module-local binding of the declaration recorder. */
const DECLARE = "__destackDeclare";

/** The source of each static import or re-export: one line after a `from` outside a string. */
const IMPORT_SOURCE = /(?<!["'])\bfrom\s*["']([^"'\n]+)["']/gu;

/** The package declaring the scenario constructor. */
const SCENARIO_PACKAGE = "@destack/scenario";

/** The constructors whose names the transform qualifies by what their definitions show. */
const QUALIFIED = new Set(["defineScenario"]);

/** A transform cache entry: the digest of what a module's transform read, and its result. */
const TransformEntry = schema.object({
    /** The digest of the module's package, imported stamps and text. */
    inputs: schema.string(),
    /** The stamped text, null for a module left unchanged. */
    code: schema.string().nullable(),
});

/** A function the module transform passes the calling module to, as one import reads it. */
export interface StampedFunction {
    /** The name of the package exporting it. */
    readonly owner: string;
    /** Its export path, such as `defineObject` or `t.context`. */
    readonly name: string;
    /** The parameter position where the transform passes the calling module. */
    readonly module: number;
    /** Whether its package's build describes what it returns as a declaration. */
    readonly isDeclaration: boolean;
}

/** A package directory and the metadata its modules receive. */
export interface ModulePackage {
    /** The directory containing destack.json and package.json. */
    readonly directory: string;
    /** The metadata injected into each module of the package. */
    readonly metadata: ModuleMetadata;
}

/** A local import binding of a package with stamped functions. */
interface Binding {
    /** The import's stamped functions, by export path. */
    readonly functions: ReadonlyMap<string, StampedFunction>;
    /** The export path the binding references, empty for a namespace. */
    readonly path: readonly string[];
}

/** A build's module transformer: it stamps each module once per text, whichever pass reads it. */
export class ModuleTransformer {
    /** The resolver finding the packages the modules belong to and import from. */
    readonly resolver: Resolver;
    /** The cache of transforms shared across processes, absent for none. */
    readonly #cache: TransformCache | undefined;
    /** The stamped functions of each import, by package name and importing directory. */
    readonly #imported = new Map<string, ReadonlyMap<string, StampedFunction>>();
    /** The digest of the transformer's own code, which every cache key includes. */
    #transformer: Promise<Digest> | undefined;
    /** The canonical JSON of each package's imported stamps. */
    readonly #stamps = new WeakMap<ReadonlyMap<string, StampedFunction>, string>();
    /** Whether to retain each module's source and transform in memory across repeated passes. */
    readonly #isMemoized: boolean;
    /** Each module's text and its transform, by path. */
    readonly #transformed = new Map<
        string,
        { readonly code: string; readonly result: Promise<string | undefined> }
    >();

    /** Stamp modules of the packages a resolver finds, through a cache if given. */
    constructor(options: {
        /** The cache of transforms shared across processes. */
        readonly cache?: TransformCache;
        /** The resolver finding the packages modules belong to and import from. */
        readonly resolver: Resolver;
        /** Whether to retain transforms in memory for repeated passes, true by default. */
        readonly isMemoized?: boolean;
    }) {
        // keep the cache and the resolver
        this.#cache = options.cache;
        this.resolver = options.resolver;
        this.#isMemoized = options.isMemoized ?? true;
    }

    /** Stamp a module of a Destack package, once per text, absent for one that needs no stamps. */
    transform(code: string, path: string): Promise<string | undefined> {
        // skip in-memory retention when the caller loads each module once
        if (!this.#isMemoized) {
            return this.#transform(code, path);
        }

        // reuse the transform of the same text
        const previous = this.#transformed.get(path);
        if (previous?.code === code) {
            return previous.result;
        }

        // stamp the module once
        const result = this.#transform(code, path);
        this.#transformed.set(path, { code, result });

        return result;
    }

    /** Find the Destack package containing a module, absent outside Destack packages. */
    async package(path: string): Promise<ModulePackage | undefined> {
        // find the package scope and its definition
        const scope = await this.resolver.package(dirname(path));
        const definition =
            scope === undefined ? undefined : await this.resolver.definition(scope.directory);
        if (scope === undefined || definition === undefined) {
            return undefined;
        }

        // stamp its modules at the version it resolves at
        const metadata = ModuleMetadata.parse({
            package: { id: definition.id, name: scope.name, version: scope.version },
        });

        return { directory: scope.directory, metadata };
    }

    /** Read the stamped functions a module specifier imports, by export path. */
    async stamps(
        specifier: string,
        path: string,
        metadata: ModuleMetadata,
    ): Promise<ReadonlyMap<string, StampedFunction>> {
        // read relative imports from the module's own package, and bare imports from the named package
        const owner = specifier.startsWith(".")
            ? metadata.package.name
            : DependencyName.of(specifier);
        const key = `${owner}\0${dirname(path)}`;
        const known = this.#imported.get(key);
        if (known !== undefined) {
            return known;
        }

        // keep each stamped function's module parameter, and whether it constructs declarations
        const directory = await this.resolver.directory(owner, dirname(path));
        const definition =
            directory === undefined ? undefined : await this.resolver.definition(directory);
        const constructors = definition?.declarations ?? {};
        const imported = new Map(
            Object.entries(definition?.stamps ?? {}).map(([name, stamp]) => [
                name,
                {
                    owner,
                    name,
                    module: stamp.module,
                    isDeclaration: Object.hasOwn(constructors, name),
                },
            ]),
        );
        this.#imported.set(key, imported);

        return imported;
    }

    /** Inject module metadata into import.meta.destack and stamped calls and tags, in place. */
    async stamp(code: string, path: string, owner: ModulePackage): Promise<string | undefined> {
        // skip modules without metadata reads or imported stamped functions
        if (!(await this.#isStampable(code, path, owner.metadata))) {
            return undefined;
        }

        // load the parser, the visitor and the editor, which only a module needing stamps uses
        const [parser, utilities, editor] = await Promise.all([
            import("rolldown/parseAst"),
            import("rolldown/utils"),
            import("magic-string"),
        ]);

        // collect the local bindings of imports from packages with stamped functions
        const program = parser.parseAst(
            code,
            { lang: /\.[cm]?tsx$/u.test(path) ? "tsx" : "ts" },
            path,
        );
        const bindings = new Map<string, Binding>();
        for (const statement of program.body) {
            if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
                continue;
            }
            const functions = await this.stamps(statement.source.value, path, owner.metadata);
            if (functions.size === 0) {
                continue;
            }
            for (const specifier of statement.specifiers) {
                // bind named value imports by their exported name
                if (
                    specifier.type === "ImportSpecifier" &&
                    specifier.importKind !== "type" &&
                    specifier.imported.type === "Identifier"
                ) {
                    bindings.set(specifier.local.name, {
                        functions,
                        path: [specifier.imported.name],
                    });
                }
                // bind namespaces by their members
                else if (specifier.type === "ImportNamespaceSpecifier") {
                    bindings.set(specifier.local.name, { functions, path: [] });
                }
            }
        }

        // replace metadata reads, pass the module to stamped calls and tags, and record declaration sites
        const source = new editor.default(code);
        const lines = lineStarts(code);
        const bound = moduleBindings(program);
        const module = relative(owner.directory, path).split(sep).join("/");
        const recorded = new Set<number>();
        let isChanged = false;
        let isDeclaring = false;
        new utilities.Visitor({
            // replace metadata reads with the module binding
            MemberExpression(node) {
                if (isMetadataRead(node)) {
                    source.overwrite(node.start, node.end, BINDING);
                    isChanged = true;
                }
            },
            // append the module to stamped calls that omit it, and record declaration sites
            CallExpression(node) {
                // append the module, and qualify an example's or scenario's name by what it shows
                if (stampCall(node, bindings, source)) {
                    isChanged = true;
                }
                if (qualifyName(node, bindings, source)) {
                    isChanged = true;
                }

                // record a declaration at the end of its chained calls, once
                const root = chainRoot(node);
                const stamped = findStamp(root.callee, bindings);
                if (stamped?.isDeclaration === true && !recorded.has(root.start)) {
                    recorded.add(root.start);
                    const site = {
                        package: stamped.owner,
                        constructor: stamped.name,
                        module,
                        ...lineColumn(lines, root.start),
                        binding: bound.get(root.start) ?? "none",
                    } satisfies DeclarationSite;
                    source.prependRight(node.start, `${DECLARE}(`);
                    source.appendLeft(node.end, `, ${JSON.stringify(site)})`);
                    isChanged = true;
                    isDeclaring = true;
                }
            },
            // tag the template with the stamped tag's module form
            TaggedTemplateExpression(node) {
                const stamped = findStamp(node.tag, bindings);
                if (stamped !== undefined) {
                    source.appendLeft(
                        node.tag.end,
                        `.withModule(${moduleArguments(stamped.module, 0)})`,
                    );
                    isChanged = true;
                }
            },
        }).visit(program);
        if (!isChanged) {
            return undefined;
        }

        // declare the frozen binding, and import a declaring module's recorder, on the first line after any hashbang
        const start = code.startsWith("#!") ? code.indexOf("\n") + 1 : 0;
        source.prependLeft(
            start,
            `${PackageModule.import(owner.metadata.package.id)} const ${BINDING} = Object.freeze({ package: ${PackageModule.binding} }); `,
        );
        if (isDeclaring) {
            source.prependLeft(
                start,
                `import { declare as ${DECLARE} } from ${JSON.stringify(DECLARED_MODULE)}; `,
            );
        }

        return source.toString();
    }

    /** Stamp a module of a Destack package, reading its entry from the cache. */
    async #transform(code: string, path: string): Promise<string | undefined> {
        // leave files outside Destack packages unchanged, and stamp the others without a cache
        const owner = await this.package(path);
        if (owner === undefined) {
            return undefined;
        }
        const cache = this.#cache;
        if (cache === undefined) {
            return await this.stamp(code, path, owner);
        }

        // take the module's cache entry while what it read stays the same, one entry per transformer and path
        this.#transformer ??= this.#identify();
        const slot = ModuleTransformer.#hash([await this.#transformer, path, this.resolver.source]);
        const inputs = await this.#inputs(code, path, owner);
        const stored = await cache.read(slot);
        const entry =
            stored === undefined
                ? undefined
                : TransformEntry.parse(JSON.parse(new TextDecoder().decode(stored)));
        if (entry?.inputs === inputs) {
            return entry.code ?? undefined;
        }

        // stamp it and write its entry, replacing the entry of an earlier text
        const result = await this.stamp(code, path, owner);
        const written = { inputs, code: result ?? null };
        await cache.write(slot, new TextEncoder().encode(JSON.stringify(written)));

        return result;
    }

    /** Digest what a module's transform reads: its package, imported stamps and text. */
    async #inputs(code: string, path: string, owner: ModulePackage): Promise<Digest> {
        // read the stamped functions of each package the module imports from
        const specifiers = [...code.matchAll(IMPORT_SOURCE)].flatMap(([, specifier]) =>
            specifier === undefined ? [] : [specifier],
        );
        const stamps = await Promise.all(
            specifiers.map(async (specifier) => {
                const imported = await this.stamps(specifier, path, owner.metadata);

                return `[${JSON.stringify(specifier)},${this.#canonical(imported)}]`;
            }),
        );

        // digest them with the package and the text
        return ModuleTransformer.#hash([owner.metadata.package.id, `[${stamps.join(",")}]`, code]);
    }

    /** Write a package's imported stamps as canonical JSON once. */
    #canonical(imported: ReadonlyMap<string, StampedFunction>): string {
        // reuse the written text
        const known = this.#stamps.get(imported);
        if (known !== undefined) {
            return known;
        }
        const text = canonicalize([...imported]);
        this.#stamps.set(imported, text);

        return text;
    }

    /** Report whether a module reads its metadata or imports a stamped function, unparsed. */
    async #isStampable(code: string, path: string, metadata: ModuleMetadata): Promise<boolean> {
        // read the metadata
        if (code.includes("import.meta.destack")) {
            return true;
        }

        // find a stamped function's root among the module's import sources
        for (const [, specifier] of code.matchAll(IMPORT_SOURCE)) {
            if (specifier === undefined) {
                throw new TypeError("the import source pattern captures no specifier");
            }
            const functions = await this.stamps(specifier, path, metadata);
            if (
                [...functions.keys()].some((name) => code.includes(name.split(".", 1)[0] ?? name))
            ) {
                return true;
            }
        }

        return false;
    }

    /** Digest the code of the modules that decide every stamp. */
    async #identify(): Promise<Digest> {
        // read the transform, the resolver, the parser and the editor, or the program bundling them
        const isBundled = !import.meta.url.endsWith(".ts");
        const modules = isBundled
            ? [new URL(import.meta.url)]
            : [
                  new URL("./transform.ts", import.meta.url),
                  new URL("../resolver/resolver.ts", import.meta.url),
                  new URL(import.meta.resolve("magic-string")),
                  new URL(import.meta.resolve("rolldown/parseAst")),
              ];
        const sources = await Promise.all(
            modules.map((url) => this.resolver.files.readTextFile(url.pathname)),
        );

        return ModuleTransformer.#hash(sources);
    }

    /** Hash texts with SHA-256 at once, each ended by a NUL, as a host keys each module. */
    static #hash(texts: readonly string[]): Digest {
        // hash each text and its end
        const hash = createHash("sha256");
        for (const text of texts) {
            hash.update(text);
            hash.update("\0");
        }
        const digest = hash.digest("hex");
        if (!Digest.is(digest)) {
            throw new TypeError(`hash '${digest}' is not a digest`);
        }

        return digest;
    }
}

/** Map each module-level constant's initializer, by its start, to whether its module exports it. */
function moduleBindings(program: ESTree.Program): Map<number, DeclarationSite["binding"]> {
    // list the local names an export list exports
    const listed = new Set<string>();
    for (const statement of program.body) {
        if (statement.type === "ExportNamedDeclaration" && statement.source === null) {
            for (const specifier of statement.specifiers) {
                if (specifier.local.type === "Identifier") {
                    listed.add(specifier.local.name);
                }
            }
        }
    }

    // map each constant's initializer, exported where declared or listed
    const bound = new Map<number, DeclarationSite["binding"]>();
    for (const statement of program.body) {
        const isDeclaredExported =
            statement.type === "ExportNamedDeclaration" &&
            statement.declaration?.type === "VariableDeclaration";
        const declaration = isDeclaredExported
            ? statement.declaration
            : statement.type === "VariableDeclaration"
              ? statement
              : undefined;
        for (const declarator of declaration?.type === "VariableDeclaration"
            ? declaration.declarations
            : []) {
            if (declarator.init !== null && declarator.id.type === "Identifier") {
                const isExported = isDeclaredExported || listed.has(declarator.id.name);
                bound.set(declarator.init.start, isExported ? "exported" : "unexported");
            }
        }
    }

    return bound;
}

/** Append the module binding to a stamped call, padding omitted arguments, reporting success. */
function stampCall(
    node: ESTree.CallExpression,
    bindings: ReadonlyMap<string, Binding>,
    source: MagicString,
): boolean {
    // skip other calls, calls passing their module explicitly, and spread arguments
    const stamped = findStamp(node.callee, bindings);
    const values = node.arguments;
    if (
        stamped === undefined ||
        values.length > stamped.module ||
        values.some((value) => value.type === "SpreadElement")
    ) {
        return false;
    }

    // append after the last argument
    const appended = moduleArguments(stamped.module, values.length);
    const last = values.at(-1);
    if (last) {
        source.appendLeft(last.end, `, ${appended}`);
    }
    // insert into empty argument lists before the closing parenthesis
    else {
        source.appendLeft(node.end - 1, appended);
    }

    return true;
}

/** Qualify an example's or scenario's literal name by what its `of` shows, reporting success. */
function qualifyName(
    node: ESTree.CallExpression,
    bindings: ReadonlyMap<string, Binding>,
    source: MagicString,
): boolean {
    // take a definition call of the package's examples or scenarios with an object literal
    const stamped = findStamp(node.callee, bindings);
    const [definition] = node.arguments;
    if (
        stamped?.owner !== SCENARIO_PACKAGE ||
        !QUALIFIED.has(stamped.name) ||
        definition?.type !== "ObjectExpression"
    ) {
        return false;
    }

    // read the shown identifier, or a namespace member's name, and the literal name
    const field = (key: string) =>
        definition.properties.find(
            (property) =>
                property.type === "Property" &&
                property.key.type === "Identifier" &&
                property.key.name === key,
        );
    const of = field("of");
    const name = field("name");
    const shown =
        of?.type !== "Property"
            ? undefined
            : of.value.type === "Identifier"
              ? of.value.name
              : of.value.type === "MemberExpression" && of.value.property.type === "Identifier"
                ? of.value.property.name
                : undefined;
    if (
        shown === undefined ||
        name?.type !== "Property" ||
        name.value.type !== "Literal" ||
        typeof name.value.value !== "string"
    ) {
        return false;
    }

    // write the qualified name over the literal
    const qualified = DeclarationName.qualify(shown, name.value.value);
    source.overwrite(name.value.start, name.value.end, JSON.stringify(qualified));

    return true;
}

/** Find the stamped function an import or member chain reads. */
function findStamp(
    expression: ESTree.Expression,
    bindings: ReadonlyMap<string, Binding>,
): StampedFunction | undefined {
    // collect the member names down to the root identifier
    const members: string[] = [];
    let current = expression;
    while (
        current.type === "MemberExpression" &&
        !current.computed &&
        current.property.type === "Identifier"
    ) {
        members.unshift(current.property.name);
        current = current.object;
    }
    if (current.type !== "Identifier") {
        return undefined;
    }

    // resolve the root's import to the export path
    const binding = bindings.get(current.name);

    return binding?.functions.get([...binding.path, ...members].join("."));
}

/** Find the first call of a chain of calls, such as `defineY` in `defineY().implement()`. */
function chainRoot(node: ESTree.CallExpression): ESTree.CallExpression {
    // follow each call's callee to the call it chains on
    let root = node;
    while (
        root.callee.type === "MemberExpression" &&
        root.callee.object.type === "CallExpression"
    ) {
        root = root.callee.object;
    }

    return root;
}

/** List the offset each line of a source starts at. */
function lineStarts(code: string): number[] {
    const starts = [0];
    for (let index = code.indexOf("\n"); index >= 0; index = code.indexOf("\n", index + 1)) {
        starts.push(index + 1);
    }

    return starts;
}

/** Read the zero-based line and column of an offset. */
function lineColumn(lines: readonly number[], offset: number): { line: number; column: number } {
    // find the last line starting at or before the offset
    let low = 0;
    let high = lines.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (nth(lines, middle) <= offset) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }

    return { line: low, column: offset - nth(lines, low) };
}

/** Write the arguments placing the module binding at its position after the given ones. */
function moduleArguments(position: number, given: number): string {
    const padding = Array.from({ length: position - given }, () => "undefined");

    return [...padding, BINDING].join(", ");
}

/** Report whether a member expression reads import.meta.destack. */
function isMetadataRead(node: ESTree.MemberExpression): boolean {
    return (
        !node.computed &&
        node.object.type === "MetaProperty" &&
        node.property.type === "Identifier" &&
        node.property.name === "destack"
    );
}
