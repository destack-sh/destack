import { type FileSystem, FileSystemError } from "@destack/environment";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Definition, type PackageDefinition, type PackageRole } from "@destack/package";
import { TYPESCRIPT_CONFIGURATION, TYPESCRIPT_LIBRARIES } from "@destack/package/build";
import * as lint from "../lint/plugin.ts";
import type { Plugin } from "../lint/plugin.ts";
import type { LintSettings } from "../lint/package.ts";
import { CheckError } from "../error/index.ts";
import { expectationOverrides, readExpectations, workspaceMembers } from "./expectation.ts";
import { type Manifest, readManifest } from "./manifest.ts";
import { formatConfiguration, formatSource } from "@destack/package/toolchain";
import { OUTPUT_DIRECTORIES, readSourceLayout } from "./sources.ts";
import { checkPackageDirectory, Toolchain } from "../toolchain/index.ts";
import { present } from "@destack/schema";
import { Resolver } from "@destack/package/resolver";

/** Where the compiler keeps what it checked, so a later run re-checks only what changed since. */
export const BUILD_INFO = "node_modules/.cache/destack/tsc.tsbuildinfo";

/** The rules that read types, each costing the type program of the file's tsconfig. */
const TYPE_AWARE_RULES = [
    "typescript/no-unsafe-type-assertion",
    "typescript/no-unsafe-argument",
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-member-access",
    "typescript/no-unsafe-return",
    "typescript/no-floating-promises",
    "typescript/no-misused-promises",
    "typescript/strict-boolean-expressions",
    "typescript/switch-exhaustiveness-check",
    "typescript/unbound-method",
    "typescript/no-misused-spread",
    "typescript/only-throw-error",
    "typescript/no-deprecated",
    "typescript/no-unnecessary-type-assertion",
] as const;

/** The signals package, which code reads through solid-js, as solid-js picks its server build. */
const SIGNALS_IMPORT = {
    name: "@solidjs/signals",
    message: "import from solid-js, which resolves the build for the server and the browser",
};

/** The restricted import of Solid's effect, which logs a failing compute instead of throwing it. */
const EFFECT_IMPORT = {
    name: "solid-js",
    importNames: ["createEffect"],
    message: "import createEffect from @destack/view, which hands failures to the boundary",
};

/** The dependency specifier protocol linking a package from a path, as Bun and Yarn read it. */
const LINK_PROTOCOL = "link:";

/** A bunfig.toml preload list, its quoted modules captured. */
const PRELOAD = /^\s*preload\s*=\s*\[([^\]]*)\]/gmu;

/** A module a script runs directly, such as `scripts/refresh.ts`. */
const SCRIPT_MODULE = /^[\w./@-]+\.[cm]?[jt]sx?$/u;

/** The operators separating the commands of a package script. */
const SCRIPT_COMMANDS = /&&|\|\||;/u;

/** A variable assignment a shell command starts with, such as `NAME=value` (POSIX 2.9.1). */
const SCRIPT_ASSIGNMENT = /^[A-Za-z_]\w*=/u;

export { formatConfiguration };

