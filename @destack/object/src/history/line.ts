import { argument, type Message, t } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { type RoleName, Role } from "@destack/access";
import { type Identifier, present } from "@destack/schema";
import type { MethodKind } from "../method/kind.ts";

/**
 * The kind of a revision.
 *
 * A restore writes an object from a backup, and an override records a conflict that it won.
 */
export const REVISION_KINDS = [
    "create",
    "update",
    "revert",
    "restore",
    "override",
    "grant",
    "revoke",
] as const;

/** What a revision did to its object. */
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** The lines of a revision's field changes after its writer's name, in the past tense. */
export const REVISION_MESSAGES = {
    set: t`set ${argument("field")} to ${argument("after")}`,
    changed: t`changed ${argument("field")} from ${argument("before")} to ${argument("after")}`,
    cleared: t`cleared ${argument("field")}`,
    edited: t`edited ${argument("field")}`,
    override: t`kept ${argument("field")} ${argument("after")} over ${argument("before")}`,
    restored: t`restored ${argument("objects")} from a backup`,
    overrideText: t`kept ${argument("field")} over another change`,
    grant: t`shared with ${argument("subject")} as ${argument("role")}`,
    revoke: t`stopped sharing with ${argument("subject")} as ${argument("role")}`,
    role: t`changed ${argument("subject")} from ${argument("before")} to ${argument("after")}`,
    joined: t`joined as ${argument("role")}`,
    left: t`left as ${argument("role")}`,
};

/** One line of a revision after its writer's name: what it did to the object or to a field. */
export type RevisionLine =
    | {
          readonly kind:
              | RevisionKind
              | Extract<MethodKind, "delete" | "restore" | "archive" | "unarchive">
              | "joined"
              | "left";
          readonly message: Message;
      }
    | {
          readonly kind: "set" | "changed" | "cleared" | "override";
          readonly message: Message;
          readonly field: string;
          readonly before: JsonValue;
          readonly after: JsonValue;
      }
    | { readonly kind: "edited" | "override"; readonly message: Message; readonly field: string }
    | {
          readonly kind: "grant" | "role" | "revoke";
          readonly message: Message;
          readonly subject: Subject;
      };

/** The word for each predefined role in a revision line, such as "shared with Ada as editor". */
const ROLE_TERMS: { readonly [Name in RoleName]: Message } = {
    Owner: t.context("label")`owner`,
    Viewer: t.context("label")`viewer`,
    Commenter: t.context("label")`commenter`,
    Editor: t.context("label")`editor`,
};

/** A role as a share records it, with the name it had then. */
const ShareRole = schema.object({
    /** The role's identifier. */
    id: schema.identifier("role"),
    /** The role's name, such as "Editor". */
    name: schema.string(),
});
/** A role as a share records it, with the name it had then. */
export type ShareRole = schema.Infer<typeof ShareRole>;

/** A share: a subject's role before and after. */
export const RevisionShare = Object.assign(
    schema.object({
        /** The person or agent shared with, or anyone with the link. */
        subject: Subject,
        /** The role before, by identifier alone in an older revision, null for a new share. */
        before: ShareRole.or(schema.identifier("role")).nullable(),
        /** The role after, by identifier alone in an older revision, null for a revoke. */
        after: ShareRole.or(schema.identifier("role")).nullable(),
    }),
    {
        /** Read a role of a share, a predefined one where only its identifier is stored. */
        role(stored: ShareRole | Identifier<"role">): ShareRole {
            if (typeof stored !== "string") {
                return stored;
            }
            const { id, name } = present(
                Role.predefined(stored),
                `the predefined role '${stored}'`,
            );

            return { id, name };
        },

        /** Read the text for a role in a revision line, such as "editor", else its name. */
        term(stored: ShareRole | Identifier<"role">): Message | string {
            const { id, name } = RevisionShare.role(stored);
            const predefined = Role.predefined(id);

            return predefined === undefined ? name : ROLE_TERMS[predefined.name];
        },
    },
);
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
