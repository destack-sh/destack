import { Database } from "bun:sqlite";
import { basename, dirname, join } from "node:path";
import { MemoryBucket } from "@destack/bucket";
import { MachineError } from "../error/index.ts";
import { SpaceArchiveStore } from "./archive/index.ts";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { HOME_INSTALLATION } from "@destack/account/object";
import { eq } from "@destack/db";
import { backupSchedule } from "@destack/installation/setting";
import { PackageMount, SpaceMount } from "@destack/object";
import { createClient } from "@destack/object/client";
import { JsonValue, present, Uuid } from "@destack/schema";
import settingPackage from "@destack/setting/package";
import { testSignal } from "@destack/test/world";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { fixtureBuild, ids, TestSpace } from "../test/index.ts";
import { build, installation, database } from "@destack/installation/object";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { PackageVersion } from "@destack/package";
import { RUNTIMES } from "@destack/package/runtime";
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

test("install a space build again after machine builds collect it", async () => {
    // serve a space, record an uninstalled build and pull it into machine builds
    const fixture = await TestSpace.open();
    await fixture.serve();
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    const { build: recorded } = await fixture.recordBuild(reader);
    const row = await fixture.database
        .snapshot()
        .read(build.table)
        .findFirst({ where: { id: recorded } });
    const image = present(row?.image, "the build's image");
    const root = { kind: "image", digest: image } as const;
    const space = await fixture.space;
    await space.pull(ids.package, image);
    const beforeCollect = await fixture.machine.builds.isLoadable(root, RUNTIMES);

    // advance past the cache lease and grace and collect twice without restarting
    const week = 7 * 24 * 60 * 60 * 1000;
    const grace = fixture.machine.builds.blobs.graceMilliseconds;
    await fixture.simulation.jump(fixture.machine.clock.now() + week + grace + 1);
    await fixture.machine.builds.collect();
    await fixture.simulation.jump(fixture.machine.clock.now() + grace + 1);
    await fixture.machine.builds.collect();
    const afterCollect = {
        machine: await fixture.machine.builds.isLoadable(root, RUNTIMES),
        space: await (await fixture.builds()).isLoadable(root, RUNTIMES),
    };

    // pull the image again and verify it is restored from the space's own builds
    await space.pull(ids.package, image);
    expect({
        beforeCollect,
        afterCollect,
        restored: await fixture.machine.builds.isLoadable(root, RUNTIMES),
    }).toEqual({
        beforeCollect: true,
        afterCollect: { machine: false, space: true },
        restored: true,
    });
});

test("install a release again after machine builds collect it", async () => {
    // serve a space, publish a release to the registry and pull it into machine builds
    const fixture = await TestSpace.open();
    await fixture.serve();
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    const image = await fixture.publish(reader);
    const root = { kind: "image", digest: image } as const;
    const space = await fixture.space;
    await space.pull(ids.package, image);
    const beforeCollect = await fixture.machine.builds.isLoadable(root, RUNTIMES);

    // advance past the cache lease and grace and collect twice without restarting
    const week = 7 * 24 * 60 * 60 * 1000;
    const grace = fixture.machine.builds.blobs.graceMilliseconds;
    await fixture.simulation.jump(fixture.machine.clock.now() + week + grace + 1);
    await fixture.machine.builds.collect();
    await fixture.simulation.jump(fixture.machine.clock.now() + grace + 1);
    await fixture.machine.builds.collect();
    const afterCollect = await fixture.machine.builds.isLoadable(root, RUNTIMES);

    // pull the release again and verify it is fetched from the registry
    await space.pull(ids.package, image);
    expect({
        beforeCollect,
        afterCollect,
        restored: await fixture.machine.builds.isLoadable(root, RUNTIMES),
    }).toEqual({
        beforeCollect: true,
        afterCollect: false,
        restored: true,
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

test("serve Home before the other apps", async () => {
    // describe two apps
    const { crypto } = testSimulation().environment("test");
    const board = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b1",
        name: "@example/board",
        version: "2026.9.0",
    });
    const letters = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b2",
        name: "@example/letters",
        version: "2026.9.0",
    });

    // create a space that installs them, one of them unpublished
    const packages = { [HOME_INSTALLATION]: home, board, letters };
    const fixture = await TestSpace.open({
        installations: Object.entries(packages).map(([name, { id, version }]) => ({
            name,
            packageId: id,
            source: { kind: "release", version },
        })),
        releases: await Promise.all([home, board].map((each) => MemoryBuild.of(each, [], crypto))),
    });
    await fixture.serve();

    // read which installations deployed before the first report
    const rows = await fixture.database.snapshot().read(installation.table).findMany();
    const names = new Map<unknown, string>(rows.map(({ id, name }) => [id, name]));
    const spans = fixture.simulation.telemetry.spans.filter(
        ({ attributes }) => attributes["destack.space.id"] === ids.space,
    );
    const reported = spans.findIndex(({ name }) => name === "destack.space.serve.report");
    const first = spans
        .slice(0, reported)
        .filter(({ name }) => name === "destack.installation.deploy")
        .map(({ attributes }) => names.get(attributes["destack.id"]));

    // expect the space to serve without the unpublished app
    const placed = await fixture.machine.directory.placement(ids.space);
    expect({
        first,
        placement: placed?.status,
        progress: Object.fromEntries(rows.map((row) => [row.name, installation.progress(row)])),
    }).toEqual({
        first: [HOME_INSTALLATION],
        placement: "serving",
        progress: { [HOME_INSTALLATION]: "current", board: "current", letters: "stalled" },
    });
});