/** Produce the fixed rules and explicitly selected trusted plugins. */
export function lintConfiguration(
    settings: LintSettings,
    options: {
        /** Whether a check or an editor lints, which sees one file alone. */
        readonly mode: "check" | "editor";
        /** The trusted plugins beside the built-in one. */
        readonly plugins?: readonly Plugin[];
        /** The module of the built-in rules, its export for editors by default. */
        readonly builtin?: string;
        /** The rules expectations turn off, by file. */
        readonly overrides?: readonly { files: string[]; rules: Record<string, "off"> }[];
    },
) {
    // load the built-in rules by export for editors, or the module a managed check names
    const { mode, plugins = [], builtin = "@destack/check/lint", overrides = [] } = options;

    // reserve each namespace before enabling the provider's complete rule set
    const names = new Set(["destack", "typescript", "oxc", "unicorn", "eslint"]);
    const rules: Record<string, "error"> = {};
    for (const plugin of plugins) {
        if (names.has(plugin.name)) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `lint plugin '${plugin.name}' is invalid: another plugin has its name`,
            );
        }
        names.add(plugin.name);
        for (const name of Object.keys(plugin.rules)) {
            rules[`${plugin.name}/${name}`] = "error";
        }
    }

    return {
        plugins: ["typescript", "oxc", "unicorn"],
        categories: { correctness: "error", suspicious: "error", perf: "error" },
        jsPlugins: [builtin, ...plugins.map(({ name, specifier }) => ({ name, specifier }))],
        rules: {
            "eslint/curly": ["error", "all"],
            "typescript/parameter-properties": ["error", { prefer: "class-property" }],
            "typescript/triple-slash-reference": [
                "error",
                { path: "always", types: "prefer-import", lib: "never" },
            ],
            "oxc/no-accumulating-spread": "error",
            "eslint/no-unused-vars": [
                "error",
                {
                    ignoreUsingDeclarations: true,
                    argsIgnorePattern: "^_",
                    ignoreRestSiblings: true,
                },
            ],

            // type every value precisely: no assertions, non-null claims, any or directives
            "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
            "typescript/no-non-null-assertion": "error",
            "typescript/no-explicit-any": "error",
            // allow Record<never, never> and type parameters named Object
            "typescript/no-generated-empty-object-type": "off",
            "typescript/no-wrapper-object-types": "off",
            "typescript/ban-ts-comment": [
                "error",
                { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
            ],
            ...Object.fromEntries(TYPE_AWARE_RULES.map((rule) => [rule, "error"])),
            "eslint/preserve-caught-error": "error",
            "eslint/no-shadow": "error",
            "eslint/no-loop-func": "error",
            "eslint/no-promise-executor-return": "error",
            "eslint/require-unicode-regexp": "error",
            "unicorn/no-array-sort": "error",

            // solid assigns JSX references during compilation
            "eslint/no-unassigned-vars": "off",

            // database queries implement PromiseLike and validators match control characters
            "unicorn/no-thenable": "off",
            "eslint/no-control-regex": "off",

            // single-letter names outside indices, vector components, SVG's radius and the message tag
            "eslint/id-length": [
                "error",
                { min: 2, exceptions: ["i", "j", "x", "y", "z", "r", "_", "t"] },
            ],

            // lowercase single-word or kebab-case file names
            "unicorn/filename-case": ["error", { case: "kebabCase" }],

            // log through telemetry and print through a program's output, never the console
            "eslint/no-console": "error",
            // settle every promise
            "typescript/no-floating-promises": ["error", { ignoreVoid: false }],

            // post to BroadcastChannel and workers without a target origin
            "unicorn/require-post-message-target-origin": "off",
            // type-only imports of ambient augmentations name nothing
            "unicorn/require-module-specifiers": "off",
            // build records as new values
            "oxc/no-map-spread": "off",
            // statements of one transaction run in order on one connection
            "eslint/no-await-in-loop": "off",
            // the compiler checks missing returns with types, through noImplicitReturns
            "typescript/consistent-return": "off",
            // a schema and its inferred type share one name
            "eslint/no-redeclare": "off",
            // validators read Zod's documented introspection API, `_zod`
            "eslint/no-underscore-dangle": "off",

            ...Object.fromEntries(
                Object.keys(lint.rules).map((name) => [
                    `destack/${name}`,
                    mode === "check" || !lint.COMPARED_RULES.has(name) ? "error" : "off",
                ]),
            ),
            ...rules,
        },
        overrides: [
            {
                // lint the fixtures tests compile and run without a type program each
                files: ["**/tests/fixture/**"],
                rules: Object.fromEntries(TYPE_AWARE_RULES.map((rule) => [rule, "off"])),
            },
            {
                // allow void promises in tests
                files: ["**/*.test.ts", "**/*.test.tsx"],
                rules: { "typescript/no-floating-promises": ["error", { ignoreVoid: true }] },
            },
            {
                // read signals through solid-js, and effects through @destack/view
                files: ["**/*.ts", "**/*.tsx"],
                rules: {
                    "eslint/no-restricted-imports": [
                        "error",
                        { paths: [SIGNALS_IMPORT, EFFECT_IMPORT] },
                    ],
                },
            },
            {
                // wrap Solid's own primitives in the view's solid module
                files: ["**/view/src/solid/*.ts"],
                rules: { "eslint/no-restricted-imports": ["error", { paths: [SIGNALS_IMPORT] }] },
            },
            {
                // stop server code from importing declarations and client-safe layers
                files: [
                    "**/src/service/**",
                    "**/src/connection/**",
                    "**/src/declare/**",
                    "**/src/stack/**",
                    "**/src/package.ts",
                ],
                rules: {
                    "eslint/no-restricted-imports": [
                        "error",
                        {
                            paths: [SIGNALS_IMPORT, EFFECT_IMPORT],
                            patterns: ["**/server", "**/server/**", "*/server"],
                        },
                    ],
                },
            },
            // accept the findings packages expect, so editors show what checking reports
            ...overrides,
        ],
        settings: {
            destack: {
                packages: [...settings.packages],
                entrypoints: [...settings.entrypoints],
                roles: { ...settings.roles },
            },
        },
        options: { denyWarnings: true, typeAware: true, respectEslintDisableDirectives: false },
    };
}

