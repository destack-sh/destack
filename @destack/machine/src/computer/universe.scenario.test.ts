import { fileURLToPath } from "node:url";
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

test("forward npm clients to the forge at the universe's origin alone, leaving a machine's own paths to it", async () => {
    // ask for a published package at the universe's origin and at the cloud machine's own host
    const { home } = await TestComputer.home({ published: ["journal"] });
    const { universe } = await home.machine.enrolled("asking for a package");
    const registry = new URL((await home.machine.registry()).url).pathname;
    const path = `${registry}@example%2fjournal`;
    const atUniverse = await home.browse(new Request(`${universe.origin}${path}`));
    const atMachine = await home.browse(new Request(`https://eu.machine.test${path}`));

    // read the forwarded listing's tarballs, at the universe's npm address by version
    const listed = NpmListing.parse(await atUniverse.json());
    const npm = `${universe.origin}/.npm/${await home.machine.universeLog()}`;
    const versions = Object.keys(listed.versions);

    // answer the one at the universe from the publisher's forge, and the other as the machine's
    expect([
        [
            atUniverse.status,
            listed.name,
            Object.values(listed.versions).map((each) => each.dist.tarball),
        ],
        [atMachine.status],
    ]).toEqual([
        [
            200,
            "@example/journal",
            versions.map((version) => `${npm}/@example/journal/-/journal-${version}.tgz`),
        ],
        [404],
    ]);
});
