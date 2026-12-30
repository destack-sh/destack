import { ResourceId } from "@destack/resource";
import { eq, and } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { placement } from "@destack/account/object";
import { Identifier, Digest, schema } from "@destack/schema";
import { CallError } from "@destack/object";
import { UniverseOrigin } from "@destack/account/address";
import { ObjectCollection } from "@destack/object/client";
import { Scope } from "@destack/sync";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { principal } from "@destack/access";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { expect, refusal, test } from "@destack/test";
import machinePackage from "../package.ts";
import { OWNER_EMAIL, TestComputer } from "../computer/test/index.ts";
import { UNIVERSE_NODE } from "@destack/universe/test";
import { Recipient } from "@destack/identity";
import { eventSegment } from "@destack/event";
import { ProviderIndex, SpaceTransfer } from "../index.ts";
import { ids, insertInstallation, TestRuntime, runNotes, TestSpace } from "../test/index.ts";
import * as object from "@destack/installation/object";
import type { StackClient } from "@destack/installation/client";
import { TestWorld } from "../test/world.ts";

import {
    ABANDON_MILLISECONDS,
    DAY_MILLISECONDS,
    FOREVER,
    GRACE_MILLISECONDS,
    openMove,
    placementOf,
    placementRow,
    runMove,
    steppedUp,
    targeted,
    UNKNOWN_MACHINE,
} from "../test/transfer.ts";

test("authorize a move by step-up", async () => {
    // serve two spaces and enroll a peer computer through the relay
    const world = await TestWorld.open();
    const relay = await TestComputer.relay(world);
    const served = await TestComputer.serve(world, world.owner.account, "work", {
        relay: { kind: "url", url: relay.url },
    });
    const { computer, space } = served;
    const other = await computer.space(served.login.id, world.owner.account, "other");
    const peer = await TestComputer.open({ world, relay: { kind: "url", url: relay.url } });
    await peer.enroll(await peer.signIn(OWNER_EMAIL), world.owner.account);

    // challenge the token of an owner who has a factor but signed in without it
    await world.universe.elevate(world.owner);
    await world.simulation.run(world.simulation.clock.now() + TOKEN_LIFETIME_MILLISECONDS + 1_000);
    const { credential: user } = await computer.device.session(served.login.id);
    const challenge = await served.computer
        .stack(space, await user.token(installationPackage.id, { partition: space }))
        .transfer.create({
            spaceId: space,
            target: principal.machine.reference(Scope.universe.id, peer.machine.id),
        })
        .then(
            () => undefined,
            (error: unknown) => {
                const known = CallError.of(error);

                return known === undefined ? error : [known.code, known.data];
            },
        );

    // move the moving space to the peer as the owner, stepped up to a second factor
    const moving = await (
        await steppedUp(computer, space)
    ).transfer.create({
        spaceId: space,
        target: principal.machine.reference(Scope.universe.id, peer.machine.id),
    });
    expect([
        (await computer.device.locate(space)).placement.machine,
        await world.universe.storage.database
            .select({ target: placement.table.targetId })
            .from(placement.table)
            .where(eq(placement.table.spaceId, space)),
    ]).toEqual([computer.machine.id, [{ target: peer.machine.id }]]);

    // grant the peer tokens in the universe, the moving space and the other space it does not receive
    const issuer = UniverseOrigin.issuer(world.universe.origin);
    const grant = (binding: { readonly partition?: Identifier<"space"> }) =>
        peer.machine.identity
            .at(issuer, (request) => peer.device.environment.network.fetch(request))
            .token(installationPackage.id, binding);
    const unbound = await grant({});
    const bound = await grant({ partition: space });
    const elsewhere = await grant({ partition: other });

    // fence the moving space with the bound token alone, and refuse it once the peer's key is revoked
    const peerKeys = async () =>
        await computer.machine.database
            .select({ revokedAt: accountObject.key.table.revokedAt })
            .from(accountObject.key.table)
            .where(eq(accountObject.key.table.parentId, peer.machine.id));
    await computer.waitUntil(computer.machine.database, async () => {
        const keys = await peerKeys();

        return keys.length === 1 && keys.every((each) => each.revokedAt === null);
    });
    const fence = (spaceId: Identifier<"space">, token: string) =>
        served.computer.stack(spaceId, token).transfer.fence({
            spaceId,
            id: moving.id,
        });
    const outcomes = [
        await refusal(fence(space, unbound)),
        await refusal(fence(other, bound)),
        await refusal(fence(other, elsewhere)),
        await refusal(fence(space, bound)),
    ];
    await peer.connect(machinePackage).computer.revoke({
        deviceId: peer.device.id,
        id: peer.machine.id,
    });
    await computer.waitUntil(computer.machine.database, async () =>
        (await peerKeys()).every((each) => each.revokedAt !== null),
    );
    expect({
        challenge,
        moved: [moving.source.id, moving.target.id],
        outcomes,
        revoked: await refusal(fence(space, bound)),
    }).toEqual({
        challenge: [
            "UNAUTHORIZED",
            {
                permission: stackObject.transfer.permission("create"),
                scope: space,
                objectId: null,
                assurance: 2,
                maxAge: 900_000,
            },
        ],
        moved: [computer.machine.id, peer.machine.id],
        outcomes: [
            [
                "UNAUTHORIZED",
                "TOKEN_UNAUTHENTICATED",
                "universe tokens reach this machine bound to a partition",
            ],
            [
                "FORBIDDEN",
                "PARTITION_TOKEN_DENIED",
                "partition is forbidden: the universe token is bound to another partition",
            ],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `transfer '${moving.id}' not found`],
            "done",
        ],
        revoked: [
            "UNAUTHORIZED",
            "KEY_UNAUTHENTICATED",
            "authentication required: machine token key revoked",
        ],
    });
});