/** A workspace member defining a Destack package: its directory and package manifest. */
interface WorkspaceMember {
    /** The member's directory. */
    readonly directory: string;
    /** The member's package.json. */
    readonly manifest: Manifest;
}

/** Read the lint settings of a settings root: its own package, or its workspace's packages. */
export async function lintSettings(directory: string, engine: Resolver): Promise<LintSettings> {
    // read the root and every workspace member defining a Destack package
    const members: WorkspaceMember[] = [];
    const declared = new Map<string, readonly string[]>();
    const roles: Record<string, PackageRole> = {};
    const manifests: WorkspaceMember[] = [];
    const { files } = engine;
    for (const member of [directory, ...(await workspaceMembers(directory, files))]) {
        // read every member's manifest, as any package's scripts start programs
        const definition = await readDefinition(member, files);
        const manifest = (await readManifest(member, files)) ?? {};
        manifests.push({ directory: member, manifest });
        if (definition !== undefined) {
            members.push({ directory: member, manifest });
            declared.set(member, definition.entrypoints ?? []);
            roles[present(manifest.name, `the name of ${member}`)] = definition.role;
        }
    }

    // read the role of each Destack package the members depend on, the engine's for an app on it
    for (const member of members) {
        const { dependencies = {}, devDependencies = {}, engines = {} } = member.manifest;
        const engineNames = engines["destack"] === undefined ? [] : [...engine.packages.keys()];
        for (const name of new Set([
            ...Object.keys({ ...dependencies, ...devDependencies }),
            ...engineNames,
        ])) {
            const installed = await engine.directory(name, member.directory);
            const definition =
                installed === undefined ? undefined : await readDefinition(installed, files);
            if (definition !== undefined) {
                roles[name] = definition.role;
            }
        }
    }

    // take the modules each package's bin, declared entrypoints, Bun scripts and preloads run
    const entrypoints: string[] = [];
    for (const member of manifests) {
        const { bin = {}, scripts = {} } = member.manifest;
        const run = Object.values(scripts).flatMap((script) => scriptModules(script));
        const programs = typeof bin === "string" ? [bin] : Object.values(bin);
        const starts = declared.get(member.directory) ?? [];
        const preloads = await readPreloads(member.directory, members, files);
        for (const program of [...programs, ...starts, ...run]) {
            entrypoints.push(resolve(member.directory, program));
        }
        entrypoints.push(...preloads);
    }

    return {
        packages: members.map((member) => ({
            directory: relative(directory, member.directory).split(sep).join("/") || ".",
            name: present(member.manifest.name, `the name of ${member.directory}`),
            ...(member.manifest.description === undefined
                ? {}
                : { description: member.manifest.description }),
        })),
        roles,
        entrypoints: [
            ...new Set(entrypoints.map((path) => relative(directory, path).split(sep).join("/"))),
        ],
    };
}

/** Read the modules a package script runs with Bun: each command's module after `bun run`. */
function scriptModules(script: string): string[] {
    return script.split(SCRIPT_COMMANDS).flatMap((command) => {
        // skip variable assignments, Bun's flags and its run subcommand
        const words = command.trim().split(/\s+/u);
        const [program, ...rest] = words.slice(
            words.findIndex((word) => !SCRIPT_ASSIGNMENT.test(word)),
        );
        const module = rest.find((word) => !word.startsWith("-") && word !== "run");

        return program === "bun" && module !== undefined && SCRIPT_MODULE.test(module)
            ? [module]
            : [];
    });
}

