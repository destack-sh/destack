import { intersection, none, relation, through } from "@destack/access";
import { space } from "@destack/account/object";
import { type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, expiring, field, nested } from "@destack/object";
import { DeclarationName, PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { NotificationAction, NotificationContent } from "../notification/content.ts";
import { REASONS } from "./subscription.ts";

/** How strongly a notification interrupts, as mobile platforms' interruption levels. */
export const INTERRUPTION_LEVELS = ["passive", "active", "timeSensitive", "critical"] as const;

/** How strongly a notification interrupts. */
export type InterruptionLevel = (typeof INTERRUPTION_LEVELS)[number];

/** The most recipients one notify call lists: 100 inserts of about 0.3 ms. */
export const NOTIFY_RECIPIENTS = 100;

/** The longest key or thread. */
const KEY_LENGTH = 200;

/** A notification's name in its declaring package. */
export const NotificationName = schema.string().regex(/^[a-z][a-zA-Z0-9]*$/u);

/** A notification key or thread. */
export const NotificationKey = schema.string().min(1).max(KEY_LENGTH);

/** What happened to an object, for one person. */
export const notice = defineObject(
    {
        name: "notice",
        plural: "notices",
        title: t`${plural(argument("count"), { one: "Notice", other: "Notices" })}`,
        scope: space,
        fields: {
            /** The person it is for. */
            recipient: field.subject().personal(),
            /** The principal who caused it: the notifying caller, or an announcement's author. */
            actor: field.subject().personal(),

            /** The package declaring the notification. */
            packageId: field.string(PackageId),
            /** The notification's name in its package. */
            name: field.string(NotificationName),
            /** The identity a later notice with the same key replaces. */
            key: field.string(NotificationKey).optional(),
            /** The thread it groups in. */
            thread: field.string(NotificationKey),

            /** Why the recipient hears of it. */
            reason: field.enum(REASONS),
            /** The values its content renders. */
            payload: field.json(schema.json()),
            /** The occurrences collapsed into it. */
            count: field.integer().default(1),
            /** When the first occurrence collapsed into it occurred. */
            firstOccurredAt: field.time(),
            /** When it last occurred. */
            occurredAt: field.time(),

            /** The text every channel shows, rendered in its recipient's locale. */
            content: field.json(NotificationContent),
            /** The line a summary shows for it, such as "3 mentions", in its recipient's locale. */
            summary: field.string(),
            /** The actions offered beside it, the first the default. */
            actions: field.json(schema.array(NotificationAction)),
            /** How strongly it interrupts. */
            interruption: field.enum(INTERRUPTION_LEVELS),
        },
        constraints: {
            key: {
                kind: "unique",
                on: ["scope", "recipient", "packageId", "name", "parent", "key"],
            },
            thread: { kind: "index", on: ["scope", "recipient", "thread", "packageId", "name"] },
            count: { kind: "check", condition: { count: { gte: 1 } } },
        },
        access: {
            permissions: {
                read: intersection(relation("recipient"), through("parent", "read")),
                create: through("parent", "read"),
                write: none(),
            },
        },
        traits: [
            nested({ in: "any", add: "notify" }),
            expiring([{ after: { days: 180 }, from: "occurredAt" }]),
        ],
    },
    (method) => ({
        notify: method.mutation({
            title: t.context("action")`Notify`,
            permission: "create",
            target: "scope",
            visibility: "installation",
            input: schema.object({
                /** The object it is about. */
                parent: ObjectReference,
                /** The package declaring the notification. */
                packageId: PackageId,
                /** The notification's name in its package. */
                name: NotificationName,
                /** The principals it notifies. */
                recipients: schema.array(Subject).max(NOTIFY_RECIPIENTS),
                /** Why they receive it. */
                reason: schema.enum(REASONS),
                /** The values its content renders. */
                payload: schema.json(),
                /** The identity a later notice with the same key replaces. */
                key: NotificationKey.exactOptional(),
                /** The thread, the source's identifier by default. */
                thread: NotificationKey.exactOptional(),
            }),
            output: schema.object({}),
        }),
        post: method.create({ visibility: "package" }),
        occur: method.update({ permission: "create", visibility: "package" }),
        act: method.mutation({
            title: t.context("action")`Act`,
            permission: "read",
            input: schema.object({
                /** The declared action's name. */
                action: DeclarationName,
                /** The text the action asks for. */
                text: schema.string().min(1).exactOptional(),
            }),
        }),
    }),
);

/** A notice as its table stores it. */
export type Notice = SelectRecord<typeof notice.table>;

/** The notices a person is notified of. */
export const Notice = {
    /** Summarize notices, one line per declaration and thread: its latest summary line. */
    summarize(occurrences: readonly Notice[]): readonly string[] {
        const groups = new Map<string, Notice>();
        for (const occurrence of occurrences) {
            const group = `${occurrence.packageId} ${occurrence.name} ${occurrence.thread}`;
            const known = groups.get(group);
            if (known === undefined || known.occurredAt <= occurrence.occurredAt) {
                groups.set(group, occurrence);
            }
        }

        return [...groups.values()].map((latest) => latest.summary);
    },
};
