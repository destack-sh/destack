import { now } from "@destack/db";
import { argument, type Localization, t } from "@destack/locale";
import type { MethodCallOf, ObjectServer, ResultOf } from "@destack/object";
import { nth, TimeZone } from "@destack/schema";
import { Recipient, Routing, Settings } from "../message/index.ts";
import { NotificationContent } from "../notification/content.ts";
import { Inbox, InboxGroup } from "../notification/inbox.ts";
import { notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { summary } from "../object/summary.ts";
import { compose, createMessage } from "./message.ts";
import type { NotificationServer } from "./server.ts";

/** Serve a home's scheduled summaries: send each once due. */
export function summaryServer(server: NotificationServer): ObjectServer<typeof summary> {
    return {
        methods: {
            findOrCreate: async (context, next) => {
                // answer the summary scheduled at the time, or schedule it
                const [known] = await context
                    .read(summary)
                    .findMany({ where: { at: context.input.at } });

                return known ?? next();
            },
            send: (context) => send(context, server),
        },
        controllers: [
            // send each summary once its time comes
            { when: { sentAt: { isNull: true }, at: { lte: now } }, call: "send" },
        ],
    };
}

/** Send a scheduled summary to each summary destination, once. */
async function send(
    context: MethodCallOf<typeof summary, "send">,
    server: NotificationServer,
): Promise<ResultOf<typeof summary, "send">> {
    // read the notifications waiting for the summary, with their notices and their objects' receipts
    const { at } = context.target;
    const rows = await context
        .read({ notification, notice })
        .notification.findMany({ where: { summaryAt: at }, with: { notice: true } });
    const occurrences = rows.flatMap((row) => (row.notice === null ? [] : [row.notice]));
    const receipts = await Inbox.receipts(context, occurrences);
    const { entries } = new Inbox(rows, receipts, context.now);
    const [lead] = entries;
    if (lead === undefined) {
        await context.mutate(context.self, [release(context.scope, at)]);

        return context.update({ sentAt: context.now });
    }

    // read where the person receives notifications, and each entry's settings
    const { person } = lead;
    const recipient = await Recipient.read(context, person);
    const settings = await Settings.read(
        context,
        person,
        entries.map((entry) => entry.notice),
    );

    // send each destination the entries it takes in the summary, in the person's language
    const locale = await server.localization(context, [import.meta.destack.package.id], recipient);
    const options = { summaryAt: at };
    const routings = entries.map(
        (entry, index) => new Routing(entry, recipient, nth(settings, index), options, context.now),
    );
    const decided = recipient.destinations.map((to) => ({
        to,
        decisions: routings.map((routing) => routing.decide(to)),
    }));
    for (const { to, decisions } of decided) {
        // send the entries the destination takes, for the latest of them
        const included = entries.filter((_entry, index) => nth(decisions, index).action === "send");
        const [latest] = included;
        if (latest !== undefined) {
            const content = new NotificationContent({
                object: undefined,
                title: locale.render(t.context("title")`Scheduled summary`),
                body: InboxGroup.list(included)
                    .map((line) => describe(line, locale))
                    .join("\n"),
            });
            const composed = compose(server, to, content, undefined, context.scope);
            const source = notification.reference(context.scope, latest.notification.id);
            await createMessage(context, to, composed, source);
        }
    }

    // schedule a snoozed entry for the summary after its snooze, and release the rest
    const next = entries.flatMap((entry, index) => {
        // read the latest time a destination defers the entry to
        const deferred = decided.flatMap(({ decisions }) => {
            const decision = nth(decisions, index);

            return decision.action === "defer" ? [decision.until] : [];
        });
        if (deferred.length === 0) {
            return [];
        }

        // join the first summary after the latest deferral
        const after = Math.max(...deferred);
        const nextAt = TimeZone.next(recipient.timeZone, nth(settings, index).summaryTimes, after);

        return [
            summary.call("findOrCreate", { ...summary.in(context.scope), at: nextAt }),
            notification.call("update", {
                ...notification.target(entry.notification),
                summaryAt: nextAt,
            }),
        ];
    });
    await context.mutate(context.self, [...next, release(context.scope, at)]);

    return context.update({ sentAt: context.now });
}

/** Describe a line of the inbox: its strongest notification, and how many more it has. */
function describe({ first, entries }: InboxGroup, locale: Localization): string {
    const line = NotificationContent.of(first.notice).line();
    const more = entries.length - 1;

    return more === 0
        ? line
        : locale.render(t`${argument("notification")} · ${argument("count")} more`, {
              notification: line,
              count: more,
          });
}

/** Release the notifications still waiting for a summary at a time. */
function release(scope: string, at: number) {
    return notification.call("reschedule", {
        ...notification.in(scope),
        where: { summaryAt: at },
        summaryAt: null,
    });
}
