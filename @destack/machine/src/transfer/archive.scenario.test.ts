import { eq, and } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { MemoryBucket } from "@destack/bucket";
import { principal } from "@destack/access";
import { expect, test } from "@destack/test";
import { join } from "node:path";
import { Space, SpaceDatabase } from "../index.ts";
import * as object from "@destack/installation/object";
import {
    echo,
    installPeers,
    openComputer,
    openComputers,
    placementOf,
    steppedUp,
} from "../test/transfer.ts";

test("reopen source when target copy fails", async () => {
    // open two real machines with two separate buckets, failing base uploads for the moving space on the target bucket
    let failedBasePuts = 0;
    let movingSpaceId: Identifier<"space"> | undefined;
    const targetPutFailed = Promise.withResolvers<void>();
    /** Target bucket that refuses base uploads for the moving space during transfer. */
    class FailingTargetBucket extends MemoryBucket {
        /** Reject base copy uploads for the moving space. */
        override async put(...arguments_: Parameters<MemoryBucket["put"]>) {
            const [key] = arguments_;
            if (
                movingSpaceId !== undefined &&
                key.startsWith(`archives/${movingSpaceId}/`) &&
                key.endsWith(".zst")
            ) {
                failedBasePuts += 1;
                targetPutFailed.resolve();
                throw new Error("target regional bucket unavailable");
            }

            return await super.put(...arguments_);
        }
    }

    const { world, source, caller } = await openComputers({
        buckets: {
            source: (opened) => new MemoryBucket(opened.simulation.environment("bucket-source")),
            caller: (opened) =>
                new FailingTargetBucket(opened.simulation.environment("bucket-target")),
        },
    });
    const { call } = await installPeers(world, source, caller);
    movingSpaceId = source.space;
    const universe = world.universe.storage.database;
    const before = await placementOf(universe, source.space);

    // start a real transfer from source to caller and wait until target's copyFirstBase put fails
    const owner = await steppedUp(source.computer, source.space);
    const moving = await owner.transfer.create({
        spaceId: source.space,
        target: principal.machine.reference(Scope.universe.id, caller.computer.machine.id),
    });
    await targetPutFailed.promise;
    const duringFailure = await placementOf(universe, source.space);

    // cancel the blocked move and wait until the target sees the cancellation before draining telemetry
    await owner.transfer.cancel({ spaceId: source.space, id: moving.id });
    await caller.computer.waitUntil(caller.computer.machine.database, async () => {
        const placed = await caller.computer.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: source.space } } });

        return placed?.target === null;
    });
    const captured = world.telemetry.take();

    // verify source takes new writes and serves requests again after cancel unfences it
    const afterCancel = await placementOf(universe, source.space);
    const bucketId = await source.computer.provision(source.space, {
        name: "after-cancel",
        spec: {},
        package: echo,
    });
    const response = await call("/after-cancel");
    captured.push(...world.telemetry.take());

    expect({
        failedBasePuts: failedBasePuts >= 1,
        capturedFailure: captured.some((record) =>
            record.message.includes("target regional bucket unavailable"),
        ),
        placementUnchanged: duringFailure?.machine === before?.machine,
        epochUnchanged: duringFailure?.epoch === before?.epoch,
        reopenedOnSource: afterCancel?.machine === source.computer.machine.id,
        epochBumped: (afterCancel?.epoch ?? 0) > (before?.epoch ?? 0),
        wroteBucket: bucketId.length > 0,
        callStatus: response[0],
    }).toEqual({
        failedBasePuts: true,
        capturedFailure: true,
        placementUnchanged: true,
        epochUnchanged: true,
        reopenedOnSource: true,
        epochBumped: true,
        wroteBucket: true,
        callStatus: 200,
    });
});

