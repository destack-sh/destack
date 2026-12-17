import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The universe package's failures, each reason with the call error code it answers. */
export const UniverseError = defineErrorFamily({
    reasons: {
        // not found
        RESOURCE_NOT_FOUND: {},
        SPACE_NOT_FOUND: {},

        // invalid
        MCP_CALL_INVALID: {},

        // broken
        ISSUER_BROKEN: {},

        // unreachable
        MCP_ENDPOINT_UNREACHABLE: {},
        REGISTRY_UNREACHABLE: {},
    },
});

/** A stable cause of universe failures. */
export type UniverseReason = ReasonOf<typeof UniverseError>;
