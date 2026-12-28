import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { schema } from "@destack/schema";
import { SourceProblem } from "../object/problem.ts";

/** The errors of the bridge package. */
export const BridgeError = defineErrorFamily({
    reasons: {
        // not found
        SOURCE_NOT_FOUND: {},

        // unavailable
        SOURCE_UNAVAILABLE: { data: schema.object({ problem: SourceProblem }) },
        FILE_UNAVAILABLE: {},

        // invalid
        ADDRESS_INVALID: {},
        FILE_SIZE_INVALID: {},
        RECORD_INVALID: {},
        SOURCE_INVALID: {},
    },
});
/** The reasons of bridge errors. */
export type BridgeReason = ReasonOf<typeof BridgeError>;
