import type { Catalog } from "@destack/locale";
import type { Environment } from "@destack/environment";
import type { Plugin, PluginOption } from "vite";
import type { Digest } from "@destack/schema";
import type { Sandbox } from "../definition/sandbox.ts";
import type { PackageId, PackageVersion } from "../definition/package.ts";
import type { DeclarationDescription } from "../definition/declaration.ts";
import type * as graph from "../graph/index.ts";
import type { BuildContent, PackageOutput } from "../manifest/index.ts";
import type { Runtime } from "../runtime/index.ts";
import type { Resolver } from "../resolver/index.ts";

export type { Plugin, PluginOption };

/** A dependency's role in building the packages using it, set in its destack.json build field. */
export interface BuildExtension {
    /** Return the plugins transforming a dependent package's modules, wherever they compile. */
    readonly transform?: (context: TransformContext) => readonly PluginOption[];
    /** Return the plugins compiling one module output of a package that uses the dependency. */
    readonly compile?: (compilation: Compilation) => readonly PluginOption[];
    /** Describe the workloads and views of one compiled module output. */
    readonly describeOutput?: (compilation: Compilation, bundle: Bundle) => OutputDescription;
    /** Describe a compiled build's manifest fields, such as space role, protocols and states. */
    readonly describeBuild?: (
        context: BuildContext,
    ) => Promise<BuildDescription> | BuildDescription;
    /** Render a package's pages at build, whatever runtimes it ships. */
    readonly prerender?: Prerender;
    /** The names of the files a build keeps for its dependents' compilations to read. */
    readonly interface?: readonly string[];
    /** The runtimes of each entrypoint the extension adds to the packages using the extension. */
    readonly entrypoints?: Readonly<Record<string, readonly Runtime[]>>;
}

/** How an extension renders a package's pages at build, as Astro prerenders on its server build. */
export interface Prerender {
    /** Report whether a package's own declarations have pages to render. */
    readonly isRendering: (declarations: readonly DeclarationDescription[]) => boolean;
    /** Render the pages once the module outputs compiled, returning their files by path. */
    readonly render: (
        context: PrerenderContext,
    ) => Promise<ReadonlyMap<string, Uint8Array<ArrayBuffer>>>;
}

/** A package build once its module outputs compiled, as extensions render pages from it. */
export interface PrerenderContext {
    /** The package the build compiles. */
    readonly package: PackageVersion;
    /** The package's source directory. */
    readonly directory: string;
    /** The build directory, its module outputs written and its dependency builds linked. */
    readonly build: string;
    /** The catalogs of the package and of each Destack build in its tree. */
    readonly catalogs: readonly Catalog[];
    /** The package's own declarations. */
    readonly declarations: readonly DeclarationDescription[];
    /** The compiled module outputs, by name. */
    readonly outputs: Readonly<Record<string, PackageOutput>>;
    /** The clock, files and processes the pages render with. */
    readonly environment: Environment<"files" | "process">;
}

/** What modules compile for: package, runtime and server rendering. */
export interface TransformContext {
    /** The package directory. */
    readonly directory: string;
    /** The runtime the modules run on. */
    readonly runtime: Runtime;
    /** Whether a server renders the modules' pages before the browser hydrates them. */
    readonly server: boolean;
    /** How the build bundles: a release, or a development build without release-only work. */
    readonly mode: "release" | "development";
    /** The build's content-addressed cache of derived files, absent where builds keep none. */
    readonly cache?: TransformCache;
    /** The directory of each Destack dependency's build, by package name. */
    readonly dependencies: Readonly<Record<string, string>>;
    /** The resolver finding the modules' imports: the engine's, else the dependencies'. */
    readonly resolver: Resolver;
    /** The clock and files the transforms run on. */
    readonly environment: Environment<"files">;
}

/** The build's content-addressed cache, keeping the files transforms derive under their keys. */
export interface TransformCache {
    /** Read the bytes kept under a key, a SHA-256 digest of what derived them, absent on a miss. */
    readonly read: (key: Digest) => Promise<Uint8Array<ArrayBuffer> | undefined>;
    /** Keep bytes under a key for later builds. */
    readonly write: (key: Digest, bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
}

/** How an output bundles: once per build, or warm across the builds of a package in development. */
export type BundleMode = "release" | "development";

/** One output a package build compiles, as extensions compile and describe it. */
export interface Compilation {
    /** The package the build compiles. */
    readonly package: PackageVersion;
    /** The package's source directory. */
    readonly directory: string;
    /** The absolute source modules the output compiles, by export path, such as `./server`. */
    readonly exports: Readonly<Record<string, string>>;
    /** The names of the packages the package requires at run time. */
    readonly requires: ReadonlySet<string>;
    /** The names of the Destack packages the package's modules resolve, by id. */
    readonly packages: ReadonlyMap<PackageId, string>;
    /** The names of the package's fixture apps: its devDependencies that are apps. */
    readonly fixtures: ReadonlySet<string>;
    /** The runtime the output runs on. */
    readonly runtime: Runtime;
    /** How the output bundles: a release, or a development build. */
    readonly mode: BundleMode;
    /** What the package's workloads and views always use beyond the bare sandbox. */
    readonly sandbox: Sandbox;
    /** The declarations of the package and of the dependencies its modules import. */
    readonly declarations: readonly DeclarationDescription[];
    /** Locate the module and export with one of the package's own declarations. */
    readonly locate: (declaration: DeclarationDescription) => DeclarationModule;
    /** Read the package's scenarios, each by its name with the module exporting it. */
    readonly definitions: () => Promise<readonly DefinitionModule[]>;
    /** Emit a module as a chunk the package exports under an entrypoint, such as `./view/notes`. */
    readonly entry: (entrypoint: string, module: string) => void;
}

/** An output's bundle: the module each entrypoint emits, with its declarations and stylesheets. */
export interface Bundle {
    /** The emitted chunk of each package entrypoint. */
    readonly exports: Readonly<Record<string, string>>;
    /** Select the declarations in an entrypoint's modules, refusing imports its runtime lacks. */
    readonly declarations: (entrypoint: string) => DeclarationDescription[];
    /** List the stylesheets an entrypoint's chunks import, statically or on demand. */
    readonly stylesheets: (entrypoint: string) => string[];
}

/** The workloads, views and scenario page an extension describes in one output. */
export type OutputDescription = Partial<Pick<PackageOutput, "workloads" | "views" | "scenario">>;

/** A compiled package build, as extensions describe its manifest fields. */
export interface BuildContext {
    /** The package being built. */
    readonly package: PackageVersion;
    /** The package's evaluated declarations. */
    readonly declarations: readonly graph.Declaration[];
    /** The compiled module outputs, by name. */
    readonly outputs: Readonly<Record<string, PackageOutput>>;
    /** The directory of each placed dependency build, by package name. */
    readonly tree: Readonly<Record<string, string>>;
    /** The files and crypto reading dependency builds. */
    readonly environment: Environment<"files">;
}

/** The build-level manifest fields an extension derives from declarations and outputs. */
export type BuildDescription = Partial<Pick<BuildContent, "space" | "protocols" | "states">>;

/** A package's own declaration, located by the module exporting it. */
export interface DeclarationModule {
    /** The absolute path of the module exporting the declaration. */
    readonly file: string;
    /** The module's export with the declaration. */
    readonly export: string;
}

/** A scenario of the package, by its name with the module exporting it. */
export interface DefinitionModule extends DeclarationModule {
    /** The name, as `<shown>.<member>`. */
    readonly name: string;
}