test("stop instances at the fence", async () => {
    // run an instance of the notes installation in the space
    await using space = await TestSpace.open();
    const release = await space.release(ids.package, "2026.9.0");
    const running = await runNotes(
        space.database,
        release,
        {
            source: { kind: "release", version: "2026.9.0" },
            version: await space.releaseRow(ids.package, "2026.9.0"),
        },
        space.owner.subject,
        space.machine.environment,
    );
    const runtime = new TestRuntime({
        scheduler: space.machine.environment.scheduler,
        earlier: [running],
        builds: await space.builds(),
    });

    // fence the moving space on the machine running it
    const moving = { space: ids.space, scope: ids.account, machine: space.machine.id, epoch: 1 };
    const transfer = await SpaceTransfer.of(
        await space.space,
        moving,
        UNKNOWN_MACHINE,
        space.machine.schema,
    );
    await transfer.fence(
        {
            providers: new ProviderIndex(space.machine.id, []),
            runtime,
            flush: async () => (await (await space.space).store()).events.flush(),
        },
        space.machine.clock.now(),
    );
    expect(runtime.stopped).toEqual([running]);
});

test("cancel a fenced transfer", async () => {
    // let the space's owner move it to the target, its machine stopped so the test acts for it
    const { source: fixture, target, targetId, universe } = await openMove();
    const { database } = fixture;
    await target.stop();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const created = await owner.transfer.create({
        spaceId: ids.space,
        id: Identifier.create("transfer", fixture.environment),
        target: principal.machine.reference(Scope.universe.id, targetId),
    });

    // let the target have the source fence once the source's replica shows the move, and stop as if its captures failed
    await database.log.waitUntil(
        async () => (await placementRow(database))?.targetId === targetId,
        FOREVER,
    );
    const moving = { spaceId: ids.space, id: created.id };
    await fixture
        .as(targetId)
        .client(installationPackage)
        .transfer.fence({
            ...moving,
        });

    // let the source follow the target's receipt, then conceal the transfer from its cancellation
    await fixture.simulation.idle();
    const cancel = (caller: StackClient) =>
        caller.transfer.cancel({
            ...moving,
        });
    const refused = await refusal(cancel(fixture.as(targetId).client(installationPackage)));

    // cancel as the owner
    await cancel(owner);

    // serve the space placed at the next epoch with no move
    const [placedAgain] = await universe
        .select({
            machine: placement.table.machineId,
            epoch: placement.table.epoch,
            target: placement.table.targetId,
        })
        .from(placement.table)
        .where(eq(placement.table.spaceId, ids.space));
    const [ended] = await database
        .select({
            completedAt: object.transfer.table.completedAt,
            outcome: object.transfer.table.outcome,
        })
        .from(object.transfer.table);
    const spaces = await database
        .select({ id: accountObject.space.table.id })
        .from(accountObject.space.table)
        .where(
            and(eq(accountObject.space.table.id, ids.space), accountObject.Space.primary.where()),
        );
    expect({
        refused,
        placement: placedAgain,
        outcome: [ended?.completedAt !== null, ended?.outcome],
        spaces,
        again: await refusal(cancel(owner)),
    }).toEqual({
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `transfer '${created.id}' not found`],
        placement: { machine: fixture.machine.id, epoch: 3, target: null },
        outcome: [true, "cancelled"],
        spaces: [{ id: ids.space }],
        again: [
            "PRECONDITION_FAILED",
            "TRANSFER_BLOCKED",
            `cannot cancel transfer '${created.id}': has ended`,
        ],
    });
});

