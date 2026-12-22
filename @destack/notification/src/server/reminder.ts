import { now, Row, TABLE, Table } from "@destack/db";
import { type MethodCallOf, revision, type ResultOf } from "@destack/object";
import { schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { Recipient } from "../message/recipient.ts";
import { Reminder, reminder, REMINDER_PAGE } from "../object/reminder.ts";

/** Implement reminders: each due before its object starts, wherever the object moves. */
export function implementReminder(): typeof reminder {
    return reminder.implement({
        methods: { schedule, cover, spread },
        controllers: [
            // remind once due
            { name: "remind", when: { dueAt: { lte: now } }, call: "schedule" },
            {
                name: "schedule",
                // follow changes of the object
                reads: [
                    {
                        table: revision.table,
                        fields: ["changes"],
                        path: [
                            {
                                table: reminder.table,
                                cardinality: "many",
                                on: { kind: "key", column: "parentId", parent: "parentId" },
                            },
                        ],
                    },
                ],
                reconcile: async ({ rows, mutate }) => {
                    await mutate(
                        rows.map((row) => reminder.call("schedule", reminder.target(row))),
                    );

                    // extend each reminder without a start of its own to the objects in its parent
                    for (const row of rows.filter((each) => each.source === null)) {
                        let after: string | undefined;
                        do {
                            const [result] = await mutate([
                                reminder.call("spread", {
                                    ...reminder.target(row),
                                    ...(after === undefined ? {} : { after }),
                                }),
                            ]);
                            after = result.after;
                        } while (after !== undefined);
                    }
                },
            },
            {
                name: "cover",
                // extend the reminders of the parent to each new or moved object
                reads: [
                    {
                        table: revision.table,
                        fields: ["changes"],
                        on: { parentId: "parentId" },
                    },
                ],
                by: ["parent"],
                for: { table: revision.table, column: "parentId" },
                reconcile: async ({ key, database, store, mutate }) => {
                    // find the changed object
                    const session = await database
                        .snapshot()
                        .read(revision.table)
                        .findFirst({ where: { parent: { id: key } } });
                    if (session === undefined) {
                        return;
                    }

                    // extend the reminders to an object with times in a parent
                    const type = store.requireType(session.parent);
                    if (type.timed === undefined || type.parent === undefined) {
                        return;
                    }
                    const object = type.reference(session.scope, key);
                    await mutate([
                        reminder.call("cover", { ...reminder.in(session.scope), object }),
                    ]);
                },
            },
        ],
    });
}

/** Remind of the start that came due, and find the next. */
async function schedule(
    call: MethodCallOf<typeof reminder, "schedule">,
): Promise<ResultOf<typeof reminder, "schedule">> {
    // read the object, none once it left
    const { target } = call;
    const type = call.requireType(target.parent);
    const found = await call.read(type.table).findFirst({ where: { id: target.parent.id } });
    const row = found === undefined ? undefined : Table.json(type.table, Row.parse(found));

    // leave a reminder of the objects in its parent, which have the starts
    const times = type.timed;
    if (times === undefined) {
        return target;
    }

    // find the start that came due, absent once the object moved later, and the next one
    const { timeZone } = await Recipient.profile(call, target.owner);
    const { before, dueAt: due } = target;
    const isOpen =
        row !== undefined &&
        type.lifecycle.phase(row, call.now) === "live" &&
        !type.isFinished(row);
    const start =
        isOpen && due !== null && due <= call.now
            ? Reminder.due(times, row, before, due, { now: call.now, timeZone })
            : undefined;
    const next = isOpen
        ? Reminder.next(times, row, before, { now: call.now + 1, timeZone })
        : undefined;
    const dueAt = next?.dueAt ?? null;

    // leave the start to the reminders the person set on the object itself
    const isReplaced =
        start !== undefined &&
        target.source !== null &&
        (
            await call.read(reminder).findMany({
                where: {
                    parent: target.parent,
                    owner: { id: target.owner.id },
                    source: { isNull: true },
                },
            })
        ).length > 0;

    // leave a reminder that stays the same
    if (start === undefined && dueAt === due) {
        return target;
    }
    // set the next time alone
    else if (start === undefined || isReplaced) {
        return call.update({ dueAt });
    }
    // remind, and set the next time
    else {
        return call.update({ dueAt, date: start.date, remindedAt: call.now });
    }
}

/** Extend the reminders of a changed object's parent to it, and drop those of a parent it left. */
async function cover(
    call: MethodCallOf<typeof reminder, "cover">,
): Promise<ResultOf<typeof reminder, "cover">> {
    // read the changed object, none once it is gone
    const reference = { ...call.input.object, scope: call.scope };
    const type = call.requireType(reference);
    const row = await call.read(type.table).findFirst({ where: { id: reference.id } });
    if (row === undefined) {
        return {};
    }

    // read the reminders set on its parent
    const table = type.table[TABLE];
    const host = type.parentReference(table.encode(table.row(Row.parse(row))));
    const sources =
        host === undefined
            ? []
            : await call
                  .read(reminder)
                  .findMany({ where: { parent: host, source: { isNull: true } } });

    // drop those of a parent the object left, then add the missing ones
    const extended = await call.read(reminder).findMany({
        where: { parent: reference, source: { isNotNull: true } },
    });
    const left = extended.filter((each) => !sources.some(({ id }) => id === each.source?.id));
    await call.mutate(call.self, [
        ...left.map((each) => reminder.call("delete", reminder.target(each))),
        ...sources.flatMap((source) => extend(source, reference, extended)),
    ]);

    return {};
}

/** Extend a reminder to a page of the objects in its parent, none for a parent with a start. */
async function spread(
    call: MethodCallOf<typeof reminder, "spread">,
): Promise<ResultOf<typeof reminder, "spread">> {
    // find the types with times in the parent
    const { target } = call;
    const host = call.requireType(target.parent);
    const types = call.objects.filter(
        (type) => type.timed !== undefined && host.same(type.parent?.object),
    );
    if (host.timed !== undefined || types.length === 0) {
        return {};
    }

    // read a page of their objects across the types
    const pages = await Promise.all(
        types.map(async (type) => {
            const rows = await call.read(type.table).findMany({
                where: {
                    parent: { id: target.parent.id },
                    ...(call.input.after === undefined ? {} : { id: { gt: call.input.after } }),
                },
                orderBy: { id: "asc" },
                limit: REMINDER_PAGE,
            });

            return rows.map(({ id }) => type.reference(call.scope, schema.string().parse(id)));
        }),
    );
    const found = pages.flat().toSorted((one, other) => (one.id < other.id ? -1 : 1));
    const page = found.slice(0, REMINDER_PAGE);

    // add the missing reminders
    const extended = await call.read(reminder).findMany({
        where: { source: { id: target.id }, parent: { id: { in: page.map(({ id }) => id) } } },
    });
    await call.mutate(
        call.self,
        page.flatMap((reference) => extend(target, reference, extended)),
    );
    const last = page.at(-1);

    return page.length < REMINDER_PAGE || last === undefined ? {} : { after: last.id };
}

/** Write the calls extending a reminder to an object, none where it is extended already. */
function extend(source: Reminder, parent: ObjectReference, extended: readonly Reminder[]) {
    const { before, owner } = source;
    const existing = extended.find(
        (each) => each.source?.id === source.id && each.parent.id === parent.id,
    );

    // add it, or follow how long before the source reminds
    if (existing === undefined) {
        const reference = reminder.reference(source.scope, source.id);

        return [reminder.call("extend", { parent, owner, before, source: reference })];
    } else if (existing.before !== before) {
        return [reminder.call("update", { ...reminder.target(existing), before })];
    } else {
        return [];
    }
}
