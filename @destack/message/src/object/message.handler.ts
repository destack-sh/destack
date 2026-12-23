import { defineHandler } from "@destack/object";
import { MessageError } from "../error/error.ts";
import { message } from "./message.ts";

/** Settle a message. */
export default defineHandler(message, {
    receive: async (call) => {
        // answer a message already delivered as it is
        const { target } = call;
        if (target.status === "delivered") {
            return target;
        }
        // refuse a message no desktop shows
        else if (target.to.channel !== "desktop" || target.status !== "sent") {
            throw MessageError.of(
                "MESSAGE_BLOCKED",
                `cannot receive message '${target.id}': not a sent desktop message`,
            );
        }
        // refuse any caller but the client it shows on
        else if (call.caller.credential?.client !== target.to.client) {
            throw MessageError.of(
                "CLIENT_DENIED",
                `message '${target.id}' is forbidden: shows on another client`,
            );
        }

        return call.updateStatus({ status: "delivered" });
    },
});