test("open a starting space without disk", async () => {
    // create a fresh space placed on a bucket-backed machine while starting at epoch 1, then wipe its local disk
    const bucket = new MemoryBucket(testHost());
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "fresh-starting",
        title: "Fresh Starting",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    const localPath = fixture.databasePath(created.id);
    await fixture.machine.pool.closeAll();
    await fixture.environment.files.remove(localPath, { force: true });

    // reopening succeeds with no local file or bucket copy because epoch 1 is still starting
    await fixture.machine.open(created.id);
    const isFilePresent = await fixture.environment.files.exists(localPath);
    expect({ isFilePresent }).toEqual({ isFilePresent: true });
});

test("refuse a serving space without disk or archive", async () => {
    // create a space, mark its universe placement serving, then close and wipe local disk and bucket copies
    const bucket = new MemoryBucket(testHost());
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "lost-serving",
        title: "Lost Serving",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    await fixture.markServing(created.id);
    await fixture.simulation.idle();
    const localPath = fixture.databasePath(created.id);
    await fixture.machine.pool.closeAll();
    await fixture.environment.files.remove(localPath, { force: true });
    const copies = await bucket.list({ prefix: `archives/${created.id}/` });
    await Promise.all(copies.files.map((file) => bucket.delete(file.key)));

    // reopening refuses loudly without creating a local database or writing anything to the bucket
    const denied = await refusal(fixture.machine.open(created.id));
    const isFilePresent = await fixture.environment.files.exists(localPath);
    const remainingCopies = (await bucket.list({ prefix: `archives/${created.id}/` })).files;
    expect({ denied, isFilePresent, remainingCopies }).toEqual({
        denied: [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `space '${created.id}' is unavailable: cannot start: cannot open space: local files are missing and no archive exists`,
        ],
        isFilePresent: false,
        remainingCopies: [],
    });
});

test("refuse a space behind live placement", async () => {
    // mark universe placement serving, close space, wipe disk and copies, and rewind local directory replica to starting
    const bucket = new MemoryBucket(testHost());
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "lagging-directory",
        title: "Lagging Directory",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    await fixture.markServing(created.id);
    const localPath = fixture.databasePath(created.id);
    await fixture.machine.pool.closeAll();
    await fixture.environment.files.remove(localPath, { force: true });
    const copies = await bucket.list({ prefix: `archives/${created.id}/` });
    await Promise.all(copies.files.map((file) => bucket.delete(file.key)));
    await fixture.machine.database.commit(async (transaction) => {
        const local = await transaction
            .view()
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: created.id } } });
        if (local !== undefined) {
            await transaction.write({
                table: accountObject.placement.table,
                before: local,
                after: { ...local, status: "starting", epoch: 1 },
            });
        }
    });

    // live placement lookup against the universe sees serving and refuses without creating local or bucket files
    const denied = await refusal(fixture.machine.open(created.id));
    const isFilePresent = await fixture.environment.files.exists(localPath);
    const remainingCopies = (await bucket.list({ prefix: `archives/${created.id}/` })).files;
    expect({ denied, isFilePresent, remainingCopies }).toEqual({
        denied: [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `space '${created.id}' is unavailable: cannot start: cannot open space: local files are missing and no archive exists`,
        ],
        isFilePresent: false,
        remainingCopies: [],
    });
});

