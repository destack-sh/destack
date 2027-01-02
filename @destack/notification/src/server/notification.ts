import { principal } from "@destack/access";
import { now } from "@destack/db";
import { Account, devicePlace } from "@destack/account/object";
import { Subject } from "@destack/sync";
import { Destination } from "@destack/message/object";
import { setting } from "@destack/setting/object";
import {
    availability,
    type MethodCallOf,
    type ObjectReconciliation,
    type ObjectServer,
    type ResultOf,
    presence,
    Place,
} from "@destack/object";
import { Duration, type Identifier, nth, present, schema } from "@destack/schema";
import { Recipient, Settings } from "../message/index.ts";
import { Banner } from "../notification/banner.ts";
import { InboxEntry } from "../notification/inbox.ts";
import { notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { summary } from "../object/summary.ts";
import { NotificationMail } from "./mail.ts";
import { createMessage } from "./message.ts";
import type { NotificationServer } from "./server.ts";

/** Serve a home's notifications: deliver each occurrence to the destinations due. */
export function notificationServer(server: NotificationServer): ObjectServer<typeof notification> {
    return {
        methods: {
            deliver: {
                prepare: async (context) => {
                    // read the presences from memory, before the transaction
                    const call = presence.call("list", presence.in(context.scope));
                    const { items } = await context.query(context.self, call);

                    // list the devices in use, reading only the home's own person
                    const account = Account.ofHome(context.scope);
                    const active = items
                        .filter(({ status }) => status !== "idle")
                        .filter(
                            (row) =>
                                principal.user.is(row.principal) &&
                                Account.personal(row.principal.id) === account,
                        )
                        .map(({ place }) => devicePlace.read([Place.of(place)]))
                        .filter((client) => client !== undefined);

                    return { active };
                },
                handle: (context) => deliver(context, server),
            },
        },
        controllers: [
            {
                name: "plan",
                // plan a home's notification of a notice as the notice changes, and again once it is stale or missing
                reads: [{ table: notice.table, fields: ["occurredAt"] }],
                for: { table: notice.table, column: "id" },
                reconcile: (reconciliation) =>
                    plan(schema.identifier("notice").parse(reconciliation.key), reconciliation),
            },
            {
                name: "resume",
                // decide a home's waiting deliveries again once its person changes their status
                by: ["scope"],
                reads: [
                    {
                        table: availability.table,
                        fields: ["kind", "until"],
                        on: { scope: "scope" },
                    },
                ],
                reconcile: (reconciliation) => resume(reconciliation),
            },
            // deliver a home's due notifications in one mutation, one home at a time
            { when: { deliveryAt: { lte: now } }, by: ["scope"], call: "deliver" },
        ],
    };
}

/** Plan the delivery of a notice's notification once it occurs again, creating it first. */
async function plan(
    noticeId: Identifier<"notice">,
    reconciliation: ObjectReconciliation<typeof notification>,
): Promise<void> {
    // read the notice, none once it left the home or expired
    const view = reconciliation.database.snapshot();
    const occurred = await view.read(notice.table).findFirst({ where: { id: noticeId } });
    if (
        occurred === undefined ||
        notice.lifecycle.phase(occurred, reconciliation.now) === "expired"
    ) {
        return;
    }

    // plan only the notices of the person whose home the store serves
    const home = present(reconciliation.store.space, "the served space");
    const person = await Account.homeOwner(view, home);
    if (person === undefined || !Subject.same(occurred.recipient, person)) {
        return;
    }

    // skip turned-off notices, except critical ones
    const placed = await view.read(setting.table).findMany({ where: Settings.where(person) });
    const isOff = Settings.of(placed, person, occurred).mode(occurred) === "off";
    if (isOff && occurred.interruption !== "critical") {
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
    } else if (state.plannedAt < occurred.occurredAt) {
        await reconciliation.mutate([
            notification.call("update", {
                ...notification.target(state),
                ...planned,
                delivered: [],
            }),
        ]);
    }
}

/** Decide a home's waiting deliveries again that were decided before its person's status. */
async function resume(reconciliation: ObjectReconciliation<typeof notification>): Promise<void> {
    // read the status of the home's person
    const view = reconciliation.database.snapshot();
    const { store, now: at, rows } = reconciliation;
    const person = await Account.homeOwner(view, present(store.space, "the served space"));
    const chosen =
        person === undefined
            ? undefined
            : await view
                  .read(availability.table)
                  .findFirst({ where: { owner: { id: person.id } } });
    if (chosen === undefined) {
        return;
    }

    // leave those decided since, which wait for another reason such as a snooze
    const waiting = rows.filter(
        ({ deliveryAt, updatedAt }) =>
            deliveryAt !== null && deliveryAt > at && updatedAt < chosen.updatedAt,
    );
    await reconciliation.mutate(
        waiting.map((row) =>
            notification.call("update", { ...notification.target(row), deliveryAt: at }),
        ),
    );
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
    const { active } = context.prepared;
    const decided = { entry, settings, active, now: context.now };
    const routes = recipient.destinations
        .filter((to) => !row.delivered.includes(Destination.key(to)))
        .map((to) => ({ to, decision: recipient.decide(to, decided) }));

    // send what goes out now
    const sends = routes.filter(({ decision }) => decision.action === "send");
    const source = notification.reference(context.scope, row.id);
    const banner = Banner.of(row, entry.notice);
    const isMailed = sends.some(({ to }) => to.channel === "email");
    const mail = isMailed ? await NotificationMail.open(context, recipient, server) : undefined;
    const contents = {
        // write the content of each channel
        desktop: undefined,
        email: await mail?.write(banner, entry.notice),
        push: Banner.push(banner, Duration.seconds(server.pushTtl)),
    };
    for (const { to } of sends) {
        await createMessage(context, to, contents[to.channel], source);
    }

    // join the one summary the summarized destinations wait for, as one schedule decides them
    const times = new Set(
        routes.flatMap(({ decision }) => (decision.action === "summarize" ? [decision.at] : [])),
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
    const deferred = routes.flatMap(({ decision }) =>
        decision.action === "defer" ? [decision.until] : [],
    );
    const settled = routes
        .filter(({ decision }) => decision.action !== "defer")
        .map(({ to }) => Destination.key(to));

    return context.update({
        delivered: [...row.delivered, ...settled],
        deliveryAt: deferred.length === 0 ? null : Math.min(...deferred),
        ...(summarized === undefined ? {} : { summaryAt: summarized }),
    });
}
