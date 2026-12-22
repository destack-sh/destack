import { now, Row, Table } from "@destack/db";
import { type MethodCallOf, revision, type ResultOf } from "@destack/object";
import { present } from "@destack/schema";
import { Recipient } from "../message/recipient.ts";
import { Reminder, reminder } from "../object/reminder.ts";

/** Implement reminders: each due before its object starts, wherever the object moves. */
export function implementReminder(): typeof reminder {
    return reminder.implement({
        methods: { schedule },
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
    const times = present(type.timed, `the times of ${type.name}`);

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

    // leave a reminder that stays the same
    if (start === undefined && dueAt === due) {
        return target;
    }
    // set the next time alone
    else if (start === undefined) {
        return call.update({ dueAt });
    }
    // remind, and set the next time
    else {
        return call.update({ dueAt, date: start.date, remindedAt: call.now });
    }
}
