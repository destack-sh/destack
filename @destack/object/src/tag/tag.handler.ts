import { defineHandler } from "../declare/handler.ts";
import { Hue } from "@destack/style";
import { tag } from "./tag.ts";

/** Create and rename tags. */
export default defineHandler(tag, {
    create: {
        handle: (call, next) => {
            // store the hue its id picks when the caller picks no color
            const color = call.input.color ?? Hue.of(call.id);

            return next(call.with({ input: { ...call.input, color } }));
        },
    },
});
