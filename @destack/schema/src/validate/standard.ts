import * as z from "zod";

/** The rank a missed literal tag adds to a union kind, above any count of its issues. */
const TAG_MISS_RANK = Number.MAX_SAFE_INTEGER / 2;

/** A validator of any library implementing Standard Schema version 1, from standardschema.dev. */
export interface StandardSchema<Input = unknown, Output = Input> {
    /** The protocol's properties. */
    readonly "~standard": StandardProperties<Input, Output>;
}

/** The properties a Standard Schema validator has under `~standard`. */
export interface StandardProperties<Input = unknown, Output = Input> {
    /** The protocol version. */
    readonly version: 1;
    /** The library implementing the validator. */
    readonly vendor: string;
    /** Validate a value into the output or the issues found. */
    readonly validate: (value: unknown) => StandardResult<Output> | Promise<StandardResult<Output>>;
    /** The input and output types, for inference only. */
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
}

/** A Standard Schema validation's result: the output, or the issues found. */
export type StandardResult<Output> =
    | { readonly value: Output; readonly issues?: undefined }
    | { readonly issues: readonly StandardIssue[] };

/** One issue a Standard Schema validation found. */
export interface StandardIssue {
    /** The issue's message. */
    readonly message: string;
    /** Where the issue is, as property keys or path segments. */
    readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

/** Describe validation issues, each as its path and its lowercase message. */
export function describeIssues(issues: readonly StandardIssue[]): string {
    return issues.map((issue) => describeIssue(issue, [])).join("; ");
}

/** Describe one issue under a path, a union's by its closest kind's issues. */
function describeIssue(issue: StandardIssue, within: readonly string[]): string {
    // read the issue's path under the path it is within
    const path = [
        ...within,
        ...(issue.path ?? []).map((key) => String(typeof key === "object" ? key.key : key)),
    ];

    // describe a union by its closest kind, as zod lists each kind's issues in its errors
    const kinds = "errors" in issue && Array.isArray(issue.errors) ? issue.errors : [];
    const closest = kinds
        .filter((kind): kind is readonly StandardIssue[] => Array.isArray(kind) && kind.length > 0)
        .toSorted((left, right) => rank(left) - rank(right))[0];
    if (closest !== undefined) {
        return closest.map((each) => describeIssue(each, path)).join("; ");
    }

    // describe any other issue by its path and lowercase message
    const message = issue.message.charAt(0).toLowerCase() + issue.message.slice(1);

    return path.length === 0 ? message : `${path.join(".")}: ${message}`;
}

/** Validate a Standard Schema validator: its protocol version, vendor and validate function. */
export function standard(): z.ZodType<StandardSchema> {
    return z.custom<StandardSchema>((value) => {
        const properties =
            typeof value === "object" && value !== null && "~standard" in value
                ? value["~standard"]
                : undefined;

        return (
            typeof properties === "object" &&
            properties !== null &&
            "version" in properties &&
            properties.version === 1 &&
            "vendor" in properties &&
            typeof properties.vendor === "string" &&
            "validate" in properties &&
            typeof properties.validate === "function"
        );
    }, "expected a Standard Schema validator");
}

/** Rank a union kind's issues: a matched literal tag first, then the fewest issues. */
function rank(issues: readonly StandardIssue[]): number {
    const isTagMissed = issues.some(
        (issue) => "code" in issue && issue.code === "invalid_value" && issue.path?.length === 1,
    );

    return (isTagMissed ? TAG_MISS_RANK : 0) + issues.length;
}
