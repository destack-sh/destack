import { eq, Table } from "@destack/db";
import { accessRelationship, anyone, Relationship } from "@destack/access";
import { call, tag } from "@destack/object";
import { Identifier, nth } from "@destack/schema";
import type { Page } from "@destack/sync";
import { expect, test } from "@destack/test";
import { SpaceTransfer } from "../index.ts";
import { ids } from "../test/index.ts";
import { FOREVER, moveSpace, openMove } from "../test/transfer.ts";

test("move encrypted values without their text", async () => {
    // store a share link's secret and a call with a person's address in the space
    const { source, target, targetId } = await openMove();
    await source.serve();
    await source.simulation.idle();
    const id = Identifier.create("relationship", source.environment);
    const link = Relationship.encode({
        id,
        object: tag.reference(ids.space, tag.generateId(source.environment)),
        relation: "reader",
        subject: anyone.reference("*", "*"),
        createdAt: 0,
        expiresAt: null,
    });
    await source.database.transaction(async (transaction) => {
        const values = { ...Table.values(accessRelationship, link), linkSecret: "link-secret" };
        await transaction
            .insert(accessRelationship)
            .values(Table.completeRow(accessRelationship, values));
    });
    const kind = call.eventKind();
    const scopes = [ids.space] as const;
    const { events } = await (await source.space).events.query(kind, { scopes });
    const recorded = nth(events, 0);
    const { execution } = recorded.data;
    const addressed = {
        ...recorded,
        id: Identifier.create("call", source.environment),
        data: {
            ...recorded.data,
            execution: { ...execution, context: { ...execution.context, address: "192.0.2.1" } },
        },
    };
    await (await source.space).events.append(kind, [addressed]);

    // follow and capture the space's rows as a move sends them
    const moving = { space: ids.space, scope: ids.account, machine: source.machine.id, epoch: 1 };
    const { space } = await SpaceTransfer.of(
        await source.store(),
        moving,
        targetId,
        source.machine.schema,
    );
    const followed: Page[] = [];
    for await (const page of space.feed().subscribe(space.replica.queries, undefined, FOREVER)) {
        followed.push(page);
        if (page.complete) {
            break;
        }
    }
    const captured = await Array.fromAsync(space.feed().capture(space.replica.captured, FOREVER));
    const sent = JSON.stringify([followed, captured]);

    // move the space and read both values
    await moveSpace(source, target, targetId);
    const [moved] = await target.database
        .select({ secret: accessRelationship.linkSecret })
        .from(accessRelationship)
        .where(eq(accessRelationship.id, id));
    const read = await (await target.space).events.get(kind, { scopes, id: addressed.id });
    expect({
        isFollowed: followed.some((page) => page.changes.some(({ row }) => row["id"] === id)),
        isReadable: ["link-secret", "192.0.2.1"].some((value) => sent.includes(value)),
        secret: moved?.secret,
        address: read?.data.execution.context.address,
    }).toEqual({
        isFollowed: true,
        isReadable: false,
        secret: "link-secret",
        address: "192.0.2.1",
    });
});