test("move again after a cancel", async () => {
    // add an enabled installation on the space's machine and an empty target
    const { source, target, targetId, universe } = await openMove();
    const now = source.machine.clock.now();
    await insertInstallation(
        source.database,
        {
            id: ids.notes,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "release", version: "2026.9.0" },
            version: await source.releaseRow(ids.package, "2026.9.0"),
            installer: source.owner.subject,
        },
        now,
    );

    // serve the space on the source as its owner
    await source.serve();
    const owner = ObjectCollection.http(
        installationPackage,
        source.as(source.owner.subject).stepUp().endpoint(installationPackage),
        source.machine.environment,
    );

    // move the space, and cancel it after the target takes over
    const created = await owner.transfer.create({
        spaceId: ids.space,
        id: Identifier.create("transfer", source.machine.environment),
        target: principal.machine.reference(Scope.universe.id, targetId),
    });
    const paused = target.simulation.network.pause(targetId, UNIVERSE_NODE, (sent) =>
        sent.includes("/store/push"),
    );
    const cancelling = paused.waiting.then(async () => {
        // cancel as the owner before the target's first call to the universe, and let the target's machine see the placement no longer moves here
        await owner.transfer.cancel({
            spaceId: ids.space,
            id: created.id,
        });
        const seen = target.machine.directory.snapshot.database;
        await seen.log.waitUntil(
            async () => (await placementRow(seen))?.targetId === null,
            FOREVER,
        );
        paused.resume();
    });
    await targeted(target, targetId);
    const cancelled = await runMove(
        source,
        target,
        (placed) => placed?.machine === source.machine.id && placed.epoch === 3,
    );
    await cancelling;

    // read the installation as the owner on a store of the target, refused on the abandoned target
    const read = (space: TestSpace) =>
        ObjectCollection.http(
            installationPackage,
            space.as(source.owner.id).endpoint(installationPackage),
            source.machine.environment,
        ).installation.get({ scope: ids.space, id: ids.notes });

    // let the target machine destroy the cancelled move's copy once the space no longer moves there
    await target.simulation.until(
        async () => (await target.machine.listSpaces()).length === 0,
        ABANDON_MILLISECONDS,
    );
    const abandoned = await target.machine.listSpaces();

    // move the space afresh to the same target as the owner, and read the installation as the target serves it placed there
    await owner.transfer.create({
        spaceId: ids.space,
        id: Identifier.create("transfer", source.machine.environment),
        target: principal.machine.reference(Scope.universe.id, targetId),
    });
    await targeted(target, targetId);
    await target.serve();
    const moved = await runMove(source, target, (placed) => placed?.machine === targetId);
    const received = await target.database
        .select({
            sourceEpoch: object.transfer.table.sourceEpoch,
            outcome: object.transfer.table.outcome,
        })
        .from(object.transfer.table)
        .orderBy(object.transfer.table.sourceEpoch);
    const rollout = await read(await target.serve());
    expect({
        cancelled,
        abandoned,
        moved,
        placement: await placementOf(universe),
        transfers: received,
        installation: rollout.id,
    }).toEqual({
        cancelled: [],
        abandoned: [],
        moved: [],
        placement: { space: ids.space, scope: ids.account, machine: targetId, epoch: 4 },
        transfers: [
            { sourceEpoch: 1, outcome: "cancelled" },
            { sourceEpoch: 3, outcome: "succeeded" },
        ],
        installation: ids.notes,
    });
});

