import { RequestId, Subject } from "@destack/sync";
import { JsonValue, schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { intersection, principal, readersOf, resource, through, union } from "@destack/access";
import { Expression, LogPosition, type RecordImage } from "@destack/db";
import { field } from "../field/field.ts";
import type { ObjectTable } from "../object/table.ts";
import { defineObject, type ObjectScope } from "../object/object.ts";
import { FieldRevision, RevisionShare } from "./line.ts";
import { Layout } from "../presentation/layout.ts";
import { nested, PERMANENT, presentable } from "../trait/index.ts";

/** The fields of a revision: one writer's session of changes to an object. */
const revisionFields = {
    /** Who the changes are for. */
    caller: field
        .subject()
        .caller()
        .labeled(t.context("label")`person`),
    /** The principals acting for the caller in order, the last writing the changes. */
    actors: field.json(schema.array(Subject)).hidden(),
    /** What the session did to the object. */
    kind: field
        .enum({
            create: { title: t.context("option")`Created`, icon: "plus" },
            update: { title: t.context("option")`Edited`, icon: "pencil" },
            revert: { title: t.context("option")`Restored`, icon: "clock-arrow-left" },
            restore: {
                title: t.context("option")`Restored from a backup`,
                icon: "archive-arrow-up",
            },
            override: { title: t.context("option")`Conflict`, icon: "git-merge" },
            grant: { title: t.context("option")`Shared`, icon: "user-plus" },
            revoke: { title: t.context("option")`Sharing stopped`, icon: "user-minus" },
        })
        .labeled(t.context("label")`change`),
    /** The request of the session's first call, as its audit call has it. */
    requestId: field.string(RequestId.schema).hidden(),
    /** When the session's first change committed, in UTC epoch milliseconds. */
    startedAt: field.time().hidden(),
    /** When its latest change committed, in UTC epoch milliseconds. */
    endedAt: field.time().labeled(t.context("label")`time`),
    /** The log position before the session. */
    from: field.position().hidden(),
    /** The edition of the object's fields its values are in, which later conversions upgrade. */
    edition: field.integer().hidden(),
    /** The first and the latest value of each changed or overridden field. */
    fields: field.json(schema.record(schema.string(), FieldRevision)).hidden(),
    /** The text fields the session edited, whose values stay in their text history. */
    texts: field.json(schema.array(schema.string())).hidden(),
    /** The relations whose objects the session changed, such as a canvas's shapes. */
    relations: field.json(schema.array(schema.string())).hidden(),
    /** The share a grant or revoke records, null for the other kinds. */
    share: field.json(RevisionShare).optional().hidden(),
    /** How many changes the session folds. */
    changes: field.integer().hidden(),
    /** When its object was removed, absent while the object exists. */
    removedAt: field.time().optional().hidden(),
};

/** The revisions of an object's relationships. */
const SHARING = { kind: { in: ["grant", "revoke"] } } as const;

/** The revisions of a removed object. */
const REMOVAL = { "removed-at": { isNotNull: true } } as const;

/** The table of revisions, nested under the objects whose changes they record. */
export type RevisionTable = ObjectTable<
    "revision",
    ObjectScope,
    typeof revisionFields,
    { readonly nested: { readonly in: "any"; readonly add: "revision" } }
>;

/**
 * The condition of a space's timeline: what people and the space did.
 *
 * A restore is one entry, the revert that its copy records.
 * What an installation does by itself is in the history of its objects.
 */
export const REVISION_TIMELINE = {
    kind: { ne: "restore" },
    caller: { type: { ne: principal.installation.name } },
} as const;

/** The revisions of a scope, one per writer's session of changes to an object. */
export const revision = defineObject({
    name: "revision",
    plural: "revisions",
    title: t`${plural(argument("count"), { one: "change", other: "changes" })}`,
    icon: "history",
    restore: "missing",
    fields: revisionFields,
    constraints: {
        session: {
            kind: "index",
            on: ["parent", "caller", "endedAt"],
        },
        recent: {
            kind: "index",
            on: ["scope", "endedAt"],
        },
        timeline: {
            kind: "index",
            on: ["scope", "endedAt"],
            where: REVISION_TIMELINE,
        },
        type: {
            kind: "index",
            on: ["scope", "parent.type", "endedAt"],
        },
    },
    access: {
        attributes: { kind: "string", "removed-at": "number" },
        permissions: {
            read: union(
                through("parent", "read"),
                intersection(resource(SHARING), readersOf("parent")),
                intersection(resource(REMOVAL), through("scope", "manage")),
            ),
        },
        private: SHARING,
    },
    on: [{ trait: "tracked" }],
    traits: [
        nested({ in: "any", add: "revision", except: PERMANENT }),
        presentable({
            title: "parent",
            byline: "caller",
            layouts: [
                Layout.of({
                    name: "history",
                    title: t.context("title")`History`,
                    icon: "history",
                    orderBy: { endedAt: "desc" },
                    groupBy: [{ field: "endedAt", by: "day" }],
                    display: { kind: "list" },
                    fields: ["caller", "endedAt"],
                    facets: ["caller", "parent", "kind"],
                }),
            ],
        }),
    ],
    convert: { 2: { relations: Expression.column("contents") } },
});

/** One writer's session of changes to an object. */
export type Revision = RecordImage<RevisionTable>;

/** What one session did to its object, in the word a list of changes shows. */
export type RevisionAct =
    | "created"
    | "edited"
    | "deleted"
    | "archived"
    | "unarchived"
    | "restored"
    | "shared"
    | "unshared"
    | "joined"
    | "left";

/** One writer's session of changes to an object. */
export const Revision = {
    /** Read what a session did, a move to the trash or out of it before its other changes. */
    act({
        kind,
        fields,
        share,
        caller,
    }: Pick<Revision, "kind" | "fields" | "share" | "caller">): RevisionAct {
        // read a share by its own subject
        const isOwn = share !== null && Subject.same(share.subject, caller);
        if (kind === "grant") {
            return isOwn ? "joined" : "shared";
        } else if (kind === "revoke") {
            return isOwn ? "left" : "unshared";
        }

        // read the trash and the archive by their marks
        const { deletedAt, archivedAt } = fields;
        if (deletedAt !== undefined && !JsonValue.isEmpty(deletedAt.after)) {
            return "deleted";
        } else if (deletedAt !== undefined && !JsonValue.isEmpty(deletedAt.before)) {
            return "restored";
        } else if (kind === "create") {
            return "created";
        } else if (kind === "revert" || kind === "restore") {
            return "restored";
        } else if (archivedAt !== undefined) {
            return JsonValue.isEmpty(archivedAt.after) ? "unarchived" : "archived";
        }

        return "edited";
    },

    /** Read where each revision of an object ends, in their order: none for the latest. */
    ends(revisions: readonly Pick<Revision, "id" | "from">[]): ReadonlyMap<string, LogPosition> {
        const ends = new Map<string, LogPosition>();
        for (const [index, { id, from }] of [...revisions.entries()].toReversed()) {
            // end one where the next starts, those of one transaction together
            const next = revisions[index + 1];
            const isTogether = next !== undefined && LogPosition.same(next.from, from);
            const end = isTogether ? ends.get(next.id) : next?.from;
            if (end !== undefined) {
                ends.set(id, end);
            }
        }

        return ends;
    },
};