/** Read the modules a package's bunfig.toml preloads, each package export from its member. */
async function readPreloads(
    directory: string,
    members: readonly WorkspaceMember[],
    files: FileSystem,
): Promise<string[]> {
    // read the preload lists, absent without a bunfig.toml
    const path = resolve(directory, "bunfig.toml");
    const text = (await files.exists(path)) ? await files.readTextFile(path) : "";
    const specifiers = [...text.matchAll(PRELOAD)].flatMap((match) =>
        [...present(match[1], "a preload list").matchAll(/"([^"]+)"/gu)].map((quoted) =>
            present(quoted[1], "a quoted preload"),
        ),
    );

    // resolve each specifier to the module it loads
    return specifiers.flatMap((specifier) => {
        const member = members.find(({ manifest: { name } }) =>
            name === undefined ? false : specifier === name || specifier.startsWith(`${name}/`),
        );

        // resolve a relative module against the package
        if (specifier.startsWith(".")) {
            return [resolve(directory, specifier)];
        }
        // leave a dependency's preload, whose module lies outside the workspace
        else if (member === undefined) {
            return [];
        }
        // resolve a member's export to its one module, refusing an export of conditions
        else {
            const name = present(member.manifest.name, "the member's name");
            const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;
            const target = member.manifest.exports?.[subpath];
            if (typeof target !== "string") {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `'${specifier}' is invalid: not a single module its package exports`,
                );
            }

            return [resolve(member.directory, target)];
        }
    });
}

/** Produce a package's compiler configuration from its manifests and sources. */
export async function typescriptConfiguration(directory: string, engine: Resolver) {
    // read the package's name and declared dependency names, with the engine's for an app on it
    const { files } = engine;
    const manifest = (await readManifest(directory, files)) ?? {};
    const isOnEngine = manifest.engines?.["destack"] !== undefined;
    const names = new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
        ...(isOnEngine ? engine.packages.keys() : []),
    ]);
    const uses = (name: string) => manifest.name === name || names.has(name);

    // read the runtimes of the package and of each export
    const definition = await readDefinition(directory, files);
    const runtimes = new Set([
        ...(definition?.runtimes ?? []),
        ...Object.values(definition?.exports ?? {}).flatMap((entry) => entry.runtimes),
    ]);

    // separate nested packages and find the views among the package's sources
    const sources = await readSources(directory, files);
    const hasViews = uses("@destack/view") && sources.hasViews;

    // select ambient types from the declared type packages, the view library and the build
    const isBun = names.has("@types/bun") || names.has("bun-types");
    const types = [
        ...runtimeTypes(names),
        ...(hasViews && names.has("@destack/view") ? ["@destack/view/client"] : []),
        ...(runtimes.has("browser") && names.has("@destack/build")
            ? ["@destack/build/browser"]
            : []),
        ...(names.has("vite") ? ["vite/client"] : []),
    ];

    // compile JSX for the terminal renderer in place of the view library
    const jsx = names.has("@opentui/solid")
        ? { jsx: "preserve", jsxImportSource: "@opentui/solid" }
        : {};

    // extend the shared configuration, which its own package reads beside itself
    const { file } = TYPESCRIPT_CONFIGURATION;
    const shared = `${TYPESCRIPT_CONFIGURATION.package}/${file}`;

    // declare web globals through DOM unless Bun's types declare them for server-only code
    const isDom = runtimes.has("browser") || hasViews || uses("@opentui/solid") || !isBun;

    // extend the shared configuration, from beside it in its own package
    const extended = manifest.name === TYPESCRIPT_CONFIGURATION.package ? `./${file}` : shared;

    return {
        extends: extended,
        compilerOptions: {
            incremental: true,
            tsBuildInfoFile: BUILD_INFO,
            ...(isDom ? {} : { lib: [...TYPESCRIPT_LIBRARIES] }),
            ...(types.length > 0 ? { types } : {}),
            ...jsx,
        },
        include: ["**/*"],
        exclude: [...OUTPUT_DIRECTORIES, ...sources.packages],
    };
}

