import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The scenario package's failures, each reason with the call error code it answers. */
export const ScenarioError = defineErrorFamily({
    reasons: {
        // invalid
        DEFINITION_INVALID: {},
    },
});

/** A stable cause of scenario failures. */
export type ScenarioReason = ReasonOf<typeof ScenarioError>;