test("keep local files on failed restore", async () => {
    // set up a bucket that can fail base downloads on demand
    const host = testHost();
    let shouldFailDownload = false;
    /** Memory bucket failing base downloads on demand. */
    class FaultBucket extends MemoryBucket {
        /** Fail base copy downloads while failure injection is enabled. */
        override async get(...arguments_: Parameters<MemoryBucket["get"]>) {
            const [key] = arguments_;
            if (shouldFailDownload && key.endsWith(".zst")) {
                throw MachineError.of("ARCHIVE_BROKEN", "simulated download failure");
            }

            return await super.get(...arguments_);
        }
    }
    const bucket = new FaultBucket(host);
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "fault-real-space",
        title: "Fault Real Space",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    await fixture.machine.open(created.id);
    await fixture.simulation.idle();
    const spaceDirectory = fixture.machine.spaceDirectory(created.id);
    const localPath = fixture.databasePath(created.id);

    // write an undeclared junk text file named notes.db inside the space directory: copy must ignore it
    await fixture.environment.files.mkdir(spaceDirectory, { recursive: true });
    await fixture.environment.files.writeTextFile(
        join(spaceDirectory, "notes.db"),
        "not a sqlite file",
    );

    // mark the space serving so on-demand mode does not auto-reopen it after close
    await fixture.markServing(created.id);
    await fixture.simulation.idle();

    // close the space and stop the machine cleanly (retiring its start and flushing without choking on notes.db)
    await fixture.machine.pool.closeAll();
    await fixture.stop();

    // push an epoch 2 copy into the bucket while epoch 1 sits on local disk, and fail download mid-restore
    const copy = new SpaceArchiveStore(bucket, host, created.id);
    const existing = await copy.read();
    const pushed = await copy.base({
        position: { epoch: 2, sequence: 1 },
        databases: [{ name: "", filePath: localPath }],
        mode: "current",
        expected: existing,
    });
    shouldFailDownload = true;
    const midRestoreFailed = await refusal(
        copy.restore({
            entry: pushed.entry,
            mainPath: localPath,
            spaceDirectory,
        }),
    );
    const hasLocalAfterFailedRestore = await fixture.environment.files.exists(localPath);

    // clear the download fault, bump placement to epoch 2, and restart: restored file replaces epoch 1 with no .earlier-* left
    shouldFailDownload = false;
    await fixture.markServing(created.id, 2);
    await fixture.start({});
    await fixture.machine.open(created.id);
    await fixture.simulation.idle();
    const parentEntries = (await fixture.environment.files.readDirectory(dirname(localPath))).map(
        (entry) => entry.name,
    );
    const hasLeftoverEarlierFile = parentEntries.some((name) =>
        name.startsWith(`${basename(localPath)}.earlier-`),
    );

    expect({
        midRestoreFailedReason: midRestoreFailed[1],
        hasLocalAfterFailedRestore,
        hasLeftoverEarlierFile,
    }).toEqual({
        midRestoreFailedReason: "ARCHIVE_BROKEN",
        hasLocalAfterFailedRestore: true,
        hasLeftoverEarlierFile: false,
    });
});