/** Select the runtime's ambient types: Bun's, else Node's, else none. */
function runtimeTypes(names: ReadonlySet<string>): string[] {
    // declare Bun's types
    if (names.has("@types/bun") || names.has("bun-types")) {
        return ["bun"];
    }
    // declare Node's types
    else if (names.has("@types/node")) {
        return ["node"];
    }
    // declare no runtime types
    else {
        return [];
    }
}

/** Find the nested packages and TSX modules among a package's sources. */
async function readSources(directory: string, files: FileSystem) {
    // walk the source folders, stopping at each directory with a manifest
    const roots = await readSourceLayout(directory, files);
    const packages = [...roots.packages];
    let hasViews = roots.modules.some((module) => module.endsWith(".tsx"));
    const pending = [...roots.folders];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
        for (const entry of await files.readDirectory(resolve(directory, path))) {
            const child = `${path}/${entry.name}`;
            const isOutput = entry.name.startsWith(".") || OUTPUT_DIRECTORIES.includes(entry.name);
            if (entry.kind === "directory" && !isOutput) {
                if (await files.exists(resolve(directory, child, "package.json"))) {
                    packages.push(child);
                } else {
                    pending.push(child);
                }
            } else if (entry.kind === "file" && entry.name.endsWith(".tsx")) {
                hasViews = true;
            }
        }
    }

    return { hasViews, packages: packages.toSorted() };
}

/** Read the standard's AGENTS.md, which this package ships beside its tools. */
function readStandard(files: FileSystem): Promise<string> {
    return files.readTextFile(join(checkPackageDirectory(), "AGENTS.md"));
}

/** Write editor and direct-tool configuration from the canonical settings with a toolchain. */
export async function configurePackage(
    directory: string,
    toolchain: Toolchain,
    files: FileSystem,
    plugins: readonly Plugin[] = [],
): Promise<void> {
    // write the compiler settings of a Destack package or workspace root, with the engine
    const engine = await toolchain.engine(files);
    if (await files.exists(resolve(directory, "destack.json"))) {
        await linkPackages(directory, engine);
        await writeJson(
            resolve(directory, "tsconfig.json"),
            await typescriptConfiguration(directory, engine),
            toolchain,
            files,
        );
    }

    // write the lint and format settings once per workspace, which Oxc finds above each file
    if (await hasToolSettings(directory, files)) {
        await Promise.all([
            writeJson(
                resolve(directory, ".oxlintrc.json"),
                await editorLintConfiguration(directory, engine, plugins),
                toolchain,
                files,
            ),
            writeJson(resolve(directory, ".oxfmtrc.json"), formatConfiguration, toolchain, files),
        ]);
    }

    // write a workspace's AGENTS.md as the standard
    if ((await readManifest(directory, files))?.workspaces !== undefined) {
        await files.writeTextFile(resolve(directory, "AGENTS.md"), await readStandard(files));
    }
}

/** Produce the lint configuration editors read at a settings root. */
async function editorLintConfiguration(
    directory: string,
    engine: Resolver,
    plugins: readonly Plugin[],
) {
    // read the expectations and the settings, with the engine's packages
    const expectations = await readExpectations(directory, engine.files);
    const overrides = expectationOverrides(expectations, directory);
    const settings = await lintSettings(directory, engine);

    return lintConfiguration(settings, { mode: "editor", plugins, overrides });
}

/** Write a configuration as formatted JSON, as the formatter writes package files. */
async function writeJson(
    path: string,
    value: unknown,
    toolchain: Toolchain,
    files: FileSystem,
): Promise<void> {
    const formatted = await formatSource(path, `${JSON.stringify(value)}\n`, toolchain);
    await files.writeTextFile(path, formatted);
}

