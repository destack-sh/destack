import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { schema } from "@destack/schema";
import { SourceProblem } from "../object/problem.ts";

/** The refusals of the bridge package. */
export const BridgeError = defineErrorFamily({
    reasons: {
        // unavailable
        SOURCE_UNAVAILABLE: { data: schema.object({ problem: SourceProblem }) },
        FILE_UNAVAILABLE: {},

        // invalid
        ADDRESS_INVALID: {},
        FILE_SIZE_INVALID: {},
        ENTRY_INVALID: {},
        SOURCE_INVALID: {},
    },
});
/** Why the bridge package refuses. */
export type BridgeReason = ReasonOf<typeof BridgeError>;