test("retry deleting a space after deleteSpace fails", async () => {
    // create and open a space backed by a regional bucket
    const host = testHost();
    const bucket = new MemoryBucket(host);
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "retry-delete-space",
        title: "Retry Delete Space",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    await fixture.machine.open(created.id);
    await fixture.markServing(created.id);
    await fixture.simulation.idle();
    const localPath = fixture.databasePath(created.id);

    // fail deleteSpace once, then delegate to the real removal
    const deletions: ("failed" | "deleted")[] = [];
    const originalDeleteSpace = fixture.machine.deleteSpace.bind(fixture.machine);
    fixture.machine.deleteSpace = async (spaceId) => {
        if (deletions.length === 0) {
            deletions.push("failed");
            throw new Error("simulated delete failure");
        }
        await originalDeleteSpace(spaceId);
        deletions.push("deleted");
    };

    // mark the space deleted and remove its placement so the machine destroys it
    const deletedAt = fixture.environment.clock.now();
    await fixture.universe.storage.database.commit(async (transaction) => {
        const view = transaction.view();
        const row = await view
            .read(accountObject.space.table)
            .findFirst({ where: { id: created.id } });
        const placed = await view
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: created.id } } });
        if (row !== undefined) {
            await transaction.write({
                table: accountObject.space.table,
                before: row,
                after: { ...row, deletedAt },
            });
        }
        if (placed !== undefined) {
            await transaction.write({
                table: accountObject.placement.table,
                before: placed,
                after: null,
            });
        }
    });

    // wait for the failure and its retry, then for any further one
    await fixture.simulation.until(() => deletions.length >= 2);
    await fixture.simulation.sleep(10_000);
    await fixture.simulation.idle();

    // verify local files are gone, one deleted tag was published, and the first failure was captured
    const hasLocalAfterRetry = await fixture.environment.files.exists(localPath);
    const archive = new SpaceArchiveStore(bucket, host, created.id);
    const index = (await archive.read())?.index;
    const deletedTags = [index?.current, ...(index?.history ?? [])].filter(
        (entry) => entry?.tag === "deleted",
    );
    const captured = fixture.telemetry.take().map(({ message }) => message);

    expect({
        deletions,
        hasLocalAfterRetry,
        currentTag: index?.current?.tag,
        deletedTagCount: deletedTags.length,
        hasSimulatedFailure: captured.includes("simulated delete failure"),
    }).toEqual({
        deletions: ["failed", "deleted"],
        hasLocalAfterRetry: false,
        currentTag: "deleted",
        deletedTagCount: 1,
        hasSimulatedFailure: true,
    });
});

test("destroy an unplaced space", async () => {
    // create two spaces on one machine to exercise both arrival orders deterministically
    const fixture = await TestSpace.empty();
    const accounts = fixture.owner.client(accountPackage);
    const first = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "unplaced-first",
        title: "Unplaced First",
        machine: fixture.machine.id,
    });
    const second = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "deleted-first",
        title: "Deleted First",
        machine: fixture.machine.id,
    });
    await fixture.simulation.idle();
    await fixture.machine.open(first.id);
    await fixture.machine.open(second.id);
    await fixture.markServing(first.id);
    await fixture.markServing(second.id);
    await fixture.simulation.idle();

    const deletedCounts = new Map<string, number>();
    const originalDeleteSpace = fixture.machine.deleteSpace.bind(fixture.machine);
    fixture.machine.deleteSpace = async (spaceId) => {
        deletedCounts.set(spaceId, (deletedCounts.get(spaceId) ?? 0) + 1);
        await originalDeleteSpace(spaceId);
    };

    // order 1: remove placement alone first, verify guard leaves space open, then set deletedAt
    await fixture.universe.storage.database.commit(async (transaction) => {
        const placed = await transaction
            .view()
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: first.id } } });
        if (placed !== undefined) {
            await transaction.write({
                table: accountObject.placement.table,
                before: placed,
                after: null,
            });
        }
    });
    await fixture.simulation.idle();
    const isFirstOpenAfterUnplace = fixture.machine.pool.get(first.id) !== undefined;
    const firstDeletesAfterUnplace = deletedCounts.get(first.id) ?? 0;

    const deletedAt = fixture.environment.clock.now();
    await fixture.universe.storage.database.commit(async (transaction) => {
        const row = await transaction
            .view()
            .read(accountObject.space.table)
            .findFirst({ where: { id: first.id } });
        if (row !== undefined) {
            await transaction.write({
                table: accountObject.space.table,
                before: row,
                after: { ...row, deletedAt },
            });
        }
    });
    await fixture.simulation.idle();
    await fixture.simulation.until(() => (deletedCounts.get(first.id) ?? 0) === 1);
    await fixture.simulation.idle();

    // order 2: set deletedAt first, then remove placement
    await fixture.universe.storage.database.commit(async (transaction) => {
        const row = await transaction
            .view()
            .read(accountObject.space.table)
            .findFirst({ where: { id: second.id } });
        if (row !== undefined) {
            await transaction.write({
                table: accountObject.space.table,
                before: row,
                after: { ...row, deletedAt },
            });
        }
    });
    await fixture.simulation.idle();
    await fixture.universe.storage.database.commit(async (transaction) => {
        const placed = await transaction
            .view()
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: second.id } } });
        if (placed !== undefined) {
            await transaction.write({
                table: accountObject.placement.table,
                before: placed,
                after: null,
            });
        }
    });
    await fixture.simulation.idle();
    await fixture.simulation.until(() => (deletedCounts.get(second.id) ?? 0) === 1);
    await fixture.simulation.idle();

    expect({
        isFirstOpenAfterUnplace,
        firstDeletesAfterUnplace,
        firstDeletes: deletedCounts.get(first.id) ?? 0,
        secondDeletes: deletedCounts.get(second.id) ?? 0,
    }).toEqual({
        isFirstOpenAfterUnplace: true,
        firstDeletesAfterUnplace: 0,
        firstDeletes: 1,
        secondDeletes: 1,
    });
});

