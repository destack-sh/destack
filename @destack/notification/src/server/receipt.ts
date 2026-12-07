import type { ObjectReference } from "@destack/sync";
import { present, schema } from "@destack/schema";
import type { MethodContext } from "@destack/object";
import { notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { receipt } from "../object/receipt.ts";

/** Implement receipts: one per person and object, reading the object's notifications. */
export function implementReceipt(): typeof receipt {
    return receipt.implement({
        methods: {
            create: async (context, next) => {
                // move an existing mark to now, or mark the object read
                const { object } = context.input;
                const [existing] = await context.read(receipt).findMany({
                    where: { object, owner: { id: context.caller.subject.id } },
                });
                const marked =
                    existing === undefined
                        ? await next()
                        : (
                              await context.mutate(context.caller, [
                                  receipt.call("update", receipt.target(existing)),
                              ])
                          )[0];

                // read the notifications of the object's notices the person has not read
                await readNotifications(context, object);

                return marked;
            },
        },
    });
}

/** Mark the home's notifications of an object's notices read now. */
async function readNotifications(context: MethodContext, object: ObjectReference): Promise<void> {
    // find the object's notices in the home
    const { packageId, type, id } = object;
    const notices = await context.read(notice).findMany({
        where: {
            scope: schema.identifier("space").parse(object.scope),
            parent: { packageId, type, id },
        },
    });
    if (notices.length === 0) {
        return;
    }

    // find their notifications, unread since the last occurrence
    const occurred = new Map(notices.map((row) => [row.id, row.occurredAt]));
    const rows = await context.read(notification).findMany({
        where: { notice: { id: { in: [...occurred.keys()] } } },
    });
    const unread = rows.filter(
        (row) =>
            row.readAt === null || row.readAt < present(occurred.get(row.notice.id), "its notice"),
    );
    if (unread.length === 0) {
        return;
    }

    // mark them read in one call
    await context.mutate(context.caller, [
        notification.call("readMany", {
            ...notification.in(context.scope),
            items: unread.map((row) => ({
                id: row.id,
                revision: row.revision,
                readAt: context.now,
            })),
        }),
    ]);
}
