import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { schema } from "@destack/schema";

// NOTE #Cleanup: the wait's schema is @destack/object's RetryAfter, which sync sits below; it belongs
//  beside Failure.retryAfter in @destack/error
/** How long until an unavailable connection may be retried, in milliseconds. */
const ConnectionWait = schema.object({ retryAfter: schema.number().nonnegative() }).partial();

/** The sync package's failures, each reason with the call error code it answers. */
export const SyncError = defineErrorFamily({
    reasons: {
        // not found
        SCOPE_NOT_FOUND: {},

        // invalid
        PARAMETERS_INVALID: {},
        SCOPE_INVALID: {},

        // unauthenticated
        CREDENTIAL_UNAUTHENTICATED: {},
        FOLLOWER_UNAUTHENTICATED: {},

        // blocked
        FOLLOW_BLOCKED: {},
        POSITION_BLOCKED: {},

        // exhausted
        CAPACITY_EXHAUSTED: {},

        // unavailable
        CONNECTION_UNAVAILABLE: { data: ConnectionWait },
        FEED_UNAVAILABLE: {},
        REPLICA_UNAVAILABLE: {},

        // unreachable
        STREAM_UNREACHABLE: {},
    },
});

/** A stable cause of sync failures. */
export type SyncReason = ReasonOf<typeof SyncError>;
