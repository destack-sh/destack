import { join } from "node:path";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Resolver } from "@destack/package/resolver";
import { ConstructorCatalog, PackageCache } from "./catalog.ts";

/** The version the platform sources run at. */
const SOURCE = import.meta.destack.package.version;

/** Write a package's manifest in a directory. */
async function write(directory: string, manifest: Record<string, string>): Promise<void> {
    const { files } = testHost();
    await files.mkdir(directory, { recursive: true });
    await files.writeTextFile(join(directory, "package.json"), JSON.stringify(manifest));
}

test("share stored root caches", async () => {
    // write a build's package and a dependency placed in a tree's root
    const { files } = testHost();
    const root = await files.makeTemporaryDirectory("catalog-");
    onTestFinished(() => files.remove(root, { recursive: true }));
    const own = join(root, "own");
    const stored = join(root, "trees", "root-a", "node_modules", "@example", "dependency");
    await write(own, { name: "@example/own" });
    await write(stored, { name: "@example/dependency", version: "2026.11.0" });

    // read both in a build sharing the stored root's cache
    const cache = new PackageCache();
    cache.retain(new Set([stored]));
    const read = async () => {
        const catalog = new ConstructorCatalog(new Resolver(files, { source: SOURCE }), cache);
        const located = [await catalog.locate(join(stored, "src")), await catalog.locate(own)];

        return located.map((location) => location.name);
    };
    const first = await read();

    // rename both packages, then read them in a second build
    await write(own, { name: "@example/renamed" });
    await write(stored, { name: "@example/changed", version: "2026.11.0" });
    const second = await read();

    // expect the stored root's entry kept, as stored roots never change, and the own package read anew
    expect([first, second, [...cache.locations.keys()]]).toEqual([
        ["@example/dependency", "@example/own"],
        ["@example/dependency", "@example/renamed"],
        [join(stored, "src")],
    ]);
});

test("forget dropped roots", async () => {
    // read a package below one root, then take a tree with another
    const { files } = testHost();
    const root = await files.makeTemporaryDirectory("catalog-retain-");
    onTestFinished(() => files.remove(root, { recursive: true }));
    const first = join(root, "root-a", "node_modules", "@example", "dependency");
    const second = join(root, "root-b", "node_modules", "@example", "dependency");
    await write(first, { name: "@example/dependency", version: "2026.11.0" });
    await write(second, { name: "@example/dependency", version: "2026.11.0" });
    const cache = new PackageCache();
    cache.retain(new Set([first, second]));
    await new ConstructorCatalog(new Resolver(files, { source: SOURCE }), cache).locate(first);
    await new ConstructorCatalog(new Resolver(files, { source: SOURCE }), cache).locate(second);
    cache.retain(new Set([second]));

    // expect only the entry below the root still placed
    expect([...cache.locations.keys()]).toEqual([second]);
});

test("reread after failure", async () => {
    // locate a directory without a package, then write its package and locate it in the next build
    const { files } = testHost();
    const root = await files.realPath(await files.makeTemporaryDirectory("catalog-retry-"));
    onTestFinished(() => files.remove(root, { recursive: true }));
    const stored = new PackageCache();
    const missing = await refusal(
        new ConstructorCatalog(new Resolver(files, { source: SOURCE }), stored).locate(root),
    );
    await write(root, { name: "@example/late" });
    const next = new ConstructorCatalog(new Resolver(files, { source: SOURCE }), stored);

    // expect the failure, then the package
    expect([
        missing === "done" ? missing : missing.slice(0, 2),
        (await next.locate(root)).name,
    ]).toEqual([["BAD_REQUEST", "DEPENDENCY_INVALID"], "@example/late"]);
});
