import { defineHandler } from "@destack/object";
import { remark } from "./board.ts";

/** Refuse an empty remark, in the board's sandbox. */
export default defineHandler(remark, {
    create: async (call, next) => {
        // refuse an empty remark
        const body = call.input["body"];
        if (!Array.isArray(body) || body.length === 0) {
            throw new TypeError("cannot remark: the body is empty");
        }

        return next();
    },
});
