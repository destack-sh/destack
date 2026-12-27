import { createRequire } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Environment, FileSystem } from "@destack/environment";
import { Install, Manifest, TOOLCHAIN_MANIFEST } from "@destack/update";
import { Release } from "@destack/update/release";
import type { Target } from "@destack/update/release";
import { schema } from "@destack/schema";
import { TOOLCHAIN_PACKAGES } from "@destack/package/build";
import { parseSync, Visitor } from "rolldown/utils";
import MagicString from "magic-string";
import { Platform } from "./platform.ts";
import { run } from "./command.ts";

/** The packages reading their own files at run time, from their copies in the toolchain. */
const RUNTIME_FILES: ReadonlySet<string> = new Set([
    "vite",
    "lightningcss",
    "@stylexswc/rs-compiler",
]);

/** The directories a package has in a checkout alone: its dependencies and its tests' output. */
const CHECKOUT_DIRECTORIES: ReadonlySet<string> = new Set(["node_modules", ".destack"]);

/** The variable that names the native library rolldown loads. */
const ROLLDOWN_VARIABLE = "process.env.NAPI_RS_NATIVE_LIBRARY_PATH";

/** The expression reading the toolchain directory, refusing a missing one. */
const TOOLCHAIN_EXPRESSION = `(process.env.DESTACK_TOOLCHAIN ?? (() => { throw new Error("DESTACK_TOOLCHAIN is not set"); })())`;

/** The fields of a package.json the toolchain reads. */
const BuildManifest = schema
    .object({
        type: schema.string().exactOptional(),
        dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    })
    .strip();

/** Find rolldown's native library for a platform where a checkout installs it. */
export async function locateRolldown(
    root: string,
    platform: Platform,
    files: FileSystem,
): Promise<string> {
    const rolldown = await locate("rolldown", join(root, "@destack/build"), files);
    const binding = await locate(`@rolldown/binding-${nativeSuffix(platform)}`, rolldown, files);

    return join(binding, rolldownLibrary(platform));
}

/** Lay out the compiler's packages, the engine's and the lint rules in a toolchain. */
export async function buildToolchain(
    root: string,
    target: Target,
    toolchain: string,
    engine: ReadonlyMap<string, string>,
    version: string,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // lay out the toolchain's node_modules
    const { files } = environment;
    const installed = new NodeModules(files, version);
    const modules = join(toolchain, "node_modules");

    // refuse a toolchain missing a package the builds need
    const listed = toolchainPackages(target);
    const shipped = new Set([...listed.flat(), ...engine.keys()]);
    const missing = [...TOOLCHAIN_PACKAGES].filter((name) => !shipped.has(name));
    if (missing.length > 0) {
        throw new Error(
            `the toolchain leaves out '${missing.join(", ")}', which builds take from it`,
        );
    }

    // copy each package into its place
    for (const chain of listed) {
        // locate the package through its chain of dependents
        const [workspace, ...names] = chain;
        let directory = join(root, workspace ?? "");
        for (const name of names) {
            directory = await locate(name, directory, files);
        }
        const name = names.at(-1) ?? "";

        // copy the package with its dependencies
        await installed.copy(name, directory, modules);
    }

    // copy the engine's packages with their dependencies, which apps on the engine import
    for (const [name, directory] of engine) {
        await installed.copy(name, directory, modules);
    }

    // bundle the lint rules into one module
    await run(
        environment.process.executable,
        [
            "build",
            join(root, "@destack/check/src/lint/index.ts"),
            "--target=bun",
            `--outfile=${join(toolchain, "lint.js")}`,
        ],
        environment,
    );
}

/** Write a toolchain's manifest into a release's resources. */
export async function writeToolchainManifest(
    toolchain: string,
    resources: string,
    environment: Environment<"files">,
): Promise<void> {
    // read the toolchain's files and the earlier manifest
    const { files } = environment;
    const read = await Manifest.read(toolchain, environment);
    const path = join(resources, TOOLCHAIN_MANIFEST);
    const written = (await files.exists(path))
        ? Manifest.parse(await files.readTextFile(path))
        : read;

    // keep each file's recorded mode
    await files.writeTextFile(path, read.withModesOf(written).encode());
}

