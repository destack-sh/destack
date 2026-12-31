import { eq, and, TABLE } from "@destack/db";
import * as accountObject from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { placement, Identity, machine } from "@destack/account/object";
import { Identifier, present, nth, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { BucketError, MemoryBucket } from "@destack/bucket";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { principal } from "@destack/access";
import { expect, refusal, test } from "@destack/test";
import { MAIN_DATABASE } from "@destack/installation/declare";
import { JWS_ALGORITHMS, Jwks, Jwt } from "@destack/identity";
import { join } from "node:path";
import { ObjectDescription, tag } from "@destack/object";
import { ReleaseTypes, Space, SpaceDatabase, SpaceTransfer } from "../index.ts";
import { note } from "../test/schema.ts";
import { fixtureBuild, ids, insertState, TestSpace } from "../test/index.ts";
import * as object from "@destack/installation/object";

import {
    echo,
    moveSpace,
    names,
    installPeers,
    openComputers,
    openMove,
    placementOf,
    runMove,
    serving,
    steppedUp,
    targeted,
    UNKNOWN_MACHINE,
} from "../test/transfer.ts";

test("cancel a move of a cut-off computer", async () => {
    // store a file in another bucket of the source space and answer a first call
    const { world, relay, source, caller } = await openComputers();
    const { called, calling, call } = await installPeers(world, source, caller);
    const files = await source.computer.provision(source.space, {
        name: "files",
        spec: {},
        package: echo,
    });
    await (
        await (await source.computer.buckets(source.space)).open({ bucketId: files })
    ).put("notes/a.txt", "first");
    const first = await call("/first");

    // step up the owner before the cut, as the mailed code may take a minute
    const owner = await steppedUp(source.computer, source.space);

    // cut the source computer off the relay
    const { network } = world.simulation;
    network.partition(source.node, relay.computer.node);

    // move the space as its owner
    const target = caller.computer.machine.id;
    const stuck = await owner.transfer.create({
        spaceId: source.space,
        target: principal.machine.reference(Scope.universe.id, target),
    });
    const moving = (await source.computer.machine.space(source.space)).database;
    const whileCut = await call("/cut");

    // cancel the stuck move as the owner
    await owner.transfer.cancel({
        spaceId: source.space,
        id: stuck.id,
    });
    await serving(source, called.id);
    const [ended] = await moving
        .select({ outcome: stackObject.transfer.table.outcome })
        .from(stackObject.transfer.table)
        .where(eq(stackObject.transfer.table.id, stuck.id));

    // drop the caller's computer's replica of the cancelled move with the buckets it provisioned
    const replica = (await caller.computer.machine.space(source.space)).database;
    await caller.computer.waitUntil(
        replica,
        async () =>
            (
                await replica
                    .select({ scope: Scope.table.scope })
                    .from(Scope.table)
                    .where(eq(Scope.table.scope, source.space))
            ).length === 0,
    );

    // drop the bucket once the cancelled move's restore in flight fails
    const abandoned = async () =>
        (await caller.computer.buckets(source.space))
            .open({ bucketId: files })
            .then(() => "open")
            .catch((error: unknown) => (BucketError.is(error) ? error.reason : error));
    await caller.computer.waitUntil(
        replica,
        async () => (await abandoned()) === "BUCKET_NOT_FOUND",
    );

    // rejoin the source computer, waiting for its tunnel
    const opened = () =>
        world.telemetry
            .records()
            .filter(
                (record) =>
                    record.event === "destack.tunnel.opened" &&
                    record.attributes["destack.machine.id"] === source.computer.machine.id,
            ).length;
    const before = opened();
    network.heal(source.node, relay.computer.node);
    await world.simulation.until(async () => opened() > before);
    const cancelled = await call("/cancelled");
    expect({
        first,
        whileCut,
        ended,
        cancelled,
        reports: [...source.computer.captured(), ...source.failures, ...caller.failures],
    }).toEqual({
        first: [200, { path: "/first", caller: calling.id, scope: source.space }],
        whileCut: [
            503,
            {
                defined: true,
                code: "SERVICE_UNAVAILABLE",
                status: 503,
                message: "the machine is unavailable: disconnected",
                reason: "MACHINE_UNAVAILABLE",
                domain: "@destack/relay",
                retryAfter: 1000,
            },
        ],
        ended: { outcome: "cancelled" },
        cancelled: [200, { path: "/cancelled", caller: calling.id, scope: source.space }],
        reports: [],
    });
});

test("move a space between computers", async () => {
    // store a file in another bucket of the source space
    const { world, source, caller } = await openComputers();
    const { called, calling, call } = await installPeers(world, source, caller);
    const files = await source.computer.provision(source.space, {
        name: "files",
        spec: {},
        package: echo,
    });
    await (
        await (await source.computer.buckets(source.space)).open({ bucketId: files })
    ).put("notes/a.txt", "first");

    // move the space as its owner
    const universe = world.universe.storage.database;
    const target = caller.computer.machine.id;
    const owner = await steppedUp(source.computer, source.space);
    await owner.transfer.create({
        spaceId: source.space,
        target: principal.machine.reference(Scope.universe.id, target),
    });
    await source.computer.waitUntil(
        universe,
        async () =>
            (
                await universe
                    .select({ machine: placement.table.machineId })
                    .from(placement.table)
                    .where(eq(placement.table.spaceId, source.space))
            )[0]?.machine === target,
    );
    await serving(caller, called.id, 1, source.space);
    const moved = await call("/moved");

    // read the moved file on the caller's computer
    const stored = await (
        await (await caller.computer.buckets(source.space)).open({ bucketId: files })
    ).get("notes/a.txt");
    expect({
        moved,
        file: await stored?.text(),
        reports: [...source.computer.captured(), ...source.failures, ...caller.failures],
    }).toEqual({
        moved: [200, { path: "/moved", caller: calling.id, scope: source.space }],
        file: "first",
        reports: [],
    });

    // close the caller's computer with the moved bucket open, without a failure
    await caller.computer.close();
    expect(caller.computer.captured()).toEqual([]);
});

test("follow rows of more than one message through a relay", async () => {
    // store tags of 4 MB in the source space, which its first page has
    const { source, caller } = await openComputers();
    const { database } = await source.computer.machine.space(source.space);
    const { environment } = source.computer.machine;
    const titles = Array.from({ length: 1000 }, (_, index) => `${index} `.padEnd(2000, "ä"));
    const now = environment.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(tag.table).values(
                titles.map((name) => ({
                    id: tag.generateId(environment),
                    scope: source.space,
                    name,
                    createdAt: now,
                    updatedAt: now,
                })),
            ),
    );

    // follow them on the owner's other computer
    await using stack = new AsyncDisposableStack();
    const { device } = caller.computer;
    const client = await device.open(
        await device.session(caller.login.id),
        { space: source.space },
        { tag },
        stack,
    );
    const followed = await client.tag.findMany();
    expect(followed.map(({ name }) => name).toSorted()).toEqual(titles.toSorted());
});

