import { defineHandler } from "@destack/object";
import { record } from "./record.ts";

/** Replace the given fields of a record completely. */
export default defineHandler(record, {
    replace: (call) => {
        // update the given fields
        const { values, version, changedAt, listedAt, goneAt } = call.input;
        const { refusedAt, refusedReason, refusedValues } = call.input;
        const fields = Object.entries({
            values,
            version,
            changedAt,
            listedAt,
            goneAt,
            refusedAt,
            refusedReason,
            refusedValues,
        }).filter(([, value]) => value !== undefined);

        return call.update(Object.fromEntries(fields));
    },
});
