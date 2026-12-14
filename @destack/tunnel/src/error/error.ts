import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The tunnel package's failures, each reason with the call error code it answers. */
export const TunnelError = defineErrorFamily({
    reasons: {
        // not found
        SERVER_NOT_FOUND: {},

        // invalid
        PROTOCOL_VIOLATION_INVALID: {},

        // unavailable
        CLIENT_UNAVAILABLE: {},
        SERVER_UNAVAILABLE: {},
        SESSION_UNAVAILABLE: {},
        STREAM_UNAVAILABLE: {},

        // unreachable
        SERVER_UNREACHABLE: {},

        // broken
        SERVER_BROKEN: {},
    },
});

/** A stable cause of tunnel failures. */
export type TunnelReason = ReasonOf<typeof TunnelError>;