test("move a space and back", async () => {
    // place the space on the fixture's managed machine, serving a build of its own
    const { source: sourceMachine, target, targetId, universe } = await openMove();
    const built = await sourceMachine.recordBuild(
        await fixtureBuild(ids.package, "2026.9.0", sourceMachine.environment.crypto),
    );
    const world = sourceMachine.environment;
    const sourceDatabases = join(sourceMachine.files, "databases");
    await sourceMachine.serve();

    // let the space's owner create a transfer to the target
    await sourceMachine
        .as(sourceMachine.owner.subject)
        .stepUp()
        .client(installationPackage)
        .transfer.create({
            spaceId: ids.space,
            id: Identifier.create("transfer", sourceMachine.machine.environment),
            target: principal.machine.reference(Scope.universe.id, targetId),
        });

    // receive it on the target
    await targeted(target, targetId);
    await target.serve();
    const refused = await runMove(
        sourceMachine,
        target,
        (placed) => placed?.machine === targetId,
        1,
    );
    expect(refused).toEqual([]);

    // let the source machine destroy the space it left: its database files and blobs
    await sourceMachine.simulation.idle();
    const removed = {
        isVolumeKept: (await sourceMachine.machine.listSpaces()).includes(ids.space),
        databases: await world.files.exists(join(sourceDatabases, ids.space)),
        blobs: await world.files.exists(join(sourceMachine.files, "blobs", ids.space)),
    };

    // read the space and its records on the target
    const kept = await target.database
        .select()
        .from(object.database.table)
        .orderBy(object.database.table.name);
    const record = nth(await target.database.select().from(object.transfer.table), 0);
    const [recorded] = await target.database
        .select({ image: object.build.table.image })
        .from(object.build.table)
        .where(eq(object.build.table.id, built.build));
    const image = present(recorded?.image, "the moved build's image");
    const spaces = await target.database
        .select({ id: accountObject.space.table.id })
        .from(accountObject.space.table)
        .where(
            and(eq(accountObject.space.table.id, ids.space), accountObject.Space.primary.where()),
        );
    const targetKeystore = (await target.space).keystore;
    const signed = await targetKeystore.sign(target.database, ids.space, {
        sub: ids.space,
    });
    expect({
        removed,
        placement: await placementOf(universe),
        completed: [record.completedAt !== null, record.sourceId, record.targetId],
        moved: await (await target.builds()).contains(image),
        kept: kept.map((entry) => [entry.name, entry.provider]),
        spaces,
        signer: (
            await Jwt.verify(
                signed,
                Jwks.local(
                    await Identity.keys(universe.snapshot(), ids.space, world.crypto),
                    world.crypto,
                ),
                { algorithms: JWS_ALGORITHMS, now: sourceMachine.machine.clock.now() },
                world.crypto,
            )
        ).claims.sub,
    }).toEqual({
        // remove the source's whole volume
        removed: { isVolumeKept: false, databases: false, blobs: false },
        placement: { space: ids.space, scope: ids.account, machine: targetId, epoch: 2 },
        completed: [true, sourceMachine.machine.id, targetId],
        // replicate the space's build into the target's build store
        moved: true,
        // store main in the target's storage
        kept: [["main", "space"]],
        spaces: [{ id: ids.space }],
        signer: ids.space,
    });

    // place it on its source at the epoch before, as older accounts do, and correct them
    const rewrite = async (machineId: string, epoch: number) => {
        await universe.commit(async (transaction) => {
            const { table } = accountObject.placement;
            const read = transaction.view().read(table);
            const before = present(
                await read.findFirst({ where: { space: { id: ids.space } } }),
                "the placement",
            );
            await transaction.write({
                table,
                before,
                after: {
                    ...before,
                    machine: principal.machine.reference(Scope.universe.id, machineId),
                    epoch,
                },
            });
        });
        await target.simulation.idle();
    };
    await rewrite(sourceMachine.machine.id, 1);
    const isRetained = (await target.machine.listSpaces()).includes(ids.space);
    await rewrite(targetId, 2);
    expect(isRetained).toBe(true);

    // move the space back to its source and to the target again, each having destroyed its copy once the space left it
    const sourceId = sourceMachine.machine.id;
    await moveSpace(target, sourceMachine, sourceId);
    await moveSpace(sourceMachine, target, targetId);
    const transfers = await target.database
        .select({
            sourceId: object.transfer.table.sourceId,
            sourceEpoch: object.transfer.table.sourceEpoch,
            outcome: object.transfer.table.outcome,
        })
        .from(object.transfer.table)
        .orderBy(object.transfer.table.sourceEpoch);
    expect({ placement: await placementOf(universe), transfers }).toEqual({
        placement: { space: ids.space, scope: ids.account, machine: targetId, epoch: 4 },
        transfers: [
            { sourceId, sourceEpoch: 1, outcome: "succeeded" },
            { sourceId: targetId, sourceEpoch: 2, outcome: "succeeded" },
            { sourceId, sourceEpoch: 3, outcome: "succeeded" },
        ],
    });
});

