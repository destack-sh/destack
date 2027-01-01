# @destack/build

Compile Destack packages into one module output per runtime, and store the builds by content.

## Overview

`@destack/build` is Destack's build system, like Vite on Rolldown with a sandboxed build per package.
You build each package of a checkout, store the builds by digest, and make images of the builds a package runs with.

1. **Workspaces**: open a checkout as a `Workspace` over a `CompilerPool`, and build its packages.
2. **Extensions**: add Vite plugins to the packages that use a dependency with a `BuildExtension`.
3. **Stores**: store builds and images by digest in a `BuildStore`.
4. **Remotes**: push and pull builds and images to and from a forge with a `RemoteBuildStore`.
5. **Templates**: write a template package out as a new package with `Template`.

For example, this is how you build a package, store it, and make an image of it with what it runs with.

```ts
import { CompilerPool, outputsOf, Workspace } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import { Toolchain } from "@destack/check/toolchain";

/** Build a checkout's package, and make an image of it with its dependencies. */
export async function buildAndLock(store: LocalBuildStore, directory: string) {
    // build the root on its dependencies' builds
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspace = await Workspace.open(directory, compilers);
    const opened = await workspace.package(directory, "release");
    const outputs = outputsOf(opened.root.packageJson);
    const build = await opened.build({ outputs });

    // store it, and make an image of it with every build it runs with
    const root = await store.put(build);

    return await opened.image(root, {}, "root");
}
```

## Reference

### Workspaces

`Workspace.open` reads a checkout once, and `Workspace.package(directory)` takes a package with the units it requires.
Each output is a module for one runtime, and a browser output bundles its dependencies.

```ts
import type { WorkspacePackage } from "@destack/build";

/** Build a library for Bun and a bundle for browsers, in the package's mode. */
export async function buildBoth(opened: WorkspacePackage) {
    return await opened.build({
        outputs: {
            library: { kind: "module", runtime: "bun" },
            browser: { kind: "module", runtime: "browser" },
        },
    });
}
```

Each unit compiles only on a key miss, in the mode its package opens in.
A `development` build has scenario pages and warm bundles and stamps the root at the toolchain's version; a `release` build ships.

```ts excerpt src/dependency/workspace.ts
export class WorkspacePackage {
    /** Build the root with the given outputs. */
    async build(request: Omit<WorkspaceBuildOptions, "versions">): Promise<BuildReader>;
    /** Make an image of the root's build with every build it runs with. */
    async image(
        root: Digest,
        shared: WorkspaceMemberOptions,
        graph: WorkspaceGraphMode,
    ): Promise<Digest>;
    /** Build an image of every member by name. */
    async images(
        shared: WorkspaceMemberOptions,
        graph: WorkspaceGraphMode,
    ): Promise<ReadonlyMap<string, { readonly build: DependencyBuild; readonly image: Digest }>>;
    /** Evaluate the root's declarations from source. */
    async declarations(
        request: Omit<SourceOptions, "directory">,
    ): Promise<readonly DeclarationDescription[]>;
    /** Index the root's modules and tests from source. */
    async index(
        request: Omit<SourceOptions, "directory">,
        declared: IndexedDeclarations,
    ): Promise<graph.Module[]>;
}
```

A checkout's `bunfig.toml` routes each Destack scope to `$DESTACK_REGISTRY`, which every Bun run sets to the universe's npm address.
Every other scope resolves from npm, and an install refuses a package the universe serves under a scope the bunfig leaves to npm.

```toml
[install.scopes]
"@ada" = { url = "$DESTACK_REGISTRY" }
```

`Workspace` installs and changes a checkout's dependencies, and opens its packages.

