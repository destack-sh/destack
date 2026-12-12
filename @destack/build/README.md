# @destack/build

Compile Destack packages into one module output per runtime, and keep the builds by content.

## Overview

`@destack/build` is Vite on Rolldown per package: sandboxed compilers, builds stored by digest, and images of the builds a package runs with.

1. **Workspaces**: open a checkout as a `Workspace` over a `CompilerPool`, and build its packages.
2. **Extensions**: add Vite plugins to the packages that use a dependency with a `BuildExtension`.
3. **Stores**: keep builds and images by digest in a `BuildStore`.
4. **Remotes**: push and pull builds and images to and from a forge with a `RemoteBuildStore`.
5. **Templates**: write a template package out as a new package with `Template`.

For example, this is how you build a package, store it, and make an image of it with what it runs with.

```ts
import { CompilerPool, outputsOf, Workspace } from "@destack/build";
import type { LocalBuildStore } from "@destack/build";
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

| Verb                                           | What it does                                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| `WorkspacePackage.build(request)`              | builds the root with given outputs                                                     |
| `WorkspacePackage.imageUnits(options)`         | builds and makes an image of every unit, by name                                       |
| `WorkspacePackage.image(root, options, graph)` | makes an image of a root build with every build it requires, with the graphs asked for |
| `WorkspacePackage.declarations`, `.index`      | evaluates the root's declarations or indexes its code                                  |

A checkout's `bunfig.toml` routes each Destack scope to `$DESTACK_REGISTRY`, which every Bun run sets to the universe's npm address.
Every other scope resolves from npm, and an install refuses a package the universe serves under a scope the bunfig leaves to npm.

```toml
[install.scopes]
"@ada" = { url = "$DESTACK_REGISTRY" }
```

`Workspace` installs and changes a checkout's dependencies.

| Verb                                  | What it does                                              |
| ------------------------------------- | --------------------------------------------------------- |
| `Workspace.install(directory, …)`     | installs a checkout by its lock, its Destack scopes anew  |
| `Workspace.add(directory, names, …)`  | adds packages, routing the scopes the universe serves     |
| `Workspace.remove(directory, names…)` | removes packages, dropping the routes no dependency takes |
| `Workspace.update(directory, names…)` | updates packages within their ranges                      |
| `Bunfig.with(scopes)`                 | routes exactly these scopes, keeping every other setting  |
| `WorkspaceRegistry.serves(name)`      | reports whether the universe serves a package             |

### Extensions

A `BuildExtension` adds Vite plugins to the build of every package that depends on its package, which names it in `destack.json` under `build`.

```ts
import type { BuildExtension } from "@destack/package/build";

// add no plugins yet, to every dependent package's build
export const markdownExtension: BuildExtension = {
    transform: () => [],
};
```

### Stores

A `BuildStore` keeps builds and images by digest, and a `BuildImage` is a root build with the build of each package it runs with.

```ts
import type { BuildStore } from "@destack/build/store";
import type { Digest } from "@destack/schema";

/** List the package names an image runs with. */
export async function packagesOf(store: BuildStore, digest: Digest) {
    const image = await store.image(digest);

    return Object.keys(await store.entriesOf(image));
}
```

`BuildStore.pull` reads an image in one read per round, and a `LocalBuildStore` also lays out run trees and distribution layers.

| Verb                                           | What it does                                                   |
| ---------------------------------------------- | -------------------------------------------------------------- |
| `BuildStore.put(build)`                        | stores a build's missing files, then its manifest              |
| `BuildStore.putImage(image)`, `.image(digest)` | stores or reads an image                                       |
| `BuildStore.has(digests)`                      | tells which blobs the store has, one flag per digest           |
| `BuildStore.read(objects)`, `.write(entries)`  | reads or writes files, manifests and images as tarball entries |
| `BuildStore.pull(source, root, runtimes)`      | pulls an image's or build's objects from another store         |
| `BuildStore.record(digest)`                    | records an image whose blobs arrived, such as a moved space's  |
| `BuildStore.entriesOf(image)`                  | reads an image's builds by package name                        |
| `BuildStore.referencing(digest)`               | lists the manifests and images referencing a blob or build     |
| `BuildStore.fetch(request, mount)`             | serves manifests, files and the store's verbs below a mount    |

#### Formats

A store keeps each bundle's manifest in the [format](../schema#format) of bundles, and reads the manifests the release before wrote.

| Format                 | Declared as     | What it covers      | What another number does               |
| ---------------------- | --------------- | ------------------- | -------------------------------------- |
| `destack.build.bundle` | `BUNDLE_FORMAT` | a bundle's manifest | upgrades in the range, else is refused |

Five cache keys mark the work a store derives, so raising one makes that work stale.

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
import { RemoteBuildStore } from "@destack/build/store";
import type { LocalBuildStore } from "@destack/build";
import type { Digest } from "@destack/schema";

/** Push a stored image to a forge's build mount, then pull it into another store for Bun. */
export async function pushThenPull(
    store: LocalBuildStore,
    other: LocalBuildStore,
    digest: Digest,
    url: string,
) {
    // push the image's objects the forge lacks
    await new RemoteBuildStore(url, fetch).push(store, [digest]);

    // pull what Bun runs of it into the other store
    const source = new RemoteBuildStore(`${url}image/${digest}/`, fetch);
    await other.pull(source, { kind: "image", digest }, ["bun"]);
}
```

`RemoteBuildStore.open` refuses an image whose bytes do not match its digest.

| Verb                                                  | What it does                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------ |
| `RemoteBuildStore.push(store, images)`                | writes the objects of images the server lacks, in bounded uploads  |
| `RemoteBuildStore.open(builds, fetch, image, crypto)` | opens the root build of an image another host serves               |
| `RemoteBuildStore.attachments()`                      | lists the files a build's server attached with OCI's referrers API |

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

| Vite                 | `@destack/build`         | Difference                                           |
| -------------------- | ------------------------ | ---------------------------------------------------- |
| one bundle of an app | a build per package      | Only a browser output bundles its dependencies.      |
| a cache of a project | builds keyed by inputs   | A unit compiles only when its key misses.            |
| `dist/`              | builds by digest, images | Stored and fetched as an OCI registry serves images. |
| plugins in a config  | `BuildExtension`         | A dependency adds plugins to the packages using it.  |
