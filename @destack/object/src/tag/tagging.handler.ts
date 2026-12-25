import { ObjectReference } from "@destack/sync";
import { defineHandler } from "../declare/handler.ts";
import { refuseInput } from "../error/error.ts";
import type { MethodCall } from "../method/call.ts";
import { tag } from "./tag.ts";
import { tagging } from "./tagging.ts";

/** Put tags on objects. */
export default defineHandler(tagging, {
    create: {
        handle: async (call, next) => {
            // check a tag of one object at the home, but for a copy, which keeps its source's tags
            if (!call.isPredicted && call.constraints !== "deferred") {
                const where = { id: call.input.tag.id };
                const found = await call.read(tag).findFirst({ where });
                const owner = found?.parent;
                if (owner !== undefined && owner !== null) {
                    await requireInside(call, owner);
                }
            }

            return await next(call);
        },
    },
});

/** Require the tagged object to be the owner of its tag, or inside it. */
async function requireInside(call: MethodCall, owner: ObjectReference): Promise<void> {
    // look for the owner from the tagged object outward
    for await (const { reference } of call.lineage(call.requireParent())) {
        if (ObjectReference.isSame(reference, owner)) {
            return;
        }
    }

    throw refuseInput(call.input, [
        { path: ["tag"], message: "belongs to an object that this one is not in" },
    ]);
}
