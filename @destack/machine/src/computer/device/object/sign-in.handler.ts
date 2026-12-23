import { defineHandler } from "@destack/object";
import { MachineError } from "../../../error/index.ts";
import { signIn } from "./sign-in.ts";

/** Settle a sign-in. */
export default defineHandler(signIn, {
    answer: (call) => {
        // answer a sign-in waiting for its mailed code alone
        const { state } = call.target;
        if (state.kind !== "waiting") {
            throw MachineError.of(
                "SIGN_IN_BLOCKED",
                `cannot take a code for sign-in '${call.target.id}': not waiting for a code`,
            );
        }

        return call.update({
            state: { kind: "answered", email: state.email, code: call.input.code },
        });
    },
});
