import { defineHandler } from "@destack/object";
import { NotificationError } from "../error/error.ts";
import { notification } from "./notification.ts";

/** Read and archive notifications. */
export default defineHandler(notification, {
    snooze: async (call) => {
        // require a snooze ending later
        if (call.input.until <= call.now) {
            throw NotificationError.of(
                "SNOOZE_IN_PAST_INVALID",
                "snooze end is invalid: a snooze cannot end in the past",
            );
        }

        return call.update({ snoozedUntil: call.input.until });
    },
    archive: async (call) => call.update({ archivedAt: call.now }),
    unarchive: async (call) => call.update({ archivedAt: null }),
});
