import { fileURLToPath } from "node:url";
import { UniverseOrigin } from "@destack/account/address";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestComputer } from "./test/index.ts";

/** An npm listing: the package's name and each version's tarball address. */
const NpmListing = schema.looseObject({
    name: schema.string(),
    versions: schema.record(
        schema.string(),
        schema.looseObject({ dist: schema.looseObject({ tarball: schema.string() }) }),
    ),
});

test("answer destack.json's schema at the universe's origin from the package that declares it", async () => {
    // ask for the schema at the universe's origin
    const { home } = await TestComputer.home();
    const { universe } = await home.machine.enrolled("asking for the schema");
    const answer = await home.browse(new Request(`${universe.origin}/schemas/destack.json`));

    // expect the schema file of the package declaring destack.json, as JSON Schema
    const declared = await home.environment.files.readTextFile(
        fileURLToPath(import.meta.resolve("@destack/package/schemas/destack.json")),
    );
    expect([answer.status, answer.headers.get("content-type"), await answer.text()]).toEqual([
        200,
        "application/schema+json",
        declared,
    ]);
});

test("forward npm clients to the forge at the universe's npm address alone, refusing other hosts and universes", async () => {
    // ask for a published package at the universe, the machine's own host, and another universe
    const { home } = await TestComputer.home({ published: ["journal"] });
    const { universe } = await home.machine.enrolled("asking for a package");
    const registry = new URL((await home.machine.registry()).url).pathname;
    const path = `${registry}@example%2fjournal`;
    const atUniverse = await home.browse(new Request(`${universe.origin}${path}`));
    const atMachine = await home.browse(new Request(`https://eu.machine.test${path}`));
    const stale = path.replace(/universe-[^/]+/u, "universe-01996ab0-0000-7000-8000-0000000000ff");
    const atStale = await home.browse(new Request(`${universe.origin}${stale}`));

    // read the forwarded listing's tarballs, at the universe's npm address by version
    const listed = NpmListing.parse(await atUniverse.json());
    const npm = UniverseOrigin.npm(universe.origin, await home.machine.universeId());
    const versions = Object.keys(listed.versions);

    // answer the one at the universe from the publisher's forge, and the other as the machine's
    expect([
        [
            atUniverse.status,
            listed.name,
            Object.values(listed.versions).map((each) => each.dist.tarball),
        ],
        [atMachine.status],
        [atStale.status],
    ]).toEqual([
        [
            200,
            "@example/journal",
            versions.map((version) => `${npm}/@example/journal/-/journal-${version}.tgz`),
        ],
        [404],
        [404],
    ]);
});

test("answer public packages from the npm mirror to the machine's installs alone", async () => {
    // ask for a public package at the mirror, without a token and with the machine's
    const { home } = await TestComputer.home();
    const { universe } = await home.machine.enrolled("asking for a public package");
    const registry = await home.machine.registry();
    const mirror = `${universe.origin}${new URL(registry.url).pathname}npmjs`;
    const anonymous = await home.browse(new Request(`${mirror}/zod`));
    const authorization = { authorization: `Bearer ${registry.token}` };
    const authorized = await home.browse(new Request(`${mirror}/zod`, { headers: authorization }));

    // read the listing's versions
    const listing = NpmListing.parse(await authorized.json());
    const versions = Object.keys(listing.versions);

    // refuse the anonymous caller, and point the machine's install at the mirror's tarballs
    expect([
        [anonymous.status, anonymous.headers.get("www-authenticate")],
        [
            authorized.status,
            listing.name,
            Object.values(listing.versions).map((each) => each.dist.tarball),
        ],
    ]).toEqual([
        [401, "Bearer"],
        [200, "zod", versions.map((version) => `${mirror}/zod/-/zod-${version}.tgz`)],
    ]);
});
