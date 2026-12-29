import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { HOME_INSTALLATION } from "@destack/account/object";
import { eq } from "@destack/db";
import { testSignal } from "@destack/test/world";
import { expect, refusal, test } from "@destack/test";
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
    const stored = await fixture.machine.listSpaces();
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
    const spaces = owner.client(accountPackage).space;
    await spaces.delete({ accountId: ids.account, id: ids.space });

    // refuse its identifier while it is removed
    const again = { accountId: ids.account, id: ids.space, name: "again", title: "Again" };
    const taken = ["CONFLICT", "SPACE_EXISTS", `space '${ids.space}' already exists`];
    expect(await refusal(spaces.create(again))).toEqual(taken);

    // drain its installations, then remove its row at the universe and its volume here
    await fixture.simulation.idle();
    const homed = await fixture.universe.storage.database
        .select({ id: accountObject.space.table.id })
        .from(accountObject.space.table)
        .where(eq(accountObject.space.table.id, ids.space));
    const stored = await fixture.machine.listSpaces();

    expect({ homed, isStored: stored.includes(ids.space) }).toEqual({
        homed: [],
        isStored: false,
    });

    // refuse its identifier for good, as its identity stays with its keys
    expect(await refusal(spaces.create(again))).toEqual(taken);
});

/** Remove a space's placement and row at the universe, as accounts without it have it. */
async function forget(fixture: TestSpace): Promise<void> {
    await fixture.universe.storage.database.commit(async (transaction) => {
        const { placement, space } = accountObject;
        const view = transaction.view();
        const placed = await view.read(placement.table).findFirst({
            where: { space: { id: ids.space } },
        });
        const row = await view.read(space.table).findFirst({ where: { id: ids.space } });
        if (placed !== undefined) {
            await transaction.write({ table: placement.table, before: placed, after: null });
        }
        if (row !== undefined) {
            await transaction.write({ table: space.table, before: row, after: null });
        }
    });
}

/** Read what a stopped machine has of the space on its disk. */
async function onDisk(fixture: TestSpace) {
    // list the stored spaces, as opening one creates it
    await fixture.stop();
    const { machine } = fixture;
    if (!(await machine.listSpaces()).includes(ids.space)) {
        return "nothing";
    }
    const connection = await machine.databases.connect(
        machine.databases.reference(ids.space, ids.space),
        machine.schema.main,
    );
    const installed = await connection.select().from(installation.table);
    await connection.close();

    return installed.map(({ name }) => name).toSorted();
}

/** Open a served space with an application. */
async function openInstalled(): Promise<TestSpace> {
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.install(await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto));
    await fixture.simulation.idle();

    return fixture;
}

test("retain an open space that the accounts lost", async () => {
    const fixture = await openInstalled();
    await forget(fixture);
    await fixture.simulation.idle();
    const placed = await accountObject.Placement.find(fixture.machine.directory.snapshot, [
        ids.space,
    ]);

    expect({ placed, disk: await onDisk(fixture) }).toEqual({
        placed: [],
        disk: ["home", "notes"],
    });
});

test("retain a closed space that the accounts lost", async () => {
    // lose the accounts while the machine is stopped, then start it
    const fixture = await openInstalled();
    await fixture.stop();
    await forget(fixture);
    await fixture.start({});
    await fixture.simulation.idle();

    expect(await onDisk(fixture)).toEqual(["home", "notes"]);
});

test("destroy a deleted space at the next start", async () => {
    // delete the space, and stop the machine once it uninstalled everything
    const fixture = await openInstalled();
    const owner = await fixture.universe.elevate(fixture.owner);
    await owner.client(accountPackage).space.delete({ accountId: ids.account, id: ids.space });
    const { database: spaceDatabase } = fixture;
    await spaceDatabase.log.waitUntil(
        async () => (await spaceDatabase.select().from(installation.table)).length === 0,
        testSignal(),
    );
    await fixture.stop();
    await forget(fixture);
    await fixture.start({});
    await fixture.simulation.idle();

    expect(await onDisk(fixture)).toBe("nothing");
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
