import { schema } from "@destack/schema";

/** The reasons that a source is not up to date. */
export const SourceProblem = schema.enum([
    /** The provider does not answer. */
    "Unreachable",
    /** The provider sends an invalid answer. */
    "Invalid",
    /** The provider requires a sign-in. */
    "Unauthorized",
    /** The person may no longer change the parent. */
    "Forbidden",
    /** The provider no longer has the calendar or list. */
    "Missing",
    /** The provider lost most of the records. */
    "Emptied",
    /** The space lacks the bridge or the app. */
    "Uninstalled",
]);
/** The reason that a source is not up to date. */
export type SourceProblem = schema.Infer<typeof SourceProblem>;
