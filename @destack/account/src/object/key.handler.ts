import { defineHandler } from "@destack/object";
import { Revocation } from "../credential/revocation.ts";
import { key } from "./key.ts";

/** Revoke a key. */
export default defineHandler(key, {
    revoke: (call) => {
        // withdraw the target now, refusing one withdrawn before
        Revocation.requireUnrevoked(call.target, call.object.name);

        return call.update({ revokedAt: call.now });
    },
});
