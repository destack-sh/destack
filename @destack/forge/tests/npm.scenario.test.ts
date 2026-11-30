import type { TestPerson } from "@destack/account/test";
import { UniverseOrigin } from "@destack/account/address";
import { Pipe } from "@destack/environment";
import { NPM_PREFIX_HEADER } from "@destack/registry/npm";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { expect, test } from "@destack/test";
import forgePackage from "../src/package.ts";
import { TestForge } from "../src/test/index.ts";
import { fixtureBuild } from "./fixture/build.ts";

/** Fetch npm from a forge through the universe, as a person or anonymously. */
function as(forge: TestForge, person?: TestPerson) {
    return async (input: URL) => {
        // forward as the universe does
        const { machine } = forge.home;
        const npm = UniverseOrigin.npm(
            (await machine.universe()).origin,
            await machine.universeId(),
        );
        const headers = { [NPM_PREFIX_HEADER]: new URL(npm).pathname };

        return await forge.endpoint(person).fetch(new Request(input, { headers }));
    };
}

test("list a package to npm clients and serve its release's tarball, to its readers alone", async () => {
    // publish a private package
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const npm = `${forge.origin}${forgePackage.mounts.npm.path}`;
    const listing = new URL(`${npm}/@example%2fanswer`);

    // list it to its owner, as Bun asks for a scoped package
    const listed = await as(forge, forge.owner)(listing);

    // refuse a request the universe did not forward
    const unforwarded = await forge.endpoint(forge.owner).fetch(new Request(listing));
    const packument: unknown = await listed.json();
    const file = "/@example/answer/-/answer-2026.9.0.tgz";
    const served = await as(forge, forge.owner)(new URL(`${npm}${file}`));
    const archive = new Uint8Array(await served.arrayBuffer());
    const { crypto, compression } = forge.environment;
    const integrity = `sha512-${new Uint8Array(await crypto.digest("SHA-512", archive)).toBase64()}`;

    // address the tarball at the universe's npm address, which forwards the caller's token on its origin
    const { machine } = forge.home;
    const universe = UniverseOrigin.npm(
        (await machine.universe()).origin,
        await machine.universeId(),
    );
    const tarball = `${universe}${file}`;
    expect([unforwarded.status, listed.status, packument]).toEqual([
        400,
        200,
        {
            name: "@example/answer",
            "dist-tags": { latest: "2026.9.0" },
            versions: {
                "2026.9.0": {
                    name: "@example/answer",
                    version: "2026.9.0",
                    dist: { tarball, integrity },
                },
            },
        },
    ]);

    // serve the release's sources below package/ in path order, without what its runtimes run
    const paths: string[] = [];
    const unzipped = Pipe.through(new Blob([archive]).stream(), compression.decompress("gzip"));
    for await (const entry of Tarball.read(unzipped)) {
        paths.push(entry.path);
        await TarballEntry.bytes(entry);
    }
    expect([served.status, paths]).toEqual([
        200,
        [
            "package/destack.json",
            "package/package.json",
            "package/src/answer.ts",
            "package/src/index.ts",
        ],
    ]);

    // refuse anonymous callers and strangers, concealing the package
    const refused = await Promise.all(
        [undefined, forge.stranger()].map(async (person) => {
            const response = await as(forge, person)(listing);
            const body: unknown = await response.json();

            return [response.status, body];
        }),
    );
    const missing = {
        defined: true,
        code: "NOT_FOUND",
        status: 404,
        message: "package '@example/answer' not found",
        domain: "@destack/forge",
        reason: "PACKAGE_NOT_FOUND",
    };
    expect(refused).toEqual([
        [404, missing],
        [404, missing],
    ]);
});
