import { defineHandler } from "@destack/object";
import { notification } from "./notification.ts";

/** Read and archive notifications. */
export default defineHandler(notification, {
    archive: async (call) => call.update({ archivedAt: call.now }),
    unarchive: async (call) => call.update({ archivedAt: null }),
});
