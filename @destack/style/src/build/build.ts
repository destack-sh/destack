import * as stylex from "@stylexswc/rs-compiler";
import { type Selector, transform } from "lightningcss";
import type { Environment } from "@destack/environment";
import { basename, dirname, join, relative } from "node:path";
import { type BuildExtension, type Plugin, runtimeCss } from "@destack/package/build";
import { Digest, schema } from "@destack/schema";
import type { TransformCache } from "@destack/package/build";
import type { Resolver } from "@destack/package/resolver";
import { DependencyName } from "@destack/package";
import { BuildListCache, BuildReader, MANIFEST_PATH } from "@destack/package/manifest";
import type { Runtime } from "@destack/package/runtime";

/** The stylesheet module that carries the StyleX rules a document uses. */
const SHEET_ID = "virtual:stylex.css";

/** The package.json exports of a package, whose `types` target is the source of a built export. */
const PackageExports = schema.looseObject({
    exports: schema
        .record(
            schema.string(),
            schema.union([
                schema.string(),
                schema.looseObject({ types: schema.string().exactOptional() }),
            ]),
        )
        .exactOptional(),
});

/** A bare import of a package's theme file, its specifier captured. */
const THEME_IMPORT = /\bfrom\s*["']([^"'./][^"']*\.stylex)["']/gu;

/** An import of a style file, its specifier captured. */
const STYLE_IMPORT = /\bfrom\s*["']([^"']+\.stylex(?:\.[cm]?[jt]sx?)?)["']/gu;

/** The path of a style file. */
const STYLE_FILE = /\.stylex\.[cm]?[jt]sx?$/u;

/** The stylesheet module's resolved identifier, prefixed as Vite marks virtual modules. */
const RESOLVED_SHEET_ID = `\0${SHEET_ID}`;

/** The name of the stylesheet each build writes its StyleX rules into. */
const SHEET_FILE = "stylex.css";

/** The file with a build's StyleX constants. */
const CONSTANTS_FILE = "stylex.json";

/** One StyleX rule: its class name, its left-to-right and right-to-left text, and its priority. */
const Rule = schema.tuple([
    schema.string().min(1),
    schema.object({
        ltr: schema.string(),
        rtl: schema.string().nullable().exactOptional(),
        constKey: schema.string().exactOptional(),
        constVal: schema.union([schema.string(), schema.number()]).exactOptional(),
    }),
    schema.number(),
]);
/** One StyleX rule. */
type Rule = schema.Infer<typeof Rule>;

/** The constants of a build, by module path. */
const ConstantFile = schema.array(schema.tuple([schema.string().min(1), schema.array(Rule)]));

/** The package of the styles. */
const STYLE_PACKAGE = "@destack/style";

/** The packages whose imports StyleX compiles. */
const IMPORT_SOURCES = ["@stylexjs/stylex", STYLE_PACKAGE];

/**
 * The pattern of code that imports from StyleX or `@destack/style`.
 *
 * The bundler matches it natively before StyleX reads each module.
 */
const IMPORT_SOURCE_PATTERN = /@stylexjs\/stylex|@destack\/style/u;

/** The modules StyleX compiles: JavaScript and TypeScript, with or without JSX. */
const MODULE_PATTERN = /\.[cm]?[jt]sx?(?:\?|$)/u;

/** The layers StyleX's rules come after: resets and element defaults, then global components. */
const LAYERS = { before: ["base", "components"] };

/**
 * The number of rule layers, one per thousand of priority.
 *
 * StyleX adds up to 4000 for a property, 5000 for a pseudo-element, and some for each condition.
 */
const PRIORITY_LAYERS = 16;

/** The least priority StyleX writes into a layer. */
const LAYER_PRIORITY = 0.1;

/**
 * The constants of each build, by its directory.
 *
 * A build's directory never changes, so each is read once.
 */
const CONSTANTS = new Map<string, Promise<schema.Infer<typeof ConstantFile>>>();

/** The directory a dependency's modules lie below in its build's tree. */
const NODE_MODULES = "/node_modules/";

/** The code that writes a sheet, read once for the sheet's cache key. */
let SHEET_IDENTITY: Promise<readonly string[]> | undefined;

/** Compile StyleX styles in builds of packages that depend on `@destack/style`. */
export const styleExtension = {
    interface: [CONSTANTS_FILE],
    transform: ({ directory, runtime, dependencies, resolver, environment, cache }) => [
        stylePlugin(directory, runtime, dependencies, resolver, environment, cache),
    ],
} satisfies BuildExtension;

/** Compile each module's styles into the package's stylesheet. */
function stylePlugin(
    directory: string,
    runtime: Runtime,
    dependencies: Readonly<Record<string, string>>,
    resolver: Resolver,
    environment: Environment<"files">,
    cache: TransformCache | undefined,
): Plugin {
    // compile as a production build resolves, each module's rules by its identifier
    const options: stylex.StyleXOptions = {
        importSources: IMPORT_SOURCES,
        treeshakeCompensation: true,
        runtimeInjection: false,
        dev: false,
        unstable_moduleResolution: { type: "commonJS", rootDir: directory },
    };

    // keep each module's own rules, compiled here
    const own = new Map<string, Rule[]>();
    let added: string | undefined;

    // keep each module's own sheet on a development server, which writes no bundle
    const sheets = new Map<string, string>();
    let isServed = false;

    // compile a module's styles, resolving each style import as the module imports it
    const compile = async (code: string, path: string) => {
        // refuse an import nothing provides
        const aliases: Record<string, string[]> = {};
        for (const [, specifier = ""] of code.matchAll(THEME_IMPORT)) {
            const resolved = await styleSource(specifier, dirname(path), resolver, environment);
            if (resolved === undefined) {
                throw new TypeError(
                    `style import '${specifier}' of '${path}' is invalid: no package exports it`,
                );
            }
            aliases[specifier] = [resolved];
        }

        // compile the styles and read their rules
        const compiled = stylex.transform(path, code, { ...options, aliases });
        const rules = schema.array(Rule).parse(compiled.metadata.stylex);

        return { compiled, rules, aliases };
    };

    return {
        name: "destack:style",
        enforce: "pre",
        configureServer() {
            isServed = runtime === "browser";
        },
        resolveId: (id) => (withoutQuery(id) === SHEET_ID ? `\0${id}` : undefined),
        // load a module's sheet, and the document's empty, whose rules the bundle appends
        load: (id) =>
            withoutQuery(id) === RESOLVED_SHEET_ID ? (sheets.get(id.slice(1)) ?? "") : undefined,
        transform: {
            filter: { id: MODULE_PATTERN, code: IMPORT_SOURCE_PATTERN },
            async handler(code, id) {
                // compile the module's styles, keeping its rules
                const path = withoutQuery(id);
                const { compiled, rules, aliases } = await compile(code, path);
                if (rules.length > 0) {
                    own.set(id, rules);
                } else {
                    own.delete(id);
                }

                // import the module's sheet on a development server
                const map = compiled.map ?? null;
                if (isServed && rules.length > 0) {
                    const packages = [
                        ...Object.values(dependencies),
                        ...resolver.packages.values(),
                    ];
                    const constants = await builtConstants(packages, environment);

                    // add the constants of the source files it imports, watching each
                    for (const [, specifier = ""] of code.matchAll(STYLE_IMPORT)) {
                        const source =
                            aliases[specifier]?.[0] ?? (await this.resolve(specifier, id))?.id;
                        if (source !== undefined && !constants.has(source)) {
                            this.addWatchFile(source);
                            const text = await environment.files.readTextFile(source);
                            const imported = await compile(text, source);
                            constants.set(source, imported.rules.filter(isConstant));
                        }
                    }

                    // name the sheet by its digest
                    const css = await cachedSheet([...constants, [id, rules]], cache, environment);
                    const digest = await Digest.of(css, environment.crypto);
                    const sheet = `${SHEET_ID}?rules=${digest}`;
                    sheets.set(sheet, css);

                    return { code: `${compiled.code}\nimport ${JSON.stringify(sheet)};\n`, map };
                }

                return { code: compiled.code, map };
            },
        },
        // compile a changed style file first, then its importers
        hotUpdate: ({ file, modules }) =>
            isServed && STYLE_FILE.test(file)
                ? [...new Set(modules.flatMap((module) => [module, ...module.importers]))]
                : undefined,
        async generateBundle(_options, bundle) {
            // forget the rules of modules that left the graph, as a rebuild transforms only the changed ones
            const graph = new Set(this.getModuleIds());
            for (const module of own.keys()) {
                if (!graph.has(module)) {
                    own.delete(module);
                }
            }

            // collect the package's constants
            const kept = [...own]
                .map(([module, rules]) => {
                    const constants = rules.filter(isConstant);

                    return [relative(directory, module), constants] as const;
                })
                .filter(([module, constants]) => !module.startsWith("..") && constants.length > 0)
                .toSorted(([left], [right]) => (left < right ? -1 : Number(left > right)));
            if (kept.length > 0) {
                this.emitFile({
                    type: "asset",
                    fileName: CONSTANTS_FILE,
                    source: JSON.stringify(kept),
                });
            }

            // write a stylesheet for browsers only
            if (runtime !== "browser") {
                return;
            }

            // find the chunks with styles
            const chunks = Object.values(bundle).filter((output) => output.type === "chunk");
            const styled = chunks.filter((chunk) =>
                chunk.moduleIds.some((id) => id === RESOLVED_SHEET_ID || own.has(id)),
            );

            // remove the sheet of the last build
            for (const chunk of chunks) {
                if (added !== undefined) {
                    chunk.viteMetadata?.importedCss.delete(added);
                }
            }
            added = undefined;
            if (own.size === 0) {
                return;
            }

            // read the constants of the dependencies
            const packages = [...Object.values(dependencies), ...resolver.packages.values()];
            const constants = await builtConstants(packages, environment);
            const css = await cachedSheet([...constants, ...own], cache, environment);
            added = this.getFileName(
                this.emitFile({ type: "asset", name: SHEET_FILE, source: css }),
            );
            for (const chunk of styled) {
                if (chunk.viteMetadata === undefined) {
                    throw new TypeError(
                        `chunk '${chunk.fileName}' is invalid: has styles without the stylesheets it imports`,
                    );
                }
                chunk.viteMetadata.importedCss.add(added);
            }
        },
    };
}

/** Report whether a rule defines a constant. */
function isConstant([, rule]: Rule): boolean {
    return rule.constKey !== undefined;
}

/** Read the constants of some built packages, by module. */
async function builtConstants(
    directories: readonly string[],
    environment: Pick<Environment<"files">, "files" | "crypto">,
): Promise<Map<string, Rule[]>> {
    // take the directories that are builds, as their manifest marks them
    const builds = new Set<string>();
    for (const directory of directories) {
        if (await environment.files.exists(join(directory, MANIFEST_PATH))) {
            builds.add(directory);
        }
    }

    // read each build once
    const constants = new Map<string, Rule[]>();
    for (const build of builds) {
        let read = CONSTANTS.get(build);
        if (read === undefined) {
            read = readConstants(build, environment);
            CONSTANTS.set(build, read);
        }
        for (const [module, own] of await read) {
            constants.set(join(build, module), own);
        }
    }

    return constants;
}

/** Find the source file of a style import, which StyleX hashes its variables by. */
async function styleSource(
    specifier: string,
    from: string,
    resolver: Resolver,
    environment: Pick<Environment<"files">, "files">,
): Promise<string | undefined> {
    // find the package as the importer resolves it, the engine's first
    const name = DependencyName.of(specifier);
    const directory = await resolver.directory(name, from);
    if (directory === undefined) {
        return undefined;
    }

    // take the export's source: its only target, else its types, the source a build keeps
    const text = await environment.files.readTextFile(join(directory, "package.json"));
    const { exports = {} } = PackageExports.parse(JSON.parse(text));
    const target = exports[`.${specifier.slice(name.length)}`];
    const source = typeof target === "string" ? target : target?.types;

    return source === undefined ? undefined : join(directory, source);
}

/** Read the constants of one build. */
async function readConstants(
    directory: string,
    environment: Pick<Environment<"files">, "files" | "crypto">,
): Promise<schema.Infer<typeof ConstantFile>> {
    // read the constants of each output
    const build = await BuildReader.openDirectory(
        directory,
        environment.files,
        environment.crypto,
        new BuildListCache(),
    );
    const listed = (await build.files()).filter((file) => basename(file.path) === CONSTANTS_FILE);
    const decoder = new TextDecoder();
    const constants = await Promise.all(
        listed.map(async (file) =>
            ConstantFile.parse(JSON.parse(decoder.decode(await build.load(file.path)))),
        ),
    );

    return constants.flat();
}

/** Read the sheet a build's rules make from the cache by their digest, else make and keep it. */
async function cachedSheet(
    modules: readonly (readonly [string, readonly Rule[]])[],
    cache: TransformCache | undefined,
    environment: Pick<Environment<"files">, "files" | "crypto">,
): Promise<string> {
    // key the sheet by the code that writes it and the rules, in module order
    SHEET_IDENTITY ??= Promise.all(
        [
            import.meta.url,
            import.meta.resolve("@stylexswc/rs-compiler"),
            import.meta.resolve("lightningcss"),
        ].map((url) => environment.files.readTextFile(new URL(url).pathname)),
    );
    const ordered = modules
        .map(([id, rules]) => [packagePath(id), rules] as const)
        .toSorted(([left], [right]) => (left < right ? -1 : Number(left > right)));
    const key = await Digest.of(
        [...(await SHEET_IDENTITY), JSON.stringify(ordered)].join("\0"),
        environment.crypto,
    );

    // take the kept sheet, else make it and keep it for later builds
    const kept = await cache?.read(key);
    if (kept !== undefined) {
        return new TextDecoder().decode(kept);
    }
    const css = sheetOf(ordered.flatMap(([, rules]) => rules));
    await cache?.write(key, new TextEncoder().encode(css));

    return css;
}

/** Write rules as one stylesheet with numbered layers. */
function sheetOf(rules: readonly Rule[]): string {
    // leave a sheet without rules empty
    if (rules.length === 0) {
        return "";
    }

    // refuse priorities above the last layer
    const highest = Math.max(...rules.map(([, , priority]) => priority));
    if (highest >= PRIORITY_LAYERS * 1000) {
        throw new TypeError(
            `style priority '${String(highest)}' is invalid: must be below '${String(PRIORITY_LAYERS * 1000)}'`,
        );
    }

    // number the layers alike in every sheet
    const levels = Array.from({ length: PRIORITY_LAYERS }, (_, index): Rule => [
        `layer${String(index)}`,
        { ltr: ".layer{}" },
        index * 1000 + LAYER_PRIORITY,
    ]);

    // write the types of variables into the first layer, as StyleX leaves their level out of the layers
    const layered = rules.map(([key, rule, priority]): Rule => [
        key,
        rule,
        Math.max(priority, LAYER_PRIORITY),
    ]);
    const collected = stylex.processStylexRules([...levels, ...layered], { useLayers: LAYERS });
    const { lightningcss } = runtimeCss("browser");
    try {
        const { code } = transform({
            ...lightningcss,
            filename: "stylex.css",
            code: new TextEncoder().encode(collected),
            visitor: { Selector: withSubject },
        });

        return new TextDecoder().decode(code);
    } catch (cause) {
        // report the lines around the one the sheet fails at, which the parser's error gives
        const location: unknown =
            typeof cause === "object" && cause !== null ? Reflect.get(cause, "loc") : undefined;
        const line: unknown =
            typeof location === "object" && location !== null
                ? Reflect.get(location, "line")
                : undefined;
        const lines = collected.split("\n");
        const text =
            typeof line === "number"
                ? lines.slice(line - 3, line + 1).join("\n")
                : "an unknown line";
        throw new TypeError(`stylesheet is invalid at '${text}'`, { cause });
    }
}

/**
 * Write a rule's own class where its `:is` or `:where` ends in any element.
 *
 * It matches the same elements at the same specificity.
 * Browsers restyle everything below a changed element for a rule ending in any element.
 */
function withSubject(selector: Selector): Selector {
    // leave selectors of several elements, and those without a class
    const own = selector.find((component) => component.type === "class");
    if (own === undefined || selector.some((component) => component.type === "combinator")) {
        return selector;
    }

    return selector.map((component) =>
        component.type === "pseudo-class" && (component.kind === "is" || component.kind === "where")
            ? {
                  ...component,
                  selectors: component.selectors.map((each) => endingIn([own], each)),
              }
            : component,
    );
}

/** Write a selector's last element as another where only pseudo-classes describe it. */
function endingIn(subject: Selector, selector: Selector): Selector {
    // leave a single element, and one with a class, a tag or an attribute
    const start = selector.findLastIndex((component) => component.type === "combinator") + 1;
    const last = selector.slice(start).filter((component) => component.type !== "universal");
    if (start === 0 || last.some((component) => component.type !== "pseudo-class")) {
        return selector;
    }

    return [
        ...selector.slice(0, start),
        { type: "pseudo-class", kind: "where", selectors: [subject] },
        ...last,
    ];
}

/** Read a module's path within its package, a dependency's below its build's digest-named tree. */
function packagePath(id: string): string {
    const below = id.lastIndexOf(NODE_MODULES);

    return below === -1 ? id : id.slice(below + NODE_MODULES.length);
}

/** Remove a module identifier's query, such as the `?direct` of a stylesheet's text. */
function withoutQuery(id: string): string {
    return id.replace(/\?.*$/su, "");
}