test("release sockets after a move", async () => {
    // connect the source machine to the space's stack over a socket it accepts
    const { source, target, targetId } = await openMove();
    await source.serve();
    const connection = await source.machine.connection(installationPackage, ids.space);
    await connection.list(object.installation, {});

    // move the space to the target, then close the source's socket to it
    await moveSpace(source, target, targetId);
    connection.close("the space moved");
    await source.simulation.idle();

    // refuse nothing at the close
    expect(source.takeRefusals()).toEqual([]);
});

test("refuse unauthorized transfers", async () => {
    // replicate one machine of another account next to the fixture's managed machine
    const fixture = await TestSpace.open();
    const foreign = schema
        .identifier("machine")
        .parse("machine-01996ab0-0000-7000-8000-00000000000c");
    const other = schema
        .identifier("account")
        .parse("account-01996ab0-0000-7000-8000-00000000000d");
    const now = fixture.machine.clock.now();
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(machine.table).values({
                id: foreign,
                scope: other,
                name: "foreign",
                kind: "self",
                platform: "macOS",
                architecture: "arm64",
                model: "Mac14,2",
                createdAt: now,
                updatedAt: now,
            }),
    );
    await fixture.serve();

    // refuse each transfer with its reason
    const owner = fixture.as(fixture.owner.subject);
    const refused = (target: Identifier<"machine">, isAuthenticatedNow: boolean) =>
        refusal(
            (isAuthenticatedNow ? owner.stepUp() : owner)
                .client(installationPackage)
                .transfer.create({
                    spaceId: ids.space,
                    id: Identifier.create("transfer", fixture.environment),
                    target: principal.machine.reference(Scope.universe.id, target),
                }),
        );
    expect([
        await refused(UNKNOWN_MACHINE, false),
        await refused(UNKNOWN_MACHINE, true),
        await refused(foreign, true),
    ]).toEqual([
        [
            "UNAUTHORIZED",
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
        [
            "BAD_REQUEST",
            "MACHINE_INVALID",
            `machine '${UNKNOWN_MACHINE}' is invalid: not a standing machine of the space's account or one hosting it`,
        ],
        [
            "BAD_REQUEST",
            "MACHINE_INVALID",
            `machine '${foreign}' is invalid: not a standing machine of the space's account or one hosting it`,
        ],
    ]);
});

