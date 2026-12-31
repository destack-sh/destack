import { Recipient } from "@destack/identity";
import { ResourceId } from "@destack/resource";
import { type Digest, schema, present } from "@destack/schema";
import { eventSegment } from "@destack/event";
import { Scope } from "@destack/sync";
import { principal } from "@destack/access";
import { ObjectCollection } from "@destack/object/client";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { fixtureBuild, ids, imageOf, TestSpace } from "../test/index.ts";

test("serve referenced blobs only", async () => {
    // enroll the target as a machine of the space's account and let the owner move the space there
    const fixture = await TestSpace.open();
    const now = fixture.machine.clock.now();
    const target = await fixture.universe.enroll(fixture.owner, ids.account, "http://target.test/");
    await fixture.serve();
    await fixture.simulation.idle();
    const owner = fixture.as(fixture.owner.subject).stepUp().endpoint(installationPackage);
    await ObjectCollection.http(
        installationPackage,
        owner,
        fixture.machine.environment,
    ).transfer.create({
        spaceId: ids.space,
        target: principal.machine.reference(Scope.universe.id, target.id),
    });

    // write a blob a snapshot of the space reads, and a stray no row references once its write's lease ends
    const { blobs } = await fixture.space;
    const write = (text: string) =>
        blobs.write(
            (async function* () {
                yield new TextEncoder().encode(text);
            })(),
        );
    const [taken, other] = [await write("taken"), await write("other")];
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(object.snapshot.table).values({
                id: schema
                    .identifier("snapshot")
                    .parse(object.snapshot.generateId(fixture.environment)),
                spaceId: ids.space,
                resourceId: ResourceId.parse("database-01996ab0-0000-7000-8000-0000000000f1"),
                recipient: (await Recipient.generate(fixture.environment)).key,
                digest: taken,
                takenAt: now,
                blobs: [taken],
                createdAt: now,
                updatedAt: now,
            }),
    );

    // list and read the snapshot's blob as the target, and refuse the other blob and another machine
    const read = async (caller: string, digest: Digest) => {
        const chunks: Uint8Array[] = [];
        for await (const blob of fixture.handoff(fixture.as(caller)).batch(ids.space, [digest])) {
            for await (const chunk of blob.body) {
                chunks.push(chunk);
            }
        }

        return new TextDecoder().decode(Buffer.concat(chunks));
    };
    await fixture.simulation.jump(
        fixture.simulation.clock.now() + (await fixture.space).blobs.leaseMilliseconds + 1,
    );
    const listed = await fixture.handoff(fixture.as(target.id)).blobs(ids.space);
    const states = await fixture.database
        .select({ state: object.databaseState.table.state })
        .from(object.databaseState.table);
    const revisions = await fixture.database
        .select({ declarations: object.installationRevision.table.declarations })
        .from(object.installationRevision.table);
    const segments = await fixture.database
        .select({ digest: eventSegment.digest })
        .from(eventSegment);
    const backups = await fixture.database
        .select({ snapshot: object.backup.table.snapshot, blobs: object.backup.table.blobs })
        .from(object.backup.table);
    const referenced = [
        ...backups.flatMap((each) => [
            present(each.snapshot, "the backup's snapshot"),
            ...each.blobs,
        ]),
        ...states.map((each) => each.state),
        ...revisions.map((revision) => revision.declarations),
        ...segments.map((segment) => segment.digest),
    ];
    expect([
        listed.toSorted(),
        await read(target.id, taken),
        await refusal(read(target.id, other)),
        await refusal(read(ids.machine, taken)),
    ]).toEqual([
        [...new Set([taken, ...referenced])].toSorted(),
        "taken",
        [
            "NOT_FOUND",
            "BLOB_NOT_FOUND",
            `blob '${other}' referenced by a row of '${ids.space}' not found`,
        ],
        [
            "NOT_FOUND",
            "TRANSFER_TO_CALLER_NOT_FOUND",
            "transfer of this space to a machine the caller acts for not found",
        ],
    ]);
});

test("list stored blobs", async () => {
    // ship notes' release in the machine's layer
    const { crypto } = testHost();
    const build = await fixtureBuild(ids.package, "2026.9.0", crypto);
    const image = await imageOf(build, crypto);

    // move the space with a snapshot row referencing the shipped image
    const fixture = await TestSpace.open({ builtins: [build] });
    const now = fixture.machine.clock.now();
    const target = await fixture.universe.enroll(fixture.owner, ids.account, "http://target.test/");
    await fixture.serve();
    await fixture.simulation.idle();
    const owner = fixture.as(fixture.owner.subject).stepUp().endpoint(installationPackage);
    await ObjectCollection.http(
        installationPackage,
        owner,
        fixture.machine.environment,
    ).transfer.create({
        spaceId: ids.space,
        target: principal.machine.reference(Scope.universe.id, target.id),
    });
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(object.snapshot.table).values({
                id: schema
                    .identifier("snapshot")
                    .parse(object.snapshot.generateId(fixture.environment)),
                spaceId: ids.space,
                resourceId: ResourceId.parse("database-01996ab0-0000-7000-8000-0000000000f2"),
                recipient: (await Recipient.generate(fixture.environment)).key,
                digest: image,
                takenAt: now,
                blobs: [image],
                createdAt: now,
                updatedAt: now,
            }),
    );

    // list the space's stored blobs to the target, without the release
    const handoff = fixture.handoff(fixture.as(target.id));
    const listed = await handoff.blobs(ids.space);
    const states = await fixture.database
        .select({ state: object.databaseState.table.state })
        .from(object.databaseState.table);
    const revisions = await fixture.database
        .select({ declarations: object.installationRevision.table.declarations })
        .from(object.installationRevision.table);
    const segments = await fixture.database
        .select({ digest: eventSegment.digest })
        .from(eventSegment);
    const referenced = [
        ...states.map((each) => each.state),
        ...revisions.map((revision) => revision.declarations),
        ...segments.map((segment) => segment.digest),
    ];

    expect(listed.toSorted()).toEqual(referenced.toSorted());
});
