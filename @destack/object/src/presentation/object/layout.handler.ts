import { Layout } from "../layout.ts";
import { defineHandler } from "../../declare/handler.ts";
import { JsonValue, MergePatch } from "@destack/schema";
import { layout } from "./layout.ts";

/** Save layouts. */
export default defineHandler(layout, {
    // refuse a board grouping by no field, which the schema of the content cannot express
    create: { handle: (call, next) => next(grouped(call.input, call)) },
    update: {
        handle: (call, next) => {
            // check the layout as the update patches it
            const { target, input } = call;
            const patched = MergePatch.apply(
                Layout.content,
                JsonValue.of(target.layout),
                JsonValue.of(input.layout ?? {}),
            );

            return next(grouped({ name: target.name, layout: patched }, call));
        },
    },
});

/** Refuse a saved layout whose board groups by no field, returning the call unchanged. */
function grouped<Call>(
    saved: { readonly name?: unknown; readonly layout?: unknown },
    call: Call,
): Call {
    Layout.requireGrouped(String(saved.name), Layout.content.parse(saved.layout));

    return call;
}
