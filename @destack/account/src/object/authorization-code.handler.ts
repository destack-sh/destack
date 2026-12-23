import { defineHandler } from "@destack/object";
import { AccountError } from "../error/error.ts";
import { authorizationCode } from "./authorization-code.ts";

/** Spend an authorization code once. */
export default defineHandler(authorizationCode, {
    redeem: (call) => {
        // refuse a code spent before
        if (call.target.status === "redeemed") {
            throw AccountError.of(
                "CODE_UNAUTHENTICATED",
                "authentication required: the authorization code was redeemed before",
            );
        }

        return call.update({ status: "redeemed" });
    },
});
