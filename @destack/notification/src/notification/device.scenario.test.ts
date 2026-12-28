import { expect, test } from "@destack/test";
import { eq } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { Role } from "@destack/access";
import { relationship } from "@destack/object";
import objectPackage from "@destack/object/package";
import { DeviceReplica } from "@destack/object/device";
import { notice, notification } from "../object/index.ts";
import { draft } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test.each(["connected", "away", "restarted"])(
    "replace a deleted notice in a device's inbox while %s",
    async (moment) => {
        // share a draft with bob, whose home follows the notice
        await using fixture = await TestNotification.open();
        const { scope } = fixture;
        const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: draft.reference(scope.spaceId, plan.id),
                role: Role.EDITOR,
                subject: fixture.subject("bob"),
            }),
        );
        await fixture.simulation.idle();

        // open bob's device on his home
        const { space, caller } = await fixture.home("bob");
        const objects = { notification, notice };
        const environment = fixture.simulation.environment("device");
        const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
            environment,
        });
        await DeviceReplica.migrate(database, space.id, objects);

        // read the inbox on the device, doing some work once it has it
        const read = async (work?: () => Promise<unknown>) => {
            const client = await DeviceReplica.open({
                environment,
                database,
                objects,
                scope: space.id,
                caller: caller.subject,
                remote: caller.connect(objectPackage, { scope: space.id }),
            });
            const stopping = new AbortController();
            const running = client.$run(stopping.signal);
            const inbox = client.notification.findMany({ with: { notice: true } });
            const live = inbox.subscribe();
            await fixture.wait(1);
            await work?.();
            await fixture.wait(1);
            const rows = await inbox;

            // stop the device, keeping its database
            await live.close();
            stopping.abort();
            await running.catch((error: unknown) => {
                if (error !== stopping.signal.reason) {
                    throw error;
                }
            });

            return rows.map((row) => row.notice?.id ?? null);
        };
        const stored = async () => (await fixture.noticesOf("bob")).map((row) => row.id);
        const [first] = await stored();
        const before = await read();

        // delete the notice at its space, which tells of the share again
        const remove = async () => {
            await fixture.space.database.transaction(
                async (transaction) =>
                    await transaction
                        .delete(notice.table)
                        .where(eq(notice.table.recipientId, fixture.subject("bob").id)),
            );
            await fixture.wait(1);
        };
        if (moment !== "connected") {
            await remove();
        }
        if (moment === "restarted") {
            await space.restart({});
        }
        const after = await read(moment === "connected" ? remove : undefined);
        const [second] = await stored();
        expect(first).not.toBe(second);
        expect([before, new Set(after)]).toEqual([[first], new Set([null, second])]);
    },
);