test("refuse stale primary with empty archive", async () => {
    // open a machine with an empty regional bucket and record a prior move away in its local database
    let sourceBucket: MemoryBucket | undefined;
    const { world, source } = await openComputer((opened) => {
        sourceBucket = new MemoryBucket(opened.simulation.environment("bucket-source"));

        return sourceBucket;
    });
    const space = await source.computer.machine.space(source.space);
    const localFiles = source.computer.machine.environment.files;
    const localPath = source.computer.databasePath(source.space);
    const markerPath = join(source.computer.machine.spaceDirectory(source.space), "keep.txt");
    await localFiles.writeTextFile(markerPath, "preserve-me");
    const hasDatabaseBefore = await localFiles.exists(localPath);
    const storedPositionBefore = await SpaceDatabase.readPosition(space.database, source.space);
    const storedEpochBefore = storedPositionBefore?.epoch;

    // advance placement to epoch 3, empty archives/ in the regional bucket, then close and reopen the space
    await world.universe.storage.database.transaction(async (transaction) => {
        await transaction
            .update(accountObject.placement.table)
            .set({ epoch: 3 })
            .where(eq(accountObject.placement.table.spaceId, source.space));
    });
    await world.simulation.until(async () => {
        const placed = await source.computer.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: source.space } } });

        return placed?.epoch === 3;
    });
    await source.computer.machine.pool.closeAll();
    if (sourceBucket !== undefined) {
        const bucket = sourceBucket;
        const listed = await bucket.list({ prefix: `archives/${source.space}/` });
        await Promise.all(listed.files.map((file) => bucket.delete(file.key)));
    }

    // reopening as primary with an empty bucket refuses to open and leaves all local files intact
    let errorMessage = "";
    try {
        await source.computer.machine.space(source.space);
    } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
    }

    // stop the alarm loop and assert every background error is the expected refusal
    await source.computer.machine.alarm.stop();
    const captured = world.telemetry.take().map((entry) => entry.message);
    for (const message of captured) {
        expect(message).toBe(
            `space '${source.space}' is unavailable: cannot start: cannot open space: local files are older than placement and no archive exists`,
        );
    }

    expect({
        storedEpochBefore,
        errorMessage,
        hasDatabaseBefore,
        hasDatabaseAfter: await localFiles.exists(localPath),
        hasMarker: await localFiles.exists(markerPath),
    }).toEqual({
        storedEpochBefore: 1,
        errorMessage: `space '${source.space}' is unavailable: cannot start: cannot open space: local files are older than placement and no archive exists`,
        hasDatabaseBefore: true,
        hasDatabaseAfter: true,
        hasMarker: true,
    });
});

test("refuse lost disk and allow cancel reopen", async () => {
    // open a primary space so its placement is serving at epoch 1, then simulate a lost local disk with no bucket copy
    let sourceBucket: MemoryBucket | undefined;
    const { world, source } = await openComputer((opened) => {
        sourceBucket = new MemoryBucket(opened.simulation.environment("bucket-source"));

        return sourceBucket;
    });
    await source.computer.machine.alarm.stop();
    const space = await source.computer.machine.space(source.space);
    const localFiles = source.computer.machine.environment.files;
    const localPath = source.computer.databasePath(source.space);

    // advance the open archive to epoch 3, as a cancel does, and reopen cleanly
    await space.archive?.advanceEpoch(3);
    await source.computer.machine.pool.closeAll();
    // advance placement to epoch 3 (as cancel completes) so SpaceSource accepts the file
    await world.universe.storage.database.transaction(async (transaction) => {
        await transaction
            .update(accountObject.placement.table)
            .set({ epoch: 3 })
            .where(eq(accountObject.placement.table.spaceId, source.space));
    });
    await world.simulation.until(async () => {
        const placed = await source.computer.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: source.space } } });

        return placed?.epoch === 3;
    });
    const reopenedAfterCancelWrite = await Space.open(source.computer.machine, source.space);
    const epochAfterReopen = (
        await SpaceDatabase.readPosition(reopenedAfterCancelWrite.database, source.space)
    )?.epoch;
    await reopenedAfterCancelWrite.close();
    await source.computer.machine.pool.closeAll();

    // lose the local SQLite file with an empty archives/ prefix while placement is serving: must refuse and leave bucket empty
    await localFiles.remove(localPath, { force: true });
    await localFiles.remove(`${localPath}-wal`, { force: true });
    await localFiles.remove(`${localPath}-shm`, { force: true });
    if (sourceBucket !== undefined) {
        const bucket = sourceBucket;
        const listed = await bucket.list({ prefix: `archives/${source.space}/` });
        await Promise.all(listed.files.map((file) => bucket.delete(file.key)));
    }
    let lostDiskError = "";
    try {
        await Space.open(source.computer.machine, source.space);
    } catch (error) {
        lostDiskError = error instanceof Error ? error.message : String(error);
    }
    const copiesAfterRefusal =
        sourceBucket === undefined
            ? []
            : (await sourceBucket.list({ prefix: `archives/${source.space}/` })).files;
    const captured = world.telemetry.take().map((entry) => entry.message);

    expect({
        epochAfterReopen,
        lostDiskError,
        copiesAfterRefusal,
        captured,
    }).toEqual({
        epochAfterReopen: 3,
        lostDiskError: "cannot open space: local files are missing and no archive exists",
        copiesAfterRefusal: [],
        captured: [],
    });
});