/** Link the engine's packages and the `link:` devDependencies into an app on the engine. */
export async function linkPackages(directory: string, engine: Resolver): Promise<void> {
    // skip a package off the engine
    const { files } = engine;
    const manifest = await readManifest(directory, files);
    if (manifest?.engines?.["destack"] === undefined) {
        return;
    }

    // take the engine's packages and the devDependencies the app links from its own directory
    const linked = Object.entries(manifest.devDependencies ?? {})
        .filter(([, specifier]) => specifier.startsWith(LINK_PROTOCOL))
        .map(
            ([name, specifier]) =>
                [name, resolve(directory, specifier.slice(LINK_PROTOCOL.length))] as const,
        );
    const packages = [...engine.packages, ...linked];

    // link each package, replacing a link to anything else
    for (const [name, target] of packages) {
        const path = resolve(directory, "node_modules", name);
        const link = relative(dirname(path), target);
        const status = await files.lstat(path).catch(FileSystemError.absent);
        // link an absent package
        if (status === undefined) {
            await files.mkdir(dirname(path), { recursive: true });
            await files.symlink(link, path);
        }
        // relink a link to another directory
        else if (status.kind === "symlink" && (await files.readLink(path)) !== link) {
            await files.remove(path);
            await files.symlink(link, path);
        }
        // refuse a package installed in its place
        else if (status.kind !== "symlink") {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `'${path}' is invalid: replaces linked package '${name}'`,
            );
        }
    }
}

/** Reject existing tool configuration that differs from the generated settings. */
export async function checkConfiguration(
    directory: string,
    engine: Resolver,
    plugins: readonly Plugin[] = [],
): Promise<void> {
    // build each configuration a file exists for, with compiler settings for Destack packages alone
    const { files } = engine;
    const configurations = [
        [".oxlintrc.json", () => editorLintConfiguration(directory, engine, plugins)],
        [".oxfmtrc.json", () => formatConfiguration],
        [
            "tsconfig.json",
            async () => {
                // configure a Destack package alone, writing its engine configuration first
                if (!(await files.exists(resolve(directory, "destack.json")))) {
                    return undefined;
                }
                await linkPackages(directory, engine);

                return await typescriptConfiguration(directory, engine);
            },
        ],
    ] as const;
    for (const [name, build] of configurations) {
        // refuse an existing file that differs from the generated configuration
        const path = resolve(directory, name);
        const configuration = (await files.exists(path)) ? await build() : undefined;
        if (configuration !== undefined) {
            const source = await files.readTextFile(path);
            if (!isDeepStrictEqual(JSON.parse(source), configuration)) {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `'${path}' is invalid: differs from the shared configuration; run fix`,
                );
            }
        }
    }

    // refuse a workspace's AGENTS.md that differs from the toolchain's standard
    const agents = resolve(directory, "AGENTS.md");
    const isWorkspace = (await readManifest(directory, files))?.workspaces !== undefined;
    if (isWorkspace && (await files.exists(agents))) {
        const existing = await files.readTextFile(agents);
        if (existing !== (await readStandard(files))) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                "'AGENTS.md' is invalid: differs from the toolchain's standard; run fix",
            );
        }
    }
}

/** Decide whether a directory has the lint and format settings. */
async function hasToolSettings(directory: string, files: FileSystem): Promise<boolean> {
    // put them at a workspace root and in a template
    if ((await readManifest(directory, files))?.workspaces !== undefined) {
        return true;
    }
    const definition = await readDefinition(directory, files);
    if (definition?.template !== undefined) {
        return true;
    }

    // put them in a package that no enclosing workspace covers
    for (
        let parent = dirname(resolve(directory));
        parent !== dirname(parent);
        parent = dirname(parent)
    ) {
        if ((await readManifest(parent, files))?.workspaces !== undefined) {
            return false;
        }
    }

    return true;
}

/** Find the directory whose tool settings cover a directory: itself or the nearest one above. */
export async function settingsRoot(directory: string, files: FileSystem): Promise<string> {
    let current = resolve(directory);
    while (!(await hasToolSettings(current, files)) && current !== dirname(current)) {
        current = dirname(current);
    }

    return current;
}

/** Read the package a directory's destack.json defines. */
export async function readDefinition(
    directory: string,
    files: FileSystem,
): Promise<PackageDefinition | undefined> {
    const path = resolve(directory, "destack.json");

    return (await files.exists(path))
        ? Definition.package(Definition.read(await files.readTextFile(path), path))
        : undefined;
}