```ts excerpt src/dependency/workspace.ts
export class Workspace {
    /** Open a checkout's workspace. */
    static open(
        directory: string,
        compilers: WorkspaceCompilers,
        options: WorkspaceOptions = {},
    ): Promise<Workspace>;
    /** Install a directory's dependencies, returning the lockfile. */
    static async install(
        directory: string,
        environment: Environment<"files" | "process">,
        options: {
            /** Whether to install a release: by its lock, without devDependencies. */
            readonly isFrozen: boolean;
            readonly signal: AbortSignal;
            /** The universe's registry, which only a bunfig routing Destack scopes asks. */
            readonly registry: WorkspaceRegistry;
        },
    ): Promise<string | undefined>;
    /** Add dependencies to a package, routing each scope the universe serves to its registry. */
    static async add(
        directory: string,
        specifiers: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            /** The names of the packages the engine provides, which no package depends on. */
            readonly engine: ReadonlySet<string>;
            readonly signal: AbortSignal;
        },
    ): Promise<void>;
    /** Remove dependencies from a package, dropping the routes no dependency takes any more. */
    static async remove(
        directory: string,
        names: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            readonly signal: AbortSignal;
        },
    ): Promise<void>;
    /** Update a package's dependencies within their ranges, all of them without names. */
    static async update(
        directory: string,
        names: readonly string[],
        environment: Environment<"files" | "process">,
        options: {
            readonly registry: WorkspaceRegistry;
            readonly signal: AbortSignal;
        },
    ): Promise<void>;
    /** Read a package with the members it requires, built in a mode. */
    async package(directory: string, mode: BundleMode): Promise<WorkspacePackage>;
}
```

### Extensions

A `BuildExtension` adds Vite plugins to the build of every package that depends on its package, which lists it in `destack.json` under `build`.

```ts
import type { BuildExtension } from "@destack/package/build";

// add no plugins yet, to every dependent package's build
export const markdownExtension: BuildExtension = {
    transform: () => [],
};
```

### Stores

A `BuildStore` stores builds and images by digest, and a `BuildImage` is a root build with the build of each package it runs with.

```ts
import type { BuildStore } from "@destack/build/store";
import type { Digest } from "@destack/schema";

/** List the package names an image runs with. */
export async function packagesOf(store: BuildStore, digest: Digest) {
    const image = await store.image(digest);

    return Object.keys(await store.entriesOf(image));
}
```

`BuildStore.pull` reads an image in one closure read, and a `LocalBuildStore` also lays out run trees and distribution layers.

```ts excerpt src/store/store.ts
export class BuildStore {
    /** Store each missing file of a build, then its manifest, returning the manifest's digest. */
    put(source: BuildReader, signal?: AbortSignal): Promise<Digest>;
    /** Store an image once every build it lists is recorded, returning its digest. */
    putImage(image: BuildImage): Promise<Digest>;
    /** Read a stored image's blob once, since an image is immutable, recorded or not. */
    image(digest: Digest): Promise<BuildImage>;
    /** Report which of some blobs the store has, one flag per digest, its layer's among them. */
    async has(digests: readonly Digest[]): Promise<boolean[]>;
    /** Write the objects of an origin, recording the manifests and images once all have arrived. */
    write(entries: AsyncIterable<TarballEntry>, origin: BuildOrigin): Promise<void>;
    /** Pull a root's objects and attachments from another store in one closure read. */
    pull(
        source: Pick<BuildStore, "closure">,
        root: BuildPull["has"][number],
        runtimes: readonly Runtime[] | "all",
        origin: BuildOrigin,
        has: BuildPull["has"] = [],
    ): Promise<void>;
    /** Record an image whose blobs the store has, such as a moved space's, its builds first. */
    async record(digest: Digest): Promise<void>;
    /** Read an image's builds by package name, its root's among them, each with its package. */
    async entriesOf(image: BuildImage): Promise<Record<string, DependencyRelease>>;
    /** List the manifests and images referencing a blob or build, in the layer and sources too. */
    async referrers(digest: Digest): Promise<Digest[]>;
}
```

#### Formats

A store writes each bundle's manifest in the [format](../schema#format) of bundles, and reads the manifests the release before wrote.

