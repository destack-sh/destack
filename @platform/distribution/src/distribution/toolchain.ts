import { createRequire } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Architecture, Environment, FileSystem } from "@destack/environment";
import { Install, Manifest } from "@destack/update";
import { Release } from "@destack/update/release";
import type { Target } from "@destack/update/release";
import { schema } from "@destack/schema";
import { TOOLCHAIN_PACKAGES } from "@destack/package/build";
import { parseSync, Visitor } from "rolldown/utils";
import MagicString from "magic-string";
import { Platform } from "./platform.ts";
import { run } from "./command.ts";

/** The packages reading their own files at run time, by their copies' place. */
const RUNTIME_FILES: ReadonlyMap<string, PackagePlace> = new Map([
    ["rolldown", "resources"],
    ["vite", "toolchain"],
    ["lightningcss", "toolchain"],
    ["@stylexswc/rs-compiler", "toolchain"],
]);

/** The expression reading the toolchain directory, refusing a missing one. */
const TOOLCHAIN_EXPRESSION = `(process.env.DESTACK_TOOLCHAIN ?? (() => { throw new Error("DESTACK_TOOLCHAIN is not set"); })())`;

/** The fields of a package.json the toolchain reads. */
const BuildManifest = schema
    .object({
        type: schema.string().exactOptional(),
        dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    })
    .strip();

/** Where a package goes: the resources or the toolchain. */
type PackagePlace = "resources" | "toolchain";

/** A package the compiler reads at run time. */
interface ToolchainPackage {
    /** The chain of packages from the workspace package to this one. */
    readonly chain: readonly string[];
    /** Where the package goes. */
    readonly place: PackagePlace;
}

/** Lay out the resources' packages, the compiler's packages and the lint rules. */
export async function buildToolchain(
    root: string,
    target: Target,
    directories: Readonly<Record<PackagePlace, string>>,
    engine: ReadonlyMap<string, string>,
    version: string,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // lay out each place's node_modules on its own, as neither resolves from the other
    const { files } = environment;
    const places: Readonly<Record<PackagePlace, NodeModules>> = {
        resources: new NodeModules(files, version),
        toolchain: new NodeModules(files, version),
    };

    // refuse a toolchain missing a package the builds need
    const listed = toolchainPackages(target);
    const shipped = new Set([...listed.flatMap((entry) => entry.chain), ...engine.keys()]);
    const missing = [...TOOLCHAIN_PACKAGES].filter((name) => !shipped.has(name));
    if (missing.length > 0) {
        throw new Error(
            `the toolchain leaves out '${missing.join(", ")}', which builds take from it`,
        );
    }

    // copy each package into its place
    for (const entry of listed) {
        // locate the package through its chain of dependents
        const [workspace, ...names] = entry.chain;
        let directory = join(root, workspace ?? "");
        for (const name of names) {
            directory = await locate(name, directory, files);
        }
        const name = names.at(-1) ?? "";
        const modules = join(directories[entry.place], "node_modules");

        // copy the package with its dependencies
        await places[entry.place].copy(name, directory, modules);
    }

    // copy the engine's packages with their dependencies, which apps on the engine import
    const toolchainModules = join(directories.toolchain, "node_modules");
    for (const [name, directory] of engine) {
        await places.toolchain.copy(name, directory, toolchainModules);
    }

    // bundle the lint rules into one module
    await run(
        environment.process.executable,
        [
            "build",
            join(root, "@destack/check/src/lint/index.ts"),
            "--target=bun",
            `--outfile=${join(directories.toolchain, "lint.js")}`,
        ],
        environment,
    );
}

/** Write a toolchain's manifest into a release's resources. */
export async function writeToolchainManifest(
    toolchain: string,
    resources: string,
    architecture: Architecture,
    environment: Environment<"files">,
): Promise<void> {
    // read the toolchain's files and the earlier manifest
    const { files } = environment;
    const read = await Manifest.read(toolchain, environment);
    const path = join(resources, Install.toolchainManifest(architecture));
    const written = (await files.exists(path))
        ? Manifest.parse(await files.readTextFile(path))
        : read;

    // keep each file's recorded mode
    await files.writeTextFile(path, read.withModesOf(written).encode());
}

