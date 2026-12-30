import type { Profile } from "@destack/update/release";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import type { Environment } from "@destack/environment";
import type { Target } from "@destack/update/release";
import { present, schema } from "@destack/schema";
import { DependencyName } from "@destack/package";
import { Resolver } from "@destack/package/resolver";
import { Program } from "@destack/package/bun";
import { modulePlugin } from "./module.ts";
import { toolchainPlugin } from "./toolchain.ts";
import { Platform } from "./platform.ts";

/** The shared modules table a compiled program's build generates. */
const SHARED_MODULE = /[\\/]@destack[\\/]package[\\/]src[\\/]bun[\\/]shared\.ts$/u;

/** A bundled graph's modules and imports, as Bun's metafile has them. */
const ModuleGraph = schema
    .object({
        inputs: schema.record(
            schema.string(),
            schema
                .object({
                    imports: schema.array(
                        schema
                            .object({
                                path: schema.string(),
                                original: schema.string().exactOptional(),
                                external: schema.boolean().exactOptional(),
                            })
                            .strip(),
                    ),
                })
                .strip(),
        ),
    })
    .strip();

/** The peer metadata a package manifest declares. */
const PeerManifest = schema
    .object({
        peerDependenciesMeta: schema.record(
            schema.string(),
            schema.object({ optional: schema.boolean().exactOptional() }).strip(),
        ),
    })
    .strip();

/** The commands of Bun that checkouts run: installs, checks, lints, tests and scripts. */
const BUN_COMMANDS = ["cli", "install", "lint", "check", "run", "test", "bundler"] as const;

/** The sources of an executable's program. */
type ProgramOptions = Pick<ExecutableOptions, "root" | "entrypoint" | "external" | "version">;

/** A distribution executable's sources and target. */
export interface ExecutableOptions {
    /** The checkout. */
    root: string;
    /** Absolute executable source entrypoint. */
    entrypoint: string;
    /** Absolute destination executable. */
    outfile: string;
    /** The directory for the chunks' source maps. */
    maps: string;
    /** Native distribution target. */
    target: Target;
    /** Corresponding Bun compilation target. */
    runtime: Bun.Build.CompileTarget;
    /** Packages left out of the bundle. */
    external?: string[];
    /** The distribution version stamped into package metadata. */
    version?: string;
    /** The executable's profile. */
    profile?: Profile;
}

/** Compile an entrypoint into one executable with bytecode chunks. */
export async function buildExecutable(
    options: ExecutableOptions,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // leave out the optional peers, and generate the shared modules table
    const external = await externalPackages(options, environment);
    const shared = await sharedPlugin(options, environment);

    // compile the graph for the target
    const { system } = Platform.of(options.target);
    const bundle = await Bun.build({
        entrypoints: [options.entrypoint],
        target: "bun",
        format: "esm",
        minify: true,
        splitting: true,
        bytecode: true,
        sourcemap: "external",
        external,
        // ignore a project's .env, bunfig and tsconfig
        compile: {
            target: options.runtime,
            outfile: options.outfile,
            autoloadDotenv: false,
            autoloadBunfig: false,
            autoloadTsconfig: false,
            autoloadPackageJson: true,
            trim: { allow: [...BUN_COMMANDS], remove: ["aot"] },
        },
        ...(options.profile !== undefined && { banner: profileBanner(options.profile) }),
        plugins: [
            ...(shared === undefined ? [] : [shared]),
            toolchainPlugin(options.target, environment.files),
            modulePlugin(environment.files, options.version),
        ],
        define: {
            "Bun.isStandaloneExecutable": "true",
            "process.platform": JSON.stringify(system),
        },
        throw: false,
    });
    if (!bundle.success) {
        throw new AggregateError(bundle.logs, "executable compilation failed");
    }

    // move the source maps out of bin
    const { files } = environment;
    await files.mkdir(options.maps, { recursive: true });
    for (const output of bundle.outputs.filter((each) => each.kind === "sourcemap")) {
        await files.rename(output.path, join(options.maps, basename(output.path)));
    }
}

