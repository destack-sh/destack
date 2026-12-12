import { now } from "@destack/db";
import { Account } from "@destack/account/object";
import { Subject } from "@destack/sync";
import { Destination } from "@destack/message/object";
import { setting } from "@destack/setting/object";
import type { MethodCallOf, ObjectReconciliation, ResultOf } from "@destack/object";
import { type Identifier, nth, present, schema } from "@destack/schema";
import { Recipient, Routing, Settings } from "../message/index.ts";
import { InboxEntry } from "../notification/inbox.ts";
import { notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { summary } from "../object/summary.ts";
import { compose, createMessage, readMessageKey } from "./message.ts";
import type { NotificationServer } from "./server.ts";

/** Implement a home's notifications: deliver each occurrence to the destinations due. */
export function implementNotification(server: NotificationServer): typeof notification {
    return notification.implement({
        methods: { deliver: (context) => deliver(context, server) },
        controllers: [
            {
                name: "plan",
                // plan a home's notification of a notice as the notice changes, and again once it is stale or missing
                reads: [{ table: notice.table, fields: ["occurredAt"] }],
                for: { table: notice.table, column: "id" },
                reconcile: (reconciliation) =>
                    plan(schema.identifier("notice").parse(reconciliation.key), reconciliation),
            },
            // deliver a home's due notifications in one mutation, one home at a time
            { when: { deliveryAt: { lte: now } }, by: ["scope"], call: "deliver" },
        ],
    });
}

/** Plan the delivery of a notice's notification once it occurs again, creating it first. */
async function plan(
    noticeId: Identifier<"notice">,
    reconciliation: ObjectReconciliation<typeof notification>,
): Promise<void> {
    // read the notice, none once it left the home
    const view = reconciliation.database.snapshot();
    const occurred = await view.read(notice.table).findFirst({ where: { id: noticeId } });
    if (occurred === undefined) {
        return;
    }

    // plan only the notices of the person whose home the store serves
    const home = present(reconciliation.store.space, "the served space");
    const person = await Account.homeOwner(view, home);
    if (person === undefined || !Subject.same(occurred.recipient, person)) {
        return;
    }

    // leave out notices the person turned off, short of critical ones, which always reach them
    const placed = await view.read(setting.table).findMany({ where: Settings.where(person) });
    const isMuted = Settings.of(placed, person, occurred).isMuted(occurred);
    if (isMuted && occurred.interruption !== "critical") {
        return;
    }

    // create the notification, or plan the delivery of its new occurrence to every destination, recording which occurrence it planned
    const [state] = reconciliation.rows;
    const planned = { plannedAt: occurred.occurredAt, deliveryAt: reconciliation.now };
    if (state === undefined) {
        await reconciliation.mutate([
            notification.call("create", {
                ...notification.in(home),
                notice: notice.reference(occurred.scope, occurred.id),
                ...planned,
            }),
        ]);
    } else if (!new InboxEntry(state, occurred, reconciliation.now).isPlanned) {
        await reconciliation.mutate([
            notification.call("update", {
                ...notification.target(state),
                ...planned,
                delivered: [],
            }),
        ]);
    }
}

/** Deliver the last occurrence to each destination due now, deferring the others. */
async function deliver(
    context: MethodCallOf<typeof notification, "deliver">,
    server: NotificationServer,
): Promise<ResultOf<typeof notification, "deliver">> {
    // finish a delivery whose notice the home lost, as after a revoked share
    const row = context.target;
    const entry = await InboxEntry.read(context, row);
    if (entry === undefined) {
        return context.update({ deliveryAt: null });
    }
    // leave a newer occurrence to its planning, which starts its delivery afresh
    else if (!entry.isPlanned) {
        return row;
    }

    // decide each destination the occurrence has not reached, under the person's settings
    const recipient = await Recipient.read(context, entry.person);
    const settings = nth(await Settings.read(context, entry.person, [entry.notice]), 0);
    const routing = new Routing(entry, recipient, settings, {}, context.now);
    const decided = recipient.destinations
        .filter((to) => !row.delivered.includes(Destination.key(to)))
        .map((to) => ({ to, decision: routing.decide(to) }));

    // send what goes out now, sealed to the home's key
    const sends = decided.filter(({ decision }) => decision.action === "send");
    const key = sends.length === 0 ? undefined : await readMessageKey(context);
    const push = { notification: row.id, notice: entry.notice };
    const source = notification.reference(context.scope, row.id);
    for (const { to } of sends) {
        const content = compose(server, to, entry.notice.content, push, context.scope);
        await createMessage(context, present(key, "the home's message key"), to, content, source);
    }

    // join the one summary the summarized destinations wait for, as one schedule decides them
    const times = new Set(
        decided.flatMap(({ decision }) => (decision.action === "summarize" ? [decision.at] : [])),
    );
    if (times.size > 1) {
        throw new TypeError(
            `'${row.id}' has more than one summary time: '${[...times].join(", ")}'`,
        );
    }
    const [summarized] = times;
    if (summarized !== undefined) {
        await context.mutate(context.self, [
            summary.call("findOrCreate", { ...summary.in(context.scope), at: summarized }),
        ]);
    }

    // look again at the earliest deferral, and finish once no destination waits
    const deferred = decided.flatMap(({ decision }) =>
        decision.action === "defer" ? [decision.until] : [],
    );
    const settled = decided
        .filter(({ decision }) => decision.action !== "defer")
        .map(({ to }) => Destination.key(to));

    return context.update({
        delivered: [...row.delivered, ...settled],
        deliveryAt: deferred.length === 0 ? null : Math.min(...deferred),
        ...(summarized === undefined ? {} : { summaryAt: summarized }),
    });
}
