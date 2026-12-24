import { schema } from "@destack/schema";

/** The reasons a source is not up to date. */
export const SourceProblem = schema.enum([
    /** The provider does not answer. */
    "Unreachable",
    /** The provider sends something else, or too much. */
    "Invalid",
    /** The provider asks for a sign-in. */
    "Unauthorized",
    /** The person it follows for may no longer change the parent. */
    "Forbidden",
    /** The provider no longer has the followed thing. */
    "Missing",
    /** The provider no longer has most of the records. */
    "Emptied",
    /** The space no longer has the bridge or the app that the source needs. */
    "Uninstalled",
]);
/** The reason a source is not up to date. */
export type SourceProblem = schema.Infer<typeof SourceProblem>;
