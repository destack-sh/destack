import { defineHandler, type MethodCallOf, Report } from "@destack/object";
import { present } from "@destack/schema";
import { BridgeError } from "../error/error.ts";
import { record, type RecordProgress } from "./record.ts";
import { source, SYNCED_CONDITION } from "./source.ts";

/** Replace the given fields of a record completely, and send refused changes again. */
export default defineHandler(record, {
    replace: (call) => {
        // update the given fields
        const { values, version, progress, changedAt, listedAt, goneAt } = call.input;
        const { refusedAt, refusedReason, refusedValues } = call.input;
        const fields = Object.entries({
            values,
            version,
            progress,
            changedAt,
            listedAt,
            goneAt,
            refusedAt,
            refusedReason,
            refusedValues,
        }).filter(([, value]) => value !== undefined);

        return call.update(Object.fromEntries(fields));
    },
    retry: async (call) => {
        // look for a late creation again, without sending it
        const { progress, refusedReason, createdAt } = call.target;
        const isLate = progress === null && refusedReason === "unconfirmed";

        return await send(call, { progress, changedAt: isLate ? createdAt : call.now });
    },
    restart: async (call) => await send(call, { progress: null, changedAt: call.now }),
});

/** Send a refused change again, with the progress of its creation and the time of the change. */
async function send(
    call: MethodCallOf<typeof record, "retry" | "restart">,
    { progress, changedAt }: { progress: RecordProgress | null; changedAt: number },
) {
    // require the permission to change the object
    const { target, now } = call;
    const type = call.requireType(target.parent);
    await call.require(type.permission("write"), target.parent);

    // require a refusal, as a change under way would go twice
    if (target.refusedAt === null) {
        throw BridgeError.of("RECORD_INVALID", `record '${target.id}' is invalid: must be refused`);
    }

    // wake the source
    const row = await call
        .read(source.table)
        .findFirst({ where: { id: source.identifier(target.source.id) } });
    const owner = present(row, "the source of a record");
    await call.mutate(call.self, [
        Report.call(source, owner, { fields: { dueAt: now } }, SYNCED_CONDITION),
    ]);

    return await call.update({
        progress,
        changedAt,
        refusedAt: null,
        refusedReason: null,
        refusedValues: null,
    });
}