/** Point modules reading their own files at run time to their copies or libraries. */
export function toolchainPlugin(target: Target, files: FileSystem): Bun.BunPlugin {
    // locate rolldown's library from the target's installed executable
    const platform = Platform.of(target);
    const { bundle } = platform;
    const executable = join(
        "/",
        bundle.application,
        bundle.helpers,
        Release.executable(Release.system(target)),
    );
    const libraries = relative(dirname(executable), Install.libraries(executable));
    const library = JSON.stringify(join(libraries, rolldownLibrary(platform)));
    const located = `Bun.fileURLToPath(new URL(${library}, Bun.pathToFileURL(process.execPath)))`;

    return {
        name: "destack-executable-toolchain",
        setup(build) {
            build.onLoad({ filter: /[\\/]node_modules[\\/].+\.[cm]?js$/u }, async ({ path }) => {
                // load rolldown's native library from beside the executable
                const installed = installation(path);
                if (installed?.name === "rolldown") {
                    const source = await files.readTextFile(path);

                    return {
                        contents: source.replaceAll(ROLLDOWN_VARIABLE, located),
                        loader: "js",
                    };
                }

                // skip packages that read no files of their own
                if (installed === undefined || !RUNTIME_FILES.has(installed.name)) {
                    return;
                }

                // locate the module's copy
                const copy = `node_modules/${installed.name}/${installed.path}`;
                const url = `Bun.pathToFileURL(${TOOLCHAIN_EXPRESSION} + ${JSON.stringify(`/${copy}`)}).href`;
                const source = await files.readTextFile(path);

                // require from the copy in a CommonJS module
                const isCommonJs =
                    path.endsWith(".cjs") ||
                    (path.endsWith(".js") && !(await isModulePackage(installed.directory, files)));
                if (isCommonJs) {
                    const copied = `process.getBuiltinModule("node:module").createRequire(${url})`;

                    return {
                        contents: `(function (require) {\n${source}\n})(${copied});`,
                        loader: "js",
                    };
                }

                // use the copy's URL as the module's own, and its functions as written
                return {
                    contents: rewriteModule(path, source, url),
                    loader: "js",
                };
            });
        },
    };
}

/** Name the file of rolldown's native library for a platform. */
function rolldownLibrary(platform: Platform): string {
    return `rolldown-binding.${nativeSuffix(platform)}.node`;
}

/** Read the suffix of a platform's native npm packages, such as `linux-x64-gnu`. */
function nativeSuffix({ target, system, architecture }: Platform): string {
    const abi = /-(gnu|msvc)$/u.exec(target)?.[1];

    return `${system}-${architecture}${abi === undefined ? "" : `-${abi}`}`;
}

/** List the packages the compiler reads at run time for a target, each by its dependents. */
function toolchainPackages(target: Target): readonly (readonly string[])[] {
    // name the target's platform
    const platform = Platform.of(target);
    const { system: os, architecture: cpu } = platform;
    const native = nativeSuffix(platform);
    const build = "@destack/build";
    const check = "@destack/check";
    const view = "@destack/view";
    const style = "@destack/style";

    return [
        // the TypeScript compiler
        [build, "typescript", `@typescript/typescript-${os}-${cpu}`],
        // the bundler and its binding, which the toolchain's packages load
        [build, "rolldown"],
        [build, "rolldown", `@rolldown/binding-${native}`],
        // the vite client files
        [build, "vite"],
        // the CSS transformer
        [build, "vite", "lightningcss", `lightningcss-${native}`],

        // the style compiler
        [style, "@stylexswc/rs-compiler"],
        [style, "@stylexswc/rs-compiler", `@stylexswc/rs-compiler-${native}`],

        // the view compiler and the image renderer
        [view, "@solidjs/vite-plugin"],
        [view, "@solidjs/vite-plugin", "@solidjs/compiler", `@solidjs/compiler-${native}`],
        [view, "sharp"],
        [view, "sharp", `@img/sharp-${os}-${cpu}`],
        [view, "sharp", `@img/sharp-${os}-${cpu}`, `@img/sharp-libvips-${os}-${cpu}`],

        // the runtime declarations
        [build, "@types/bun"],
        [build, "@cloudflare/workers-types"],

        // the linter and the formatter
        [check, "oxlint"],
        [check, "oxlint", `@oxlint/binding-${native}`],
        [check, "oxfmt"],
        [check, "oxfmt", `@oxfmt/binding-${native}`],
    ];
}

