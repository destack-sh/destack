import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { HOME_INSTALLATION } from "@destack/account/object";
import { eq } from "@destack/db";
import { expect, test } from "@destack/test";
import { fixtureBuild, ids, TestSpace } from "../test/index.ts";
import { installation, database } from "@destack/installation/object";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import { testSimulation } from "@destack/object/test";

test("delete a space", async () => {
    // serve the space its universe placed here, with an application installed and a build of its own
    const fixture = await TestSpace.open();
    await fixture.serve();
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    await fixture.install(reader);
    await fixture.recordBuild(reader);
    const manifest = await reader.digest();

    // request the deletion at the universe as the owner stepped up, and settle the space removing itself
    const builds = await fixture.builds();
    const isStored = await builds.contains(manifest);
    const owner = await fixture.universe.elevate(fixture.owner);
    const accounts = owner.client(accountPackage);
    await accounts.space.delete({
        accountId: ids.account,
        id: ids.space,
    });
    await fixture.simulation.idle();

    // remove the space's volume here, and its placement and row at the universe, the account's home left
    const stored = await fixture.machine.storage.list();
    const placed = await accountObject.Placement.find(fixture.machine.directory.snapshot, [
        ids.space,
    ]);
    const listed = await accounts.space.findMany({ scope: ids.account, limit: 10 });
    const isCleared = !(await fixture.machine.builds.roots()).has(`space:${ids.space}`);
    expect({
        removed: [stored.includes(ids.space), placed, listed.map((item) => item.id)],
        builds: [isStored, isCleared],
    }).toEqual({
        removed: [false, [], [accountObject.Account.home(ids.account)]],
        builds: [true, true],
    });
});

test("finish removing a deleted space", async () => {
    // serve the space, then request its deletion as the owner stepped up
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = await fixture.universe.elevate(fixture.owner);
    await owner.client(accountPackage).space.delete({
        accountId: ids.account,
        id: ids.space,
    });

    // drain its installations, then remove its row at the universe and its volume here
    await fixture.simulation.idle();
    const homed = await fixture.universe.storage.database
        .select({ id: accountObject.space.table.id })
        .from(accountObject.space.table)
        .where(eq(accountObject.space.table.id, ids.space));
    const stored = await fixture.machine.storage.list();

    expect({ homed, isStored: stored.includes(ids.space) }).toEqual({
        homed: [],
        isStored: false,
    });
});

/** The Home the space installs at its creation, an empty app. */
const home = PackageVersion.parse({
    id: ids.homePackage,
    name: "@example/home",
    version: "2026.9.0",
});

test("install Home at birth", async () => {
    // create a space installing an empty Home release, and serve it
    const { crypto } = testSimulation().environment("test");
    const homeBuild = await MemoryBuild.of(home, [], crypto);
    const fixture = await TestSpace.open({
        installations: [
            {
                name: HOME_INSTALLATION,
                packageId: home.id,
                source: { kind: "release", version: home.version },
            },
        ],
        releases: [homeBuild],
    });

    await fixture.serve();

    // read main's placement and the installations
    const mains = await fixture.database
        .select({ placement: database.table.placement })
        .from(database.table)
        .where(eq(database.table.name, MAIN_DATABASE));
    const installed = await fixture.database
        .select({
            name: installation.table.name,
            packageId: installation.table.packageId,
            revisionId: installation.table.desiredId,
        })
        .from(installation.table);
    expect({
        mains: mains.map((entry) => entry.placement),
        installed: installed.map((entry) => [
            entry.name,
            entry.packageId,
            entry.revisionId !== null,
        ]),
    }).toEqual({
        // store main in the space's own storage
        mains: [{ provider: "space" }],
        // install Home once, targeting its release
        installed: [[HOME_INSTALLATION, home.id, true]],
    });
});
