import { defineHandler } from "@destack/object";
import { AccountError } from "../error/error.ts";
import { refreshToken } from "./refresh-token.ts";

/** Rotate a refresh token. */
export default defineHandler(refreshToken, {
    rotate: (call) => {
        // refuse a token spent before
        if (call.target.status === "rotated") {
            throw AccountError.of(
                "TOKEN_UNAUTHENTICATED",
                "authentication required: the refresh token was rotated before",
            );
        }

        return call.update({ status: "rotated", successor: call.input.successor ?? null });
    },
});