/** Point modules reading their own files at run time to their copies. */
export function toolchainPlugin(target: Target, files: FileSystem): Bun.BunPlugin {
    // locate the resources from the target's installed executable
    const { bundle } = Platform.of(target);
    const executable = join(
        "/",
        bundle.application,
        bundle.helpers,
        Release.executable(Release.system(target)),
    );
    const resources = relative(dirname(executable), Install.resources(executable));

    return {
        name: "destack-executable-toolchain",
        setup(build) {
            build.onLoad({ filter: /[\\/]node_modules[\\/].+\.[cm]?js$/u }, async ({ path }) => {
                // skip packages that read no files of their own
                const installed = installation(path);
                const place =
                    installed === undefined ? undefined : RUNTIME_FILES.get(installed.name);
                if (installed === undefined || place === undefined) {
                    return;
                }

                // locate the module's copy
                const copy = `node_modules/${installed.name}/${installed.path}`;
                const url =
                    place === "resources"
                        ? `new URL(${JSON.stringify(join(resources, copy))}, Bun.pathToFileURL(process.execPath)).href`
                        : `Bun.pathToFileURL(${TOOLCHAIN_EXPRESSION} + ${JSON.stringify(`/${copy}`)}).href`;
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

/** List the packages the compiler reads at run time for a target. */
function toolchainPackages(target: Target): readonly ToolchainPackage[] {
    // name the target's platform
    const { system: os, architecture: cpu } = Platform.of(target);
    const abi = /-(gnu|msvc)$/u.exec(target)?.[1];
    const native = `${os}-${cpu}${abi === undefined ? "" : `-${abi}`}`;
    const build = "@destack/build";
    const check = "@destack/check";
    const view = "@destack/view";
    const style = "@destack/style";

    return [
        // the TypeScript compiler
        {
            chain: [build, "typescript", `@typescript/typescript-${os}-${cpu}`],
            place: "toolchain",
        },
        // the bundler and its binding, which the executable and the toolchain's packages both load
        ...(["resources", "toolchain"] as const).flatMap((place) => [
            { chain: [build, "rolldown"], place },
            { chain: [build, "rolldown", `@rolldown/binding-${native}`], place },
        ]),
        // the vite client files
        { chain: [build, "vite"], place: "toolchain" },
        // the CSS transformer
        {
            chain: [build, "vite", "lightningcss", `lightningcss-${native}`],
            place: "toolchain",
        },

        // the style compiler
        { chain: [style, "@stylexswc/rs-compiler"], place: "toolchain" },
        {
            chain: [style, "@stylexswc/rs-compiler", `@stylexswc/rs-compiler-${native}`],
            place: "toolchain",
        },

        // the view compiler and the image renderer
        { chain: [view, "@solidjs/vite-plugin"], place: "toolchain" },
        {
            chain: [
                view,
                "@solidjs/vite-plugin",
                "@solidjs/compiler",
                `@solidjs/compiler-${native}`,
            ],
            place: "toolchain",
        },
        { chain: [view, "sharp"], place: "toolchain" },
        {
            chain: [view, "sharp", `@img/sharp-${os}-${cpu}`],
            place: "toolchain",
        },
        {
            chain: [view, "sharp", `@img/sharp-${os}-${cpu}`, `@img/sharp-libvips-${os}-${cpu}`],
            place: "toolchain",
        },

        // the runtime declarations
        { chain: [build, "@types/bun"], place: "toolchain" },
        {
            chain: [build, "@cloudflare/workers-types"],
            place: "toolchain",
        },

        // the linter and the formatter
        { chain: [check, "oxlint"], place: "toolchain" },
        {
            chain: [check, "oxlint", `@oxlint/binding-${native}`],
            place: "toolchain",
        },
        { chain: [check, "oxfmt"], place: "toolchain" },
        {
            chain: [check, "oxfmt", `@oxfmt/binding-${native}`],
            place: "toolchain",
        },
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

/** Copy a directory's files, following links, without node_modules. */
async function copyTree(source: string, destination: string, files: FileSystem): Promise<void> {
    // create the directory and list its entries
    await files.mkdir(destination, { recursive: true });
    const entries = await files.readDirectory(source);
    const copied = entries.filter((entry) => basename(entry.name) !== "node_modules");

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