test("collect snapshot blobs", async () => {
    // serve the fixture's space on the machine that stores the snapshots of it
    const fixture = await TestSpace.open({});
    const { database } = fixture;
    const { blobs } = await fixture.space;
    const start = fixture.machine.clock.now();

    // put a blob a taken snapshot references, and a stray blob none references
    const put = async (content: string) => {
        const bytes = new TextEncoder().encode(content);
        const digest = await Digest.of(bytes, fixture.environment.crypto);
        await blobs.put([
            {
                digest,
                size: bytes.byteLength,
                open: async () =>
                    (async function* () {
                        yield bytes;
                    })(),
            },
        ]);

        return digest;
    };
    const [taken] = [await put("taken"), await put("stray")];
    const packsOf = async (digests: readonly Digest[]) =>
        (await blobs.placements(digests)).map((placed) => placed.pack);
    const segmentPacks = async () => {
        const segments = await database.select({ digest: eventSegment.digest }).from(eventSegment);

        return await packsOf(segments.map((segment) => segment.digest));
    };
    const takenPacks = await packsOf([taken]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(object.snapshot.table).values({
                id: schema
                    .identifier("snapshot")
                    .parse(object.snapshot.generateId(fixture.environment)),
                spaceId: ids.space,
                resourceId: ResourceId.parse("database-01996ab0-0000-7000-8000-0000000000f1"),
                recipient: (await Recipient.generate(fixture.environment)).key,
                digest: taken,
                takenAt: start,
                blobs: [taken],
                createdAt: start,
                updatedAt: start,
            }),
    );

    // collect the stray blob, then the snapshot's blob, each a grace after it lapses
    await fixture.simulation.jump(start + blobs.leaseMilliseconds + 1);
    await fixture.simulation.jump(fixture.simulation.clock.now() + GRACE_MILLISECONDS);
    const leased = await Array.fromAsync(blobs.storage.packs());
    const flushed = await segmentPacks();
    await fixture.simulation.jump(start + 2 * DAY_MILLISECONDS);
    await fixture.simulation.jump(fixture.simulation.clock.now() + GRACE_MILLISECONDS);
    const states = await database
        .select({ state: object.databaseState.table.state })
        .from(object.databaseState.table);
    const revisions = await database
        .select({ declarations: object.installationRevision.table.declarations })
        .from(object.installationRevision.table);
    const backups = await database.select().from(object.backup.table);
    const kept = await packsOf([
        ...states.map((each) => each.state),
        ...revisions.map((revision) => revision.declarations),
        ...backups.flatMap((backup) => backup.blobs),
    ]);
    expect({
        leased: leased.toSorted(),
        expired: (await Array.fromAsync(blobs.storage.packs())).toSorted(),
        snapshots: await database.select().from(object.snapshot.table),
    }).toEqual({
        leased: [...new Set([...takenPacks, ...kept, ...flushed])].toSorted(),
        expired: [...new Set([...kept, ...(await segmentPacks())])].toSorted(),
        snapshots: [],
    });
});