/** The node_modules directories a distribution writes, laid out as npm does. */
class NodeModules {
    /** Each hoisted name's installation. */
    readonly #hoisted = new Map<string, string>();
    /** Each nested directory's installation. */
    readonly #nested = new Map<string, string>();
    /** The file system. */
    readonly #files: FileSystem;
    /** The release's version for copied source packages. */
    readonly #version: string;

    /** Lay out node_modules directories on a file system, at a release's version. */
    constructor(files: FileSystem, version: string) {
        this.#files = files;
        this.#version = version;
    }

    /** Copy a package and its dependencies, hoisted or nested. */
    async copy(
        name: string,
        directory: string,
        modules: string,
        ancestors: readonly string[] = [],
    ): Promise<void> {
        // find the installation Node resolves from the dependent
        const files = this.#files;
        const real = await files.realPath(directory);
        const nearest = ancestors
            .toReversed()
            .map((each) => this.#nested.get(join(each, name)))
            .find((each) => each !== undefined);
        const resolved = nearest ?? this.#hoisted.get(name);
        const parent = ancestors.at(-1);

        // keep an installation the dependent already resolves
        if (resolved === real) {
            return;
        }
        // hoist a package no place has yet
        else if (resolved === undefined) {
            this.#hoisted.set(name, real);
        }
        // nest another version under its dependent
        else if (parent !== undefined && !this.#nested.has(join(parent, name))) {
            this.#nested.set(join(parent, name), real);
        }
        // refuse a second version where nothing can nest it
        else {
            throw new Error(
                `the toolchain needs two installations of '${name}': '${resolved}' and '${real}'`,
            );
        }

        // copy the package's own files
        const destination =
            resolved === undefined ? join(modules, name) : join(parent ?? modules, name);
        await copyTree(real, destination, files);
        await releasePackage(destination, this.#version, files);

        // copy its dependencies
        const manifest = BuildManifest.parse(
            JSON.parse(await files.readTextFile(join(real, "package.json"))),
        );
        const below = [...ancestors, join(destination, "node_modules")];
        for (const dependency of Object.keys(manifest.dependencies ?? {})) {
            const located = await locate(dependency, real, files);
            await this.copy(dependency, located, modules, below);
        }
    }
}

/** Write the release's version into a copied package without one. */
async function releasePackage(
    directory: string,
    version: string,
    files: FileSystem,
): Promise<void> {
    // read the copy's package file
    const path = join(directory, "package.json");
    const manifest = schema.jsonObject().parse(JSON.parse(await files.readTextFile(path)));
    if (manifest["version"] !== undefined) {
        return;
    }

    // write the release's version into it
    await files.writeTextFile(path, JSON.stringify({ ...manifest, version }));
}

/** Copy a directory's files, following links, without what a checkout installs or writes. */
async function copyTree(source: string, destination: string, files: FileSystem): Promise<void> {
    // create the directory and list its entries
    await files.mkdir(destination, { recursive: true });
    const entries = await files.readDirectory(source);
    const copied = entries.filter((entry) => !CHECKOUT_DIRECTORIES.has(basename(entry.name)));

    // copy each entry
    for (const entry of copied) {
        const from = join(source, entry.name);
        const to = join(destination, entry.name);
        const kind = entry.kind === "symlink" ? (await files.stat(from)).kind : entry.kind;

        // copy a directory's entries
        if (kind === "directory") {
            await copyTree(from, to, files);
        }
        // copy a file's bytes
        else {
            await files.copyFile(from, to);
        }
    }
}

/** Find an installed package's directory from a package directory. */
async function locate(name: string, from: string, files: FileSystem): Promise<string> {
    return files.realPath(
        dirname(createRequire(join(from, "package.json")).resolve(`${name}/package.json`)),
    );
}

/** Read the installed package containing a module. */
function installation(
    path: string,
): { readonly name: string; readonly directory: string; readonly path: string } | undefined {
    // take the package after the last node_modules segment
    const marker = `${sep}node_modules${sep}`;
    const start = path.lastIndexOf(marker);
    if (start < 0) {
        return undefined;
    }
    const segments = path.slice(start + marker.length).split(sep);
    const length = segments[0]?.startsWith("@") === true ? 2 : 1;
    const name = segments.slice(0, length).join("/");

    return {
        name,
        directory: path.slice(0, start + marker.length) + segments.slice(0, length).join(sep),
        path: segments.slice(length).join("/"),
    };
}

/** Report whether a package's modules are ECMAScript modules. */
async function isModulePackage(directory: string, files: FileSystem): Promise<boolean> {
    const manifest = BuildManifest.parse(
        JSON.parse(await files.readTextFile(join(directory, "package.json"))),
    );

    return manifest.type === "module";
}

/** Replace each `import.meta.url`, and give each function read as text its source. */
function rewriteModule(path: string, source: string, url: string): string {
    // parse the module
    const parsed = parseSync(path, source);
    if (parsed.errors.length > 0) {
        throw new Error(`invalid toolchain module: '${path}'`);
    }

    // replace each URL, and find the names read as text
    const output = new MagicString(source);
    const read = new Set<string>();
    new Visitor({
        MemberExpression({ object, property, computed, start, end }) {
            if (computed || property.type !== "Identifier") {
                return;
            }
            const isModule =
                object.type === "MetaProperty" &&
                object.meta.name === "import" &&
                object.property.name === "meta";
            if (isModule && property.name === "url") {
                output.overwrite(start, end, `(${url})`);
            } else if (object.type === "Identifier" && property.name === "toString") {
                read.add(object.name);
            }
        },
    }).visit(parsed.program);

    // give each such function its source, as Vite writes it into pages and minification renames it
    for (const { name, start, end, after } of functionsOf(parsed.program.body)) {
        if (read.has(name)) {
            const text = JSON.stringify(source.slice(start, end));
            output.appendRight(after, `\n${name}.toString = () => ${text};\n`);
        }
    }

    return output.toString();
}

/** A function a module declares at its top. */
interface ModuleFunction {
    /** Its name. */
    readonly name: string;
    /** The start of its text. */
    readonly start: number;
    /** The end of its text. */
    readonly end: number;
    /** Where it is defined: the module's start for a hoisted one, else its statement's end. */
    readonly after: number;
}

/** List the functions a module declares at its top. */
function functionsOf(body: ReturnType<typeof parseSync>["program"]["body"]): ModuleFunction[] {
    return body.flatMap((node) => {
        // take a declared function
        if (node.type === "FunctionDeclaration" && node.id !== null) {
            return [{ name: node.id.name, start: node.start, end: node.end, after: 0 }];
        }
        // take arrow functions in constants
        else if (node.type === "VariableDeclaration") {
            return node.declarations.flatMap(({ id, init }) =>
                id.type === "Identifier" && init?.type === "ArrowFunctionExpression"
                    ? [{ name: id.name, start: init.start, end: init.end, after: node.end }]
                    : [],
            );
        }

        return [];
    });
}
