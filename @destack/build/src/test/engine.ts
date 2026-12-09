import { Resolver } from "@destack/package/resolver";
import { testHost } from "@destack/test/host";

/** Read the host's engine: the directories of its packages by name, which test builds run on. */
export async function testEngine(): Promise<Readonly<Record<string, string>>> {
    const resolver = await Resolver.host(testHost().files, import.meta.destack.package.version);

    return Object.fromEntries(resolver.packages);
}
