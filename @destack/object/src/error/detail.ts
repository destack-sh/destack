import { Denial } from "@destack/access";
import { Message, t } from "@destack/locale";
import { ValidationError, type SchemaIssue } from "@orpc/contract";
import { Failure } from "@destack/error";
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

/** What a person does about a value its schema rejects. */
export interface Correction {
    /** Where the value is, as property names. */
    readonly path: readonly string[];
    /** What to do, such as "Enter a value". */
    readonly message: Message;
}

/** What a person does about a value its schema rejects. */
export const Correction = {
    /** Explain an issue a schema reports with a value. */
    explain(problem: schema.Issue, value: unknown): Message {
        // lengths of text
        if (problem.code === "too_small" && problem.origin === "string" && problem.minimum === 1) {
            return t`Enter a value`;
        } else if (problem.code === "too_small" && problem.origin === "string") {
            return t`Enter at least ${String(problem.minimum)} characters`;
        } else if (problem.code === "too_big" && problem.origin === "string") {
            return t`Enter at most ${String(problem.maximum)} characters`;
        }
        // lengths of lists
        else if (problem.code === "too_small" && problem.origin === "array") {
            return t`Add at least ${String(problem.minimum)}`;
        } else if (problem.code === "too_big" && problem.origin === "array") {
            return t`Add at most ${String(problem.maximum)}`;
        }
        // bounds of numbers
        else if (problem.code === "too_small" && problem.inclusive === false) {
            return t`Enter more than ${String(problem.minimum)}`;
        } else if (problem.code === "too_small") {
            return t`Enter ${String(problem.minimum)} or more`;
        } else if (problem.code === "too_big" && problem.inclusive === false) {
            return t`Enter less than ${String(problem.maximum)}`;
        } else if (problem.code === "too_big") {
            return t`Enter ${String(problem.maximum)} or less`;
        } else if (problem.code === "not_multiple_of") {
            return t`Enter a multiple of ${String(problem.divisor)}`;
        }
        // formats of text
        else if (problem.code === "invalid_format" && problem.format === "email") {
            return t`Enter an email address`;
        } else if (problem.code === "invalid_format" && problem.format === "url") {
            return t`Enter a web address`;
        } else if (problem.code === "invalid_format" && problem.format === "date") {
            return t`Enter a date`;
        } else if (problem.code === "invalid_format" && problem.format === "datetime") {
            return t`Enter a date and time`;
        }
        // choices, such as a yes
        else if (
            problem.code === "invalid_value" &&
            problem.values.every((each) => each === true)
        ) {
            return t`Check this to continue`;
        } else if (problem.code === "invalid_value" && (value === undefined || value === null)) {
            return t`Choose an option`;
        }
        // missing values, kinds of numbers and choices
        else if (value === undefined || value === null) {
            return t`Enter a value`;
        } else if (problem.code === "invalid_type" && problem.expected === "int") {
            return t`Enter a whole number`;
        } else if (problem.code === "invalid_type" && problem.expected === "number") {
            return t`Enter a number`;
        } else if (problem.code === "invalid_value" || problem.code === "invalid_union") {
            return t`Choose one of the options`;
        } else {
            return t`Enter a valid value`;
        }
    },

    /** Read what to correct in refused input, nothing where its message tells. */
    of(error: unknown): readonly Correction[] {
        // find the issues, which a failure from another machine lacks
        const refused = Failure.causes(error).find((cause) => cause instanceof ValidationError);
        const issues = refused?.issues ?? [];

        // explain each with the value at its path, unless a schema has words of its own
        return !issues.every(isExplained)
            ? []
            : issues.map((issue) => ({
                  path: issue.path.map(String),
                  message: Correction.explain(issue, valueAt(refused?.data, issue.path)),
              }));
    },
};

/** A state move no transition makes. */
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

/** The objects inside a parent in the trash that block its purge. */
export const ParentBlock = schema.object({
    /** Why the parent stays in the trash. */
    reason: Message,
});
/** The objects inside a parent in the trash that block its purge. */
export type ParentBlock = schema.Infer<typeof ParentBlock>;

/** Report whether an issue tells its cause by a code, not in words of its own. */
function isExplained(issue: SchemaIssue): issue is schema.Issue {
    return "code" in issue && issue.code !== "custom";
}

/** Read the value at a path, absent where the path leads nowhere. */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
    return path.reduce<unknown>(
        (value, key) =>
            typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined,
        input,
    );
}
