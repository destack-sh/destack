import { argument, type Message, t } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";
import { Subject } from "@destack/sync";

/** What a revision did to its object: created, changed, restored, shared or stopped sharing it. */
export const REVISION_KINDS = ["create", "update", "revert", "grant", "revoke"] as const;

/** What a revision did to its object. */
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** The lines of a revision's field changes after its writer's name, in the past tense. */
export const REVISION_MESSAGES = {
    set: t`set ${argument("field")} to ${argument("after")}`,
    changed: t`changed ${argument("field")} from ${argument("before")} to ${argument("after")}`,
    cleared: t`cleared ${argument("field")}`,
    edited: t`edited ${argument("field")}`,
    grant: t`shared with ${argument("subject")} as ${argument("role")}`,
    revoke: t`stopped sharing with ${argument("subject")} as ${argument("role")}`,
    role: t`changed ${argument("subject")} from ${argument("before")} to ${argument("after")}`,
    joined: t`joined as ${argument("role")}`,
    left: t`left as ${argument("role")}`,
};

/** One line of a revision after its writer's name: what it did to the object or to a field. */
export type RevisionLine =
    | { readonly kind: RevisionKind; readonly message: Message }
    | {
          readonly kind: "set" | "changed" | "cleared";
          readonly message: Message;
          readonly field: string;
          readonly before: JsonValue;
          readonly after: JsonValue;
      }
    | { readonly kind: "edited"; readonly message: Message; readonly field: string }
    | {
          readonly kind: "grant" | "revoke";
          readonly message: Message;
          readonly subject: Subject;
      };

/** The share a grant or revoke revision records: a subject and its role before and after. */
export const RevisionShare = schema.object({
    /** The person or agent shared with, or anyone with the link. */
    subject: Subject,
    /** The role's relation before, such as viewer, null for a new share. */
    before: schema.string().nullable(),
    /** The role's relation after, such as editor, null for a revoke. */
    after: schema.string().nullable(),
});
/** The share a grant or revoke revision records. */
export type RevisionShare = schema.Infer<typeof RevisionShare>;

/** One field's value before and after a revision, as JSON. */
export const FieldRevision = schema.object({
    /** The value before, null where it had none. */
    before: schema.json(),
    /** The value after, null where it has none. */
    after: schema.json(),
});
/** One field's value before and after a revision, as JSON. */
export type FieldRevision = schema.Infer<typeof FieldRevision>;
