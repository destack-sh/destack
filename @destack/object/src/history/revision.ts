import { Subject } from "@destack/sync";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { intersection, principal, readersOf, resource, through, union } from "@destack/access";
import type { RecordImage } from "@destack/db";
import { field } from "../field/field.ts";
import type { ObjectTable } from "../object/table.ts";
import { defineObject, type ObjectScope } from "../object/object.ts";
import { FieldRevision, REVISION_KINDS, RevisionShare } from "./line.ts";
import { nested } from "../trait/index.ts";

/** The fields of a revision: one writer's session of changes to an object. */
const revisionFields = {
    /** Who the changes are for. */
    caller: field.subject().caller(),
    /** The principals acting for the caller in order, the last writing the changes. */
    actors: field.json(schema.array(Subject)),
    /** What the session did to the object. */
    kind: field.enum(REVISION_KINDS),
    /** When the session's first change committed, in UTC epoch milliseconds. */
    startedAt: field.time(),
    /** When its latest change committed, in UTC epoch milliseconds. */
    endedAt: field.time(),
    /** The log position before the session. */
    from: field.position(),
    /** The edition of the object's fields its values are in, which later conversions upgrade. */
    edition: field.integer(),
    /** The first and the latest value of each changed or overridden field. */
    fields: field.json(schema.record(schema.string(), FieldRevision)),
    /** The text fields the session edited, whose values stay in their text history. */
    texts: field.json(schema.array(schema.string())),
    /** The content relations whose objects the session changed, such as a canvas's shapes. */
    contents: field.json(schema.array(schema.string())),
    /** The share a grant or revoke records, null for the other kinds. */
    share: field.json(RevisionShare).optional(),
    /** How many changes the session folds. */
    changes: field.integer(),
};

/** The revisions of an object's relationships. */
const SHARING = { kind: { in: ["grant", "revoke"] } } as const;

/** The revisions of a scope's activity: all but those of apps that act by themselves. */
export const ACTIVITY = {
    caller: { type: { ne: principal.installation.name } },
} as const;

/** The table of revisions, nested under the objects whose changes they record. */
export type RevisionTable = ObjectTable<
    "revision",
    ObjectScope,
    typeof revisionFields,
    { readonly nested: { readonly in: "any"; readonly add: "revision" } }
>;

/** The revisions of a scope, one per writer's session of changes to an object. */
export const revision = defineObject({
    name: "revision",
    plural: "revisions",
    title: t`${plural(argument("count"), { one: "revision", other: "revisions" })}`,
    fields: revisionFields,
    constraints: {
        session: {
            kind: "index",
            on: ["parent", "caller", "endedAt"],
        },
        activity: { kind: "index", on: ["scope", "endedAt"], where: ACTIVITY },
    },
    access: {
        attributes: { kind: "string" },
        permissions: {
            read: union(
                through("parent", "read"),
                intersection(resource(SHARING), readersOf("parent")),
            ),
        },
        private: SHARING,
    },
    on: [{ trait: "tracked" }],
    traits: [nested({ in: "any", add: "revision" })],
});

/** One writer's session of changes to an object. */
export type Revision = RecordImage<RevisionTable>;
