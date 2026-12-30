import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The relay package's failures, each reason with the call error code it answers. */
export const RelayError = defineErrorFamily({
    reasons: {
        // not found
        MACHINE_NOT_FOUND: {},
        NAME_NOT_FOUND: {},
        RENEWAL_ONLY_NOT_FOUND: {},
        TUNNEL_CALL_NOT_FOUND: {},

        // invalid
        FRAME_INVALID: {},

        // required
        CLIENT_HEAD_REQUIRED: {},
        HANDSHAKE_REQUIRED: {},
        HOST_REQUIRED: {},

        // unauthenticated
        MACHINE_UNAUTHENTICATED: {},
        SUBPROTOCOL_UNAUTHENTICATED: {},

        // denied
        MACHINE_DENIED: {},
        REGION_DENIED: {},
        TUNNEL_DENIED: {},

        // moved
        TUNNEL_MOVED: {},

        // unavailable
        MACHINE_UNAVAILABLE: {},
        SPACE_UNAVAILABLE: {},
        TUNNEL_UNAVAILABLE: {},
        STREAMS_UNAVAILABLE: {},

        // unreachable
        ENDPOINT_UNREACHABLE: {},
        MACHINE_UNREACHABLE: {},

        // broken
        MACHINE_BROKEN: {},
    },
});

/** A stable cause of relay failures. */
export type RelayReason = ReasonOf<typeof RelayError>;
