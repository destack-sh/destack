import { fileURLToPath } from "node:url";
import { Account } from "@destack/account/object";
import registryPackage from "@destack/registry/package";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestComputer } from "./test/index.ts";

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

test("send npm clients to the forge at the universe's origin alone, leaving a machine's own paths to it", async () => {
    // ask for a published package at the universe's origin and at the cloud machine's own host
    const { home, organizations } = await TestComputer.home({ published: ["journal"] });
    const { universe } = await home.machine.enrolled("asking for a package");
    const registry = new URL((await home.machine.registry()).url).pathname;
    const path = `${registry}@example%2fjournal`;
    const atUniverse = await home.browse(
        new Request(`${universe.origin}${path}`, { redirect: "manual" }),
    );
    const atMachine = await home.browse(
        new Request(`https://eu.machine.test${path}`, { redirect: "manual" }),
    );

    // find the publisher's home, whose forge serves its packages
    const publisher = present(organizations.get("example"), "the publisher");
    const region = Account.home(publisher);
    const location = atUniverse.headers.get("location");

    // redirect the one at the universe to the publisher's forge, and answer the other as the machine's
    expect([
        [atUniverse.status, location === null ? null : new URL(location).pathname],
        [atMachine.status, atMachine.headers.get("location")],
    ]).toEqual([
        [
            307,
            `/spaces/${region}/${registryPackage.id}${registryPackage.mounts.npm.path}/@example%2fjournal`,
        ],
        [404, null],
    ]);
});