| Format                 | Declared as     | What it covers      | What another number does               |
| ---------------------- | --------------- | ------------------- | -------------------------------------- |
| `destack.build.bundle` | `BUNDLE_FORMAT` | a bundle's manifest | upgrades in the range, else is refused |

A cache key marks each kind of work a store derives, and raising it makes that work stale.

| Cache key of       | What a raise does                                          |
| ------------------ | ---------------------------------------------------------- |
| the compiler       | builds every package again, in a new local store directory |
| the npm conversion | converts every npm release again                           |
| the realized trees | realizes every tree on disk again                          |
| the layers         | writes every layer again                                   |
| the links          | links every bundle again, in a directory named after it    |

### Remotes

A `RemoteBuildStore` is a build store another host serves over HTTP, and `RemoteBuildStore.push` writes only the objects it lacks.

```ts
import { BuildOrigin, RemoteBuildStore } from "@destack/build/store";
import type { LocalBuildStore } from "@destack/build/store";
import type { PackageId } from "@destack/package";
import type { Digest } from "@destack/schema";

/** Push a stored image to a forge's build mount, then pull it into another store for Bun. */
export async function pushThenPull(
    store: LocalBuildStore,
    other: LocalBuildStore,
    digest: Digest,
    packageId: PackageId,
    url: string,
) {
    // push the image's objects the forge lacks
    await new RemoteBuildStore(url, fetch).push(store, [digest]);

    // pull what Bun runs of it into the other store
    const source = new RemoteBuildStore(`${url}image/${digest}/`, fetch);
    const root = { kind: "image", digest } as const;
    await other.pull(source, root, ["bun"], BuildOrigin.package(packageId));
}
```

A pull or a write takes a `BuildOrigin`, and only the builds of that origin may bring attached files.
`RemoteBuildStore.open` refuses an image whose bytes do not match its digest.

```ts excerpt src/store/remote.ts
export class RemoteBuildStore {
    /** Call a build store at a URL through a fetch. */
    constructor(url: string, fetch: (request: Request) => Promise<Response>);
    /** Open the root build of an image a registry's builds serve below a URL, file by file. */
    static async open(
        builds: string,
        fetch: (request: Request) => Promise<Response>,
        image: Digest,
        crypto: Environment["crypto"],
    ): Promise<BuildReader>;
    /** Push images, with the attachments of the builds of their own accounts. */
    async push(
        store: Pick<
            BuildStore,
            "heads" | "image" | "get" | "references" | "read" | "attachments" | "environment"
        >,
        images: readonly Digest[],
        signal?: AbortSignal,
    ): Promise<void>;
    /** List the files attached to the build below the URL, through OCI's referrers API. */
    async attachments(): Promise<PackageFile[]>;
}
```

### Templates

`Template.read` reads a template package, and `Template.write` writes it out with a fresh identity.

```ts
import { Template } from "@destack/build/template";
import { Toolchain } from "@destack/check/toolchain";
import { BunEnvironment } from "@destack/environment/bun";
import type { TemplateInput } from "@destack/package/template";

/** Create a site package from the template. */
export async function createSite(parameters: TemplateInput) {
    // read the template, and write a package with a fresh identity
    const { files } = BunEnvironment.system;
    const template = await Template.read("/templates/template", files);
    await template.write("/work/site", parameters, Toolchain.workspace(), files);
}
```

## Comparison

### Vite

Outputs, plugins and the module graph follow Vite on Rolldown.
Each package builds on its own, keyed by its inputs, and only a browser output bundles its dependencies.

| Vite                 | `@destack/build`         | Difference                                |
| -------------------- | ------------------------ | ----------------------------------------- |
| one bundle of an app | a build per package      | a browser output bundles dependencies     |
| a cache of a project | builds keyed by inputs   | a unit compiles on a key miss             |
| `dist/`              | builds by digest, images | served like the images of an OCI registry |
| plugins in a config  | `BuildExtension`         | a dependency adds plugins to its users    |