/** Generate the table of the modules a program shares with the code it loads. */
async function sharedPlugin(
    options: ProgramOptions,
    environment: Environment<"files" | "process">,
): Promise<Bun.BunPlugin | undefined> {
    // skip a program without the table
    const shared = await sharedModules(options, environment);
    if (shared === undefined) {
        return undefined;
    }

    // load each on demand
    const entries = [...shared].toSorted(([left], [right]) => left.localeCompare(right));
    const lines = entries.map(
        ([specifier, file]) =>
            `    ${JSON.stringify(specifier)}: () => import(${JSON.stringify(file)}),`,
    );
    const contents = `export const PROGRAM_MODULES = {\n${lines.join("\n")}\n};\n`;

    return {
        name: "destack-executable-shared",
        setup(build) {
            build.onLoad({ filter: SHARED_MODULE }, () => ({ contents, loader: "js" }));
        },
    };
}

/** Resolve the modules a program shares by specifier, absent for one without the table. */
export async function sharedModules(
    options: ProgramOptions,
    environment: Environment<"files" | "process">,
): Promise<ReadonlyMap<string, string> | undefined> {
    // read the module graph
    const bundle = await Bun.build({
        entrypoints: [options.entrypoint],
        target: "bun",
        external: await externalPackages(options, environment),
        plugins: [modulePlugin(environment.files, options.version)],
        metafile: true,
        throw: false,
    });
    if (!bundle.success) {
        throw new AggregateError(bundle.logs, "executable graph failed");
    }
    const graph = ModuleGraph.parse(bundle.metafile);
    const { workingDirectory } = environment.process;
    const inputs = Object.keys(graph.inputs).map((input) => resolve(workingDirectory, input));
    if (!inputs.some((input) => SHARED_MODULE.test(input))) {
        return undefined;
    }

    // list every module of the program's builtins, and read the compiler's singletons
    const resolver = new Resolver(environment.files, {
        source: import.meta.destack.package.version,
    });
    const builtins = await Program.shared(dirname(options.entrypoint), resolver);
    const modules = await Program.modules(builtins, resolver);
    const compiler = await resolver.definition(join(options.root, "@destack/build"));
    const singletons = new Set(present(compiler, "the compiler's definition").singletons);

    // add the singletons' modules the graph imports, refusing two copies of one module
    for (const imported of Object.values(graph.inputs).flatMap((input) => input.imports)) {
        const specifier = imported.original;
        if (specifier === undefined || imported.external === true) {
            continue;
        }
        const file = resolve(workingDirectory, imported.path);
        const known = modules.get(specifier);
        if (known !== undefined && known !== file) {
            throw new Error(`the program bundles '${specifier}' from '${known}' and '${file}'`);
        } else if (singletons.has(DependencyName.of(specifier))) {
            modules.set(specifier, file);
        }
    }

    return modules;
}

/** List the packages left out of a bundle: its own and vite's optional peers. */
async function externalPackages(
    options: ProgramOptions,
    environment: Environment<"files">,
): Promise<string[]> {
    // read the peers of build's vite
    const require = createRequire(join(options.root, "@destack/build/package.json"));
    const text = await environment.files.readTextFile(require.resolve("vite/package.json"));
    const manifest = PeerManifest.parse(JSON.parse(text));
    const peers = Object.entries(manifest.peerDependenciesMeta)
        .filter(([, peer]) => peer.optional === true)
        .map(([name]) => name);

    return [...peers.flatMap((name) => [name, `${name}/*`]), ...(options.external ?? [])];
}

/** Write the banner setting the profile's variables. */
function profileBanner(profile: Profile): string {
    const directory = `process.getBuiltinModule("node:path").join(process.getBuiltinModule("node:os").homedir(), ${JSON.stringify(profile.directory)})`;

    return `process.env.DESTACK_PROFILE = ${JSON.stringify(profile.name)};
    process.env.DESTACK_UNIVERSE_ORIGIN ??= ${JSON.stringify(profile.universe)};
    process.env.DESTACK_DIRECTORY ??= ${directory};`;
}
