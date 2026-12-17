import { Denial } from "@destack/access";
import { Message } from "@destack/locale";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";

/** Where a moved scope is served now: its scope and the machine serving it. */
export const ScopeMove = schema.object({
    /** The moved scope. */
    scope: schema.string().min(1),
    /** The machine serving it now. */
    machine: schema.identifier("machine"),
});
/** Where a moved scope is served now. */
export type ScopeMove = schema.Infer<typeof ScopeMove>;

/** Where a scope is served within its installation: its scope and the partition serving it. */
export const PartitionRoute = schema.object({
    /** The scope. */
    scope: schema.string().min(1),
    /** The partition serving it. */
    partition: schema.string().min(1),
});
/** Where a scope is served within its installation. */
export type PartitionRoute = schema.Infer<typeof PartitionRoute>;

/** A call a grant denies, with the grant. */
export const GrantDenial = Denial.extend({
    /** The grant that denied it. */
    grant: schema.identifier("grant"),
});
/** A call a grant denies. */
export type GrantDenial = schema.Infer<typeof GrantDenial>;

/** A call denied until approved, with who approves it. */
export const ApprovalDenial = Denial.extend({
    /** The object of the call. */
    objectId: schema.string(),
    /** The principal to ask: the grant's delegator, or the scope's for a role. */
    delegator: ObjectReference,
});
/** A call denied until approved. */
export type ApprovalDenial = schema.Infer<typeof ApprovalDenial>;

/** The issues a schema finds in an input or output, each with its message and path. */
export const Issues = Object.assign(
    schema.object({
        /** Each issue's message and path. */
        issues: schema.array(
            schema.object({ message: schema.string(), path: schema.array(schema.string()) }),
        ),
    }),
    {
        /** Read a schema's issues as their messages and paths of property names. */
        of(
            issues: readonly {
                readonly message: string;
                readonly path?:
                    | readonly (PropertyKey | { readonly key: PropertyKey })[]
                    | undefined;
            }[],
        ): Issues {
            return {
                issues: issues.map((issue) => ({
                    message: issue.message,
                    path: (issue.path ?? []).map((part) =>
                        String(typeof part === "object" ? part.key : part),
                    ),
                })),
            };
        },
    },
);
/** The issues a schema finds in an input or output. */
export type Issues = schema.Infer<typeof Issues>;

/** A state move no transition makes, as people read the object and its states. */
export const TransitionBlock = schema.object({
    /** The object's title, or its type's for an untitled one. */
    title: Message.or(schema.string()),
    /** The state the object is in. */
    from: Message.or(schema.string()),
    /** The state no transition reaches. */
    to: Message.or(schema.string()),
});
/** A state move no transition makes. */
export type TransitionBlock = schema.Infer<typeof TransitionBlock>;