test("move a space's tables", async () => {
    // plan the move from the fixture's store, before main applies any package's tables
    await using fixture = await TestSpace.open();
    const { database } = fixture;
    const moving = { space: ids.space, scope: ids.account, machine: fixture.machine.id, epoch: 1 };
    const { schema: spaceSchema } = fixture.machine;
    const steps = await SpaceTransfer.of(
        await fixture.store(),
        moving,
        UNKNOWN_MACHINE,
        spaceSchema,
    );

    // move the transfer table first and each other scoped table once
    const first = steps.space.tables.map((table) => table[TABLE].sqlName);
    const scoped = database.tables
        .filter((table) => table[TABLE].columns["scope"] !== undefined)
        .map((table) => table[TABLE].sqlName);
    expect({
        first: first[0],
        isMovedOnce: new Set(first).size === first.length,
        unscoped: first.filter((name) => !scoped.includes(name)),
        left: scoped.filter((name) => !first.includes(name)).toSorted(),
    }).toEqual({
        first: "destack__installation__transfer",
        isMovedOnce: true,
        unscoped: [],
        left: [
            "destack__access__grant",
            "destack__account__account",
            "destack__account__agent",
            "destack__account__assignment",
            "destack__account__client",
            "destack__account__group",
            "destack__account__hostname",
            "destack__account__key",
            "destack__account__machine",
            "destack__account__organization",
            "destack__account__placement",
            "destack__account__space",
            "destack__account__space_session",
            "destack__account__user",
            "destack__connection__connection",
            "destack__connection__integration",
            "destack__finance__product",
            "destack__finance__product_feature",
            "destack__finance__quota",
            "destack__finance__seller",
            "destack__finance__subscription",
            "destack__finance__subscription_item",
            "destack__installation__restore",
            "destack__installation__snapshot",
            "destack__installation__usage",
            "destack__object__call",
            "destack__object__claim",
            "destack__object__replica_caller",
            "destack__object__replica_request",
            "destack__object__settlement",
            "destack__object__shape_follower",
            "destack__registry__package",
            "destack__sync__replica",
            "destack__sync__replica_gap",
            "destack__sync__replica_key",
            "destack__sync__replica_page",
            "destack__sync__replica_position",
            "destack__sync__replica_result",
            "destack__sync__replica_scope",
            "destack__sync__replica_subscription",
            "destack__sync__subscription",
        ],
    });

    // apply an installed package's notes to the space's provisioned main database
    const notes = ReleaseTypes.parse({
        packageId: ids.package,
        protocols: [],
        types: [ObjectDescription.of(note)],
    });
    const digest = await (await fixture.space).blobs.writeJson(notes);
    const main = and(
        eq(object.database.table.scope, ids.space),
        eq(object.database.table.name, MAIN_DATABASE),
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(object.database.table)
                .set({ provider: "space", reference: "space" })
                .where(main),
    );
    const [mainRow] = await database.select().from(object.database.table).where(main);
    const provisioned = present(mainRow, "the main database");
    await database.transaction(
        async (transaction) => await transaction.delete(object.databaseState.table),
    );
    await insertState(database, provisioned, digest, "applied", fixture.simulation.clock.now());

    // plan the move with the notes and the space's tables
    const states = (await SpaceTransfer.main(await fixture.space, ids.space))?.states;
    const moved = names(
        await SpaceTransfer.of(await fixture.space, moving, UNKNOWN_MACHINE, spaceSchema, states),
    );
    const own = names(
        await SpaceTransfer.of(await fixture.space, moving, UNKNOWN_MACHINE, spaceSchema, []),
    );

    // plan the move with a package implementing a protocol whose tables the space replicates
    const implementing = { ...notes, protocols: [accountPackage.id] };
    const replicas = spaceSchema
        .describe(implementing)
        .tables.sqlite.filter((state) => state.isReplicated);
    const replicated = names(
        await SpaceTransfer.of(await fixture.space, moving, UNKNOWN_MACHINE, spaceSchema, [
            implementing,
        ]),
    );

    // read only the applied states while the main database waits to apply its desired ones
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(object.databaseState.table)
                .set({ status: "pending" })
                .where(eq(object.databaseState.table.state, digest)),
    );
    const waiting = (await SpaceTransfer.main(await fixture.space, ids.space))?.states;
    const pending = names(
        await SpaceTransfer.of(await fixture.space, moving, UNKNOWN_MACHINE, spaceSchema),
    );

    // expect the space's tables before the notes
    expect({
        states,
        moved,
        hasReplicas: replicas.length > 0,
        replicated,
        waiting,
        pending,
    }).toEqual({
        states: [notes],
        moved: [...own, "example__notes__note"],
        hasReplicas: true,
        replicated: [...own, "example__notes__note"],
        waiting: [],
        pending: own,
    });
});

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
    const { world, source } = await openComputers({
        buckets: {
            source: (opened) => {
                sourceBucket = new MemoryBucket(opened.simulation.environment("bucket-source"));

                return sourceBucket;
            },
        },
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
    const { world, source, caller } = await openComputers({
        buckets: {
            source: (opened) => {
                sourceBucket = new MemoryBucket(opened.simulation.environment("bucket-source"));

                return sourceBucket;
            },
        },
    });
    await caller.computer.machine.pool.closeAll();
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
