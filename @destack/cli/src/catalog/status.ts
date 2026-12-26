import { AWAITING_APPROVAL, ObjectAppearance, type ObjectType } from "@destack/object";
import { ObjectTypeReference } from "@destack/sync";
import { Installation, installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { type Row, Table } from "@destack/db";
import { schema } from "@destack/schema";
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

    /** Wait until the object is current, or removed when deleting, else refuse what blocks it. */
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

            // end once current, and served where the object is an installation
            if (cause === null && !isDelete && this.#isServed(row)) {
                return;
            }
            // refuse a failed condition
            else if (cause?.progress === "failed") {
                throw CliError.of(
                    "COMMAND_BLOCKED",
                    `cannot wait on ${type.name} '${label}': '${cause.name}' failed: ${detail}`,
                );
            }

            // show the condition it waits on
            if (cause !== null && !json) {
                const title = isDelete ? "Removing" : "Waiting";
                await live.show(
                    context.terminal.event(title, "running", `${type.name} '${label}': ${detail}`),
                );
            }

            // refuse a wait only a person ends
            if (cause?.progress === "stalled") {
                const isApproving = reason === AWAITING_APPROVAL;
                if (!isApproving || !(await this.#approve(label, json))) {
                    const blockedDetail = isApproving
                        ? `${detail}, so approve it with 'destack approvals'`
                        : detail;
                    throw CliError.of(
                        "COMMAND_BLOCKED",
                        `cannot wait on ${type.name} '${label}': ${blockedDetail}`,
                    );
                }
                live.release();
            }
        }

        // stop once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was current`,
        );
    }

    /** Whether the object is an installation. */
    get #isInstallation(): boolean {
        return (
            ObjectTypeReference.key(this.type.typeReference) ===
            ObjectTypeReference.key(installation.typeReference)
        );
    }

    /** Report whether a current object serves, an enabled installation once its space runs it. */
    #isServed(row: Row): boolean {
        if (!this.#isInstallation) {
            return true;
        }
        const installed = Table.parse(installation.table, schema.jsonObject().parse(row));

        return installed.status === "suspended" || Installation.isServed(installed);
    }

    /** Ask the person to approve an installation's plan, reporting whether to wait on. */
    async #approve(label: string, json: boolean): Promise<boolean> {
        // leave the plan of another type to its installation
        const { type, objects, context } = this;
        if (!this.#isInstallation) {
            return false;
        }

        // read the plan, and wait while its approval opens or applies
        const id = schema.identifier("installation").parse(this.id);
        const scope = schema.identifier("space").parse(objects.$scope);
        const place = await context.place(scope);
        const { installation: installations } = await context.package(installationPackage, place);
        const planned = await installations.plan({ scope, id });
        if (planned === null || planned.approval === null) {
            return true;
        } else if (planned.approval.state !== "requested") {
            return planned.approval.state === "approved";
        } else if (json) {
            return false;
        }

        // ask with each step in words
        const steps = planned.plan.steps.map((step) => `  - ${step.detail}`);
        const question = [
            `${type.name} '${label}' waits for approval:`,
            ...steps,
            "Approve it?",
        ].join("\n");
        const answer = await context.terminal.prompt.confirm(question);
        if (answer !== "yes") {
            return false;
        }

        // approve it as the person
        const { approval } = await context.package(objectPackage, place);
        await approval.approve({ scope, id: planned.approval.id });

        return true;
    }
}
