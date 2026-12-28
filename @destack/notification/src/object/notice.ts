import { intersection, none, relation, through } from "@destack/access";
import { space } from "@destack/account/object";
import { Expression, type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import {
    accessRequest,
    defineObject,
    expiring,
    field,
    grantRequest,
    nested,
    presentable,
    Glyph,
} from "@destack/object";
import { installation } from "@destack/installation/object";
import { DeclarationName, PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { NotificationAction } from "../notification/content.ts";
import { REASONS } from "./subscription.ts";

/**
 * How strongly a notification interrupts, after mobile interruption levels.
 *
 * A silent one is in the inbox alone, and a passive one in the summary too.
 */
export const INTERRUPTION_LEVELS = [
    "silent",
    "passive",
    "active",
    "timeSensitive",
    "critical",
] as const;

/** How strongly a notification interrupts. */
export type InterruptionLevel = (typeof INTERRUPTION_LEVELS)[number];

/** The levels badges count: every level above passive. */
export const BADGE_LEVELS: readonly InterruptionLevel[] = ["active", "timeSensitive", "critical"];

/** The longest key or thread. */
const KEY_LENGTH = 200;

/** A notification's name in its declaring package. */
export const NotificationName = schema.string().regex(/^[a-z][a-zA-Z0-9]*$/u);

/** A notification key or thread. */
export const NotificationKey = schema.string().min(1).max(KEY_LENGTH);

/** A notice's change: the object's title and its new text. */
export const Change = schema.object({
    /** The object's title. */
    title: schema.string(),
    /** The passage a mention or a new text shows, empty for a change of fields. */
    text: schema.string(),
});
/** A notice's change. */
export type Change = schema.Infer<typeof Change>;

/** Where notifying a revision stopped: a rule, and the position in its audience. */
export const Position = schema.object({
    /** The package declaring the rule. */
    packageId: PackageId,
    /** The rule's name in its package. */
    name: NotificationName,
    /** The audience position the next page starts after. */
    after: schema.string().min(1),
});
/** Where notifying a revision stopped. */
export type Position = schema.Infer<typeof Position>;

/** What happened to an object, for one person. */
export const notice = defineObject(
    {
        name: "notice",
        plural: "notices",
        title: t`${plural(argument("count"), { one: "notice", other: "notices" })}`,
        scope: space,
        fields: {
            /** The person it is for. */
            recipient: field.subject().personal().hidden(),
            /** The principal whose revision caused it. */
            actor: field
                .subject()
                .personal()
                .labeled(t.context("label")`person`),

            /** The object it is about: the page of a comment, else the object itself. */
            host: field
                .reference()
                .local()
                .labeled(t.context("label")`object`),
            /** The package declaring the notification. */
            packageId: field.string(PackageId).hidden(),
            /** The notification's name in its package. */
            name: field.string(NotificationName).hidden(),
            /** The revision it last told of, absent for a notice that tells a state. */
            revisionId: field.string(schema.identifier("revision")).optional().hidden(),
            /** The object or state row that notices collapse by. */
            thread: field.string(NotificationKey).hidden(),

            /** Why the recipient hears of it. */
            reason: field.enum(REASONS).labeled(t.context("label")`reason`),
            /** The change. */
            change: field.json(Change),
            /** The occurrences collapsed into it. */
            count: field.integer().default(1).hidden(),
            /** When the first occurrence collapsed into it occurred. */
            firstOccurredAt: field.time().hidden(),
            /** When it last occurred. */
            occurredAt: field.time().labeled(t.context("label")`time`),

            /** The headline every channel shows, in its recipient's locale. */
            title: field.string().labeled(t.context("label")`title`),
            /** The text below the headline, in its recipient's locale. */
            body: field.string().labeled(t.context("label")`text`),
            /** What happened, as an icon or an emoji. */
            icon: field.json(Glyph).hidden(),
            /** The line a summary shows for it, such as "3 mentions", in its recipient's locale. */
            summary: field.string().hidden(),
            /** The actions offered beside it, the first the default. */
            actions: field.json(schema.array(NotificationAction)),
            /** How strongly it interrupts. */
            interruption: field.enum(INTERRUPTION_LEVELS).labeled(t.context("label")`interruption`),
        },
        // take a bell for the second edition, and the object itself as the host for the third
        convert: {
            2: {},
            3: { icon: Expression.json({ icon: "bell" }) },
            4: {
                hostPackageId: Expression.column("parentPackageId"),
                hostType: Expression.column("parentType"),
                hostId: Expression.column("parentId"),
            },
        },
        constraints: {
            revisionId: { kind: "index", on: ["scope", "parent", "revisionId"] },
            thread: { kind: "index", on: ["scope", "recipient", "thread", "packageId", "name"] },
            count: { kind: "check", condition: { count: { gte: 1 } } },
        },
        access: {
            permissions: {
                read: intersection(relation("recipient"), through("parent", "read")),
                create: through("parent", "read"),
                write: none(),
            },
            reserved: ["read", "write"],
        },
        on: [
            { trait: "tracked", by: "read" },
            { object: grantRequest, by: "read" },
            { object: accessRequest, by: "read" },
            { object: installation, by: "read" },
        ],
        traits: [
            presentable({ subtitle: "body" }),
            nested({ in: "any", add: "notify" }),
            expiring([{ after: { days: 180 }, from: "occurredAt" }]),
        ],
    },
    (method) => ({
        post: method.create({ visibility: "package" }),
        occur: method.update({ permission: "create", visibility: "package" }),
        withdraw: method.delete({ permission: "create", visibility: "package" }),
        notify: method.mutation({
            permission: "create",
            target: "scope",
            visibility: "package",
            input: schema.object({
                /** The revision. */
                revisionId: schema.identifier("revision"),
                /** The position to go on from, absent for the first page. */
                after: Position.exactOptional(),
            }),
            output: schema.object({
                /** The position of the next page, absent once done. */
                after: Position.exactOptional(),
                /** Whether the author's profile has yet to arrive. */
                isWaiting: schema.literal(true).exactOptional(),
            }),
        }),
        tell: method.mutation({
            permission: "create",
            target: "scope",
            visibility: "package",
            input: schema.object({
                /** The package declaring the notification. */
                packageId: PackageId,
                /** The notification's name in its package. */
                name: NotificationName,
                /** The identifier of the object whose state it tells. */
                object: schema.string().min(1),
            }),
            output: schema.object({}),
        }),
        act: method.mutation({
            title: t.context("action")`Act`,
            isHidden: true,
            success: t`Answer to ${argument("objects")} sent`,
            failure: t`Could not answer ${argument("objects")}`,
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
