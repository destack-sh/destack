import { defineHandler, type MethodCallOf, Report } from "@destack/object";
import { present } from "@destack/schema";
import { BridgeError } from "../error/error.ts";
import { Creation, record, type RecordProgress } from "./record.ts";
import { source, SYNCED_CONDITION } from "./source.ts";

/** Update records, and send refused changes again. */
export default defineHandler(record, {
    replace: (call) => {
        // update the given fields
        const { values, version, progress, plannedAt, changedAt, listedAt, goneAt } = call.input;
        const { refusedAt, refusedReason, refusedValues } = call.input;
        const fields = Object.entries({
            values,
            version,
            progress,
            plannedAt,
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
        // check a late creation without sending it again
        const { target, now } = call;
        const creation = new Creation(target);
        const isLate = !creation.isUnderway && creation.status(now) === "unconfirmed";
        const changedAt = isLate ? target.createdAt : now;

        return await send(call, { progress: target.progress, changedAt });
    },
    restart: async (call) => await send(call, { progress: null, changedAt: call.now }),
    cancel: async (call) => {
        // require the permission to change the object
        const { target, now } = call;
        await requireWrite(call);

        // refuse a change of a record, and a creation that began
        const owner = await call
            .read(source.table)
            .findFirst({ where: { id: source.identifier(target.source.id) } });
        if (!new Creation(target).isStoppable(now, owner)) {
            throw BridgeError.of(
                "RECORD_BLOCKED",
                `cannot stop record '${target.id}': already on its way`,
            );
        }

        return await call.update({
            plannedAt: null,
            changedAt: null,
            refusedAt: null,
            refusedReason: null,
            refusedValues: null,
        });
    },
});

/** Require the permission to change the object of a record. */
async function requireWrite(
    call: MethodCallOf<typeof record, "retry" | "restart" | "cancel">,
): Promise<void> {
    const type = call.requireType(call.target.parent);
    await call.require(type.permission("write"), call.target.parent);
}

/** Send a refused change again. */
async function send(
    call: MethodCallOf<typeof record, "retry" | "restart">,
    { progress, changedAt }: { progress: RecordProgress | null; changedAt: number },
) {
    // require the permission to change the object
    const { target, now } = call;
    await requireWrite(call);

    // require a refused change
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
        plannedAt: new Creation(target).isOpen ? now : null,
        changedAt,
        refusedAt: null,
        refusedReason: null,
        refusedValues: null,
    });
}