test("destroy fenced copy after move", async () => {
    // share one regional bucket between two machines so a move fences the source archive
    class FailingSharedBucket extends MemoryBucket {
        /** Whether bucket writes fail. */
        isFailing = false;

        /** Fail buffered writes once armed, otherwise delegate to the in-memory bucket. */
        override async put(
            ...arguments_: Parameters<MemoryBucket["put"]>
        ): ReturnType<MemoryBucket["put"]> {
            if (this.isFailing) {
                throw new Error("bucket write failed");
            }

            return await super.put(...arguments_);
        }
    }

    let sharedBucket: FailingSharedBucket | undefined;
    const { world, source, caller } = await openComputers({
        buckets: {
            source: (opened) => {
                sharedBucket ??= new FailingSharedBucket(
                    opened.simulation.environment("bucket-shared"),
                );

                return sharedBucket;
            },
            caller: (opened) => {
                sharedBucket ??= new FailingSharedBucket(
                    opened.simulation.environment("bucket-shared"),
                );

                return sharedBucket;
            },
        },
    });

    // move the space to the second machine sharing the same regional bucket
    const sourceFiles = source.computer.machine.environment.files;
    const sourcePath = source.computer.databasePath(source.space);
    const owner = await steppedUp(source.computer, source.space);
    await owner.transfer.create({
        spaceId: source.space,
        target: principal.machine.reference(Scope.universe.id, caller.computer.machine.id),
    });
    await world.simulation.until(
        async () =>
            (await placementOf(world.universe.storage.database, source.space))?.machine ===
            caller.computer.machine.id,
    );
    await world.simulation.until(async () => !(await sourceFiles.exists(sourcePath)));
    const isFencedDestroyed = !(await sourceFiles.exists(sourcePath));
    const fencedErrors = world.telemetry
        .take()
        .filter((record) => record.message.includes("ARCHIVE_BROKEN"));

    // break bucket writes on the new owner, dirty its database, then move away so destroy hits a real flush failure
    await caller.computer.machine.alarm.stop();
    const callerSpace = await caller.computer.machine.space(source.space);
    if (sharedBucket !== undefined) {
        sharedBucket.isFailing = true;
    }
    await callerSpace.database.transaction(async (transaction) => {
        await transaction
            .update(object.installation.table)
            .set({ name: "echo-dirty" })
            .where(
                and(
                    eq(object.installation.table.scope, source.space),
                    eq(object.installation.table.name, "echo"),
                ),
            );
    });
    const callerFiles = caller.computer.machine.environment.files;
    const callerPath = caller.computer.databasePath(source.space);
    await world.universe.storage.database.transaction(async (transaction) => {
        await transaction
            .update(accountObject.placement.table)
            .set({ machineId: source.computer.machine.id, epoch: 3, targetId: null })
            .where(eq(accountObject.placement.table.spaceId, source.space));
    });
    await world.simulation.until(async () =>
        world.telemetry.records().some((record) => {
            const message = record.attributes["exception.message"];

            return (
                typeof message === "string" &&
                message.includes("final archive flush did not complete")
            );
        }),
    );
    const hasCallerFile = await callerFiles.exists(callerPath);

    // restore the bucket, close caller's pool, and collect the expected flush refusal
    if (sharedBucket !== undefined) {
        sharedBucket.isFailing = false;
    }
    await caller.computer.machine.pool.closeAll();
    const destroyError =
        world.telemetry
            .take()
            .find((record) => record.message.includes("final archive flush did not complete"))
            ?.message ?? "";

    expect({
        isFencedDestroyed,
        fencedErrors: fencedErrors.length,
        destroyError,
        hasCallerFile,
    }).toEqual({
        isFencedDestroyed: true,
        fencedErrors: 0,
        destroyError: `cannot destroy space '${source.space}': final archive flush did not complete`,
        hasCallerFile: true,
    });
});
