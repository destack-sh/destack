import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BunEnvironment, BunProcess } from "@destack/environment/bun";
import { DirectoryTransformCache } from "./cache.ts";
import { ModuleTransformer } from "../transform/transform.ts";
import { Resolver } from "../resolver/index.ts";
import { modulePlugin } from "./plugin.ts";
import { SourceVersion } from "./source.ts";

// stop with the parent
BunProcess.follow();

/** The process's environment, whose files the stamps read and the cache stores. */
const environment = BunEnvironment.system;

/** The directory in the person's cache that stores stamped modules across processes. */
const cache = join(await environment.files.cacheDirectory(), "destack", "modules");

/** The version this process runs its source at: a parent's, a release's, or its repository's. */
const source = await SourceVersion.of(
    environment.process.variables["DESTACK_VERSION"],
    fileURLToPath(new URL("../..", import.meta.url)),
    environment,
);

/** The transformer stamping every package source this process loads, at its source version. */
const transformer = new ModuleTransformer({
    cache: new DirectoryTransformCache(cache, environment),
    resolver: new Resolver(environment.files, { source }),
    isMemoized: false,
});

// inject module metadata into every package source loaded by this process
await environment.process.runtime.plugin(modulePlugin(transformer));
