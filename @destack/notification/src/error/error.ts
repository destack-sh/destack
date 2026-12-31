import { defineErrorFamily, type ReasonOf } from "@destack/error";

/** The notification package's failures, each reason with the call error code it answers. */
export const NotificationError = defineErrorFamily({
    reasons: {
        // not found
        ACTION_TYPE_NOT_FOUND: {},

        // invalid
        ACTION_INVALID: {},
        NOTIFICATION_INVALID: {},
        PAYLOAD_INVALID: {},
        TEXT_INVALID: {},

        // denied
        ACTOR_DENIED: {},
        RECIPIENT_DENIED: {},
    },
});

/** A stable cause of notification failures. */
export type NotificationReason = ReasonOf<typeof NotificationError>;