test("resume a clean space by segment", async () => {
    // open a real space backed by a bucket, close it cleanly, reopen, write a setting, and restore
    const host = testHost();
    const bucket = new MemoryBucket(host);
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "direct-resume-space",
        title: "Direct Resume Space",
        machine: fixture.machine.id,
    });
    const countBases = async () => {
        const listed = await bucket.list({ prefix: `archives/${created.id}/` });
        const generations = new Set<string>();
        for (const file of listed.files) {
            if (file.key.endsWith(".zst") && !file.key.endsWith(".seg.zst")) {
                const parts = file.key.split("/");
                generations.add(`${parts[2]}/${parts[3]}`);
            }
        }

        return generations.size;
    };
    const countSegments = async () => {
        const listed = await bucket.list({ prefix: `archives/${created.id}/` });

        return listed.files.filter((file) => file.key.endsWith(".seg.zst")).length;
    };

    // open, serve, flush, and close cleanly so the space records its clean mark
    await fixture.simulation.idle();
    await fixture.machine.open(created.id);
    await fixture.markServing(created.id);
    await fixture.simulation.sleep(6_000);
    await fixture.simulation.idle();
    await fixture.machine.pool.close(created.id);
    await fixture.simulation.idle();
    const store = new SpaceArchiveStore(bucket, host, created.id);
    const basesAfterClose = await countBases();
    const segmentsAfterClose = await countSegments();
    const hasCleanMark = await fixture.environment.files.exists(
        `${fixture.databasePath(created.id)}.clean`,
    );

    // reopen the clean space, write a setting through the space client, and flush by segment
    const reopened = await fixture.machine.open(created.id);
    await fixture.simulation.idle();
    const { accessToken } = await fixture.owner.exchange(settingPackage.id, {
        partition: created.id,
    });
    const settings = createClient(
        settingPackage,
        {
            url: `${SpaceMount.url(fixture.machine.origin, created.id)}${PackageMount.path(settingPackage.id)}`,
            fetch: (request) => fixture.machine.serve(request),
            headers: () => ({ authorization: `Bearer ${accessToken}` }),
        },
        fixture.environment,
    );
    await settings.setting.create({
        requestId: Uuid.v7(fixture.environment),
        scope: created.id,
        ...backupSchedule.reference,
        mode: "set",
        edition: backupSchedule.edition,
        value: "week",
    });
    const isDirtyBeforeSleep = reopened.archive?.dirtySince() !== undefined;
    await fixture.simulation.sleep(6_000);
    await fixture.simulation.until(() => reopened.archive?.dirtySince() === undefined);
    const basesAfterResume = await countBases();
    const segmentsAfterResume = await countSegments();

    // restore the bucket archive into a fresh directory and read the written setting back
    const restoredDirectory = await host.files.makeTemporaryDirectory("destack-resume-restore-");
    const restoredMain = join(restoredDirectory, "main.sqlite");
    const latest = await store.read();
    if (latest === null || latest.index.current === null) {
        throw new Error("missing archive entry after resume");
    }
    await store.restore({
        entry: latest.index.current,
        mainPath: restoredMain,
        spaceDirectory: restoredDirectory,
    });
    const restoredHandle = new Database(restoredMain);
    let restoredSettingValue: string | undefined;
    try {
        restoredHandle.run("PRAGMA query_only = ON");
        const table = restoredHandle
            .query<{ readonly name: string }, []>(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE '%setting'",
            )
            .get();
        if (table !== null) {
            const row = restoredHandle
                .query<{ readonly value: string }, []>(`SELECT value FROM "${table.name}" LIMIT 1`)
                .get();
            restoredSettingValue = row?.value;
        }
    } finally {
        restoredHandle.close();
        await host.files.remove(restoredDirectory, { recursive: true, force: true });
    }

    expect({
        hasCleanMark,
        isDirtyBeforeSleep,
        basesAfterClose,
        basesAfterResume,
        addedSegments: segmentsAfterResume - segmentsAfterClose,
        restoredSetting:
            restoredSettingValue === undefined ? undefined : JsonValue.parse(restoredSettingValue),
    }).toEqual({
        hasCleanMark: true,
        isDirtyBeforeSleep: true,
        basesAfterClose: 1,
        basesAfterResume: 1,
        addedSegments: 1,
        restoredSetting: "week",
    });
});

