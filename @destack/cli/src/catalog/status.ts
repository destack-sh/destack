import { AWAITING_APPROVAL, ObjectAppearance, type ObjectType } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { TelemetryScope } from "@destack/telemetry";

/** One object of a controlled type as the person watches it, until current or removed. */
export class ObjectWatch {
    /** The object's type. */
    readonly type: ObjectType;
    /** The replica of the type's objects. */
    readonly objects: DeviceClient<{ readonly type: ObjectType }>;
    /** The object. */
    readonly id: string;
    /** The command the watch runs in. */
    readonly context: CommandContext;

    /** Take the type, its replica, the object and the command. */
    constructor(
        type: ObjectType,
        objects: DeviceClient<{ readonly type: ObjectType }>,
        id: string,
        context: CommandContext,
    ) {
        // set the type, its objects, the object and the command
        this.type = type;
        this.objects = objects;
        this.id = id;
        this.context = context;
    }

    /** Wait until the object is current, or removed when deleting, showing what it waits on. */
    async settle(isDelete: boolean, json: boolean): Promise<void> {
        // follow the object's row until the command ends
        const { type, objects, id, context } = this;
        const live = context.terminal.live(json);
        const { log } = TelemetryScope.of(
            import.meta.destack.package,
            context.environment.telemetry,
        );
        using interrupted = new Interrupt(context.environment.process);
        for await (const [row] of objects.type
            .findMany({ where: { id } })
            .watch(interrupted.signal)) {
            // end once removed, refusing a removal nobody asked for
            if (row === undefined) {
                if (isDelete) {
                    return;
                }
                throw CliError.of(
                    "COMMAND_BLOCKED",
                    `cannot wait on ${type.name} '${id}': deleted`,
                );
            }

            // log what it waits on
            const cause = type.cause(row);
            const reason = cause?.condition?.reason;
            log.info("destack.object.wait", {
                "destack.id": id,
                "destack.object.progress": cause?.progress ?? "current",
                ...(cause === null ? {} : { "destack.object.condition": cause.name }),
                ...(reason === undefined ? {} : { "destack.object.reason": reason }),
            });
            const label = ObjectAppearance.label(type, row, context.terminal.localization);
            const message = cause?.condition?.message;
            const unmet = isDelete ? cause?.name : `not yet '${cause?.name}'`;
            const detail = message === undefined || message === "" ? unmet : message;

            // end once current
            if (cause === null && !isDelete) {
                return;
            }
            // refuse a failed condition
            else if (cause?.progress === "failed") {
                throw CliError.of(
                    "COMMAND_BLOCKED",
                    `cannot wait on ${type.name} '${label}': '${cause.name}' failed: ${detail}`,
                );
            }
            // show the condition it waits on, and how to approve a plan
            else if (cause !== null && !json) {
                const hint =
                    cause.condition?.reason === AWAITING_APPROVAL
                        ? `approve it with 'destack approvals'`
                        : undefined;
                const title = isDelete ? "Removing" : "Waiting";
                await live.show(
                    context.terminal.event(
                        title,
                        "running",
                        `${type.name} '${label}': ${detail}`,
                        hint,
                    ),
                );
            }
        }

        // stop once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was current`,
        );
    }
}
