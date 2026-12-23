import { defineHandler } from "@destack/object";
import { schema } from "@destack/schema";
import { notebook } from "./notebook.ts";

/** Reset a notebook. */
export default defineHandler(notebook, {
    reset: async (call) => {
        const id = schema.identifier("notebook").parse(call.id);
        await call.mutate(call.caller, [
            notebook.record("update", { id, name: "Untitled notebook" }, call.scope),
        ]);

        return call.target;
    },
});