test("mark a moved space after restart", async () => {
    // move a space to another region and restart before destroy
    const host = testHost();
    const bucket = new MemoryBucket(host);
    const fixture = await TestSpace.empty({ bucket });
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.space.create({
        accountId: fixture.owner.account,
        name: "moved-after-restart",
        title: "Moved After Restart",
        machine: fixture.machine.id,
    });

    // open, serve, and archive the space in its original region
    await fixture.simulation.idle();
    await fixture.machine.open(created.id);
    await fixture.markServing(created.id);
    await fixture.simulation.sleep(6_000);
    const store = new SpaceArchiveStore(bucket, host, created.id);
    await fixture.simulation.until(async () => (await store.read()) !== null);
    await fixture.simulation.idle();
    const beforeMove = (await store.read())?.index;
    expect({
        epoch: beforeMove?.current?.position.epoch,
        tag: beforeMove?.current?.tag,
    }).toEqual({ epoch: 1, tag: undefined });

    // stop the old machine, assign distinct regions, and move placement
    await fixture.stop();
    const otherMachineId = "machine-01996ab0-0000-7000-8000-0000000000f2";
    const euId = "region-01996ab0-0000-7000-8000-0000000000e1";
    const usId = "region-01996ab0-0000-7000-8000-0000000000e2";
    await fixture.universe.storage.database.commit(async (transaction) => {
        const view = transaction.view();
        const ownRow = present(
            await view
                .read(accountObject.machine.table)
                .findFirst({ where: { id: fixture.machine.id } }),
            "source machine row",
        );
        const placed = present(
            await view
                .read(accountObject.placement.table)
                .findFirst({ where: { space: { id: created.id } } }),
            "space placement row",
        );
        const now = fixture.environment.clock.now();
        await transaction.write({
            table: accountObject.region.table,
            before: null,
            after: {
                id: euId,
                scope: ownRow.scope,
                code: "eu",
                name: "European Union",
                relay: "https://eu.relay.test",
                countries: [],
                createdAt: now,
                updatedAt: now,
            },
        });
        await transaction.write({
            table: accountObject.region.table,
            before: null,
            after: {
                id: usId,
                scope: ownRow.scope,
                code: "us",
                name: "United States",
                relay: "https://us.relay.test",
                countries: [],
                createdAt: now,
                updatedAt: now,
            },
        });
        await transaction.write({
            table: accountObject.machine.table,
            before: ownRow,
            after: {
                ...ownRow,
                kind: "managed",
                region: { scope: ownRow.scope, id: euId },
            },
        });
        await transaction.write({
            table: accountObject.machine.table,
            before: null,
            after: {
                ...ownRow,
                id: otherMachineId,
                name: "target-us",
                kind: "managed",
                region: { scope: ownRow.scope, id: usId },
            },
        });
        await transaction.write({
            table: accountObject.placement.table,
            before: placed,
            after: {
                ...placed,
                machine: { scope: placed.machine.scope, id: otherMachineId },
                epoch: placed.epoch + 1,
            },
        });
    });

    // restart the old machine so the space opens as leaving and destroys itself
    await fixture.start({});
    await fixture.simulation.sleep(5_000);
    await fixture.simulation.until(
        async () => !(await fixture.environment.files.exists(fixture.databasePath(created.id))),
    );
    await fixture.simulation.idle();
    const index = (await store.read())?.index;
    const movedEntries = [index?.current, ...(index?.history ?? [])].filter(
        (entry) => entry?.tag === "moved",
    );

    expect({
        currentTag: index?.current?.tag,
        movedCount: movedEntries.length,
        hasLocalFile: await fixture.environment.files.exists(fixture.databasePath(created.id)),
    }).toEqual({
        currentTag: "moved",
        movedCount: 1,
        hasLocalFile: false,
    });
});
