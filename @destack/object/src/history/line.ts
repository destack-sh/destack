import { argument, type Message, t } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";

/** What a revision did to its object: created it, changed it, or restored an earlier version. */
export const REVISION_KINDS = ["create", "update", "revert"] as const;

/** What a revision did to its object. */
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** The lines of a revision's field changes after its writer's name, in the past tense. */
export const REVISION_MESSAGES = {
    set: t`set ${argument("field")} to ${argument("after")}`,
    changed: t`changed ${argument("field")} from ${argument("before")} to ${argument("after")}`,
    cleared: t`cleared ${argument("field")}`,
    edited: t`edited ${argument("field")}`,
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
    | { readonly kind: "edited"; readonly message: Message; readonly field: string };

/** One field's value before and after a revision, as JSON. */
export const FieldRevision = schema.object({
    /** The value before, null where it had none. */
    before: schema.json(),
    /** The value after, null where it has none. */
    after: schema.json(),
});
/** One field's value before and after a revision, as JSON. */
export type FieldRevision = schema.Infer<typeof FieldRevision>;
