import type { FileSystem } from "@destack/environment";
import { Resolver } from "@destack/package/resolver";
import { testHost } from "@destack/test/host";
import { BuildEngine } from "../build/engine.ts";

/** Read the host's engine at its own version, which test builds run on. */
export async function testEngine(): Promise<BuildEngine> {
    const resolver = await Resolver.host(testHost().files, import.meta.destack.package.version);

    return BuildEngine.of(resolver);
}

/** Open a resolver at the host's own version, on the given engine packages, none by default. */
export function testResolver(
    files: FileSystem,
    packages: ReadonlyMap<string, string> = new Map(),
): Resolver {
    return new Resolver(files, { packages, source: import.meta.destack.package.version });
}
