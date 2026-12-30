import { AWAITING_APPROVAL, type ObjectType } from "@destack/object";
import { ObjectTypeReference } from "@destack/sync";
import { Installation, installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { type Row, Table } from "@destack/db";
import { argument, type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";
import type { DeviceClient } from "@destack/object/device";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { Animation } from "../terminal/animation.ts";
import { Cell } from "../terminal/cell.ts";
import { GAP, MARGIN } from "../terminal/terminal.ts";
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
    async settle(
        isDelete: boolean,
        json: boolean,
        title?: string,
        progress?: (reason: Message | undefined) => void,
    ): Promise<void> {
        // follow the object's row until the command ends
        const { type, objects, id, context } = this;
        const { terminal } = context;
        let work = "";
        await using animation = new Animation(
            terminal.live(json),
            context.environment.clock,
            (ticks) => ({
                text: terminal.isTerminal
                    ? `${MARGIN}${terminal.mark("running", ticks)}${MARGIN}${work}`
                    : work,
                isMoving: terminal.isTerminal,
            }),
        );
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
                    await animation.clear();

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
            const { title: awaited, reasons } = type.controlled.conditions[cause?.name ?? ""] ?? {};
            const known = reasons?.[reason ?? ""];
            progress?.(known);
            const now = context.environment.clock.now();
            const label = Cell.title(type, row, terminal, now);
            const message = cause?.condition?.message;
            const unmet = isDelete ? cause?.name : `not yet '${cause?.name}'`;
            const detail = message === undefined || message === "" ? unmet : message;

            // end once current, and served where the object is an installation
            if (cause === null && !isDelete && this.#isServed(row)) {
                await animation.clear();

                return;
            }
            // refuse a failed condition, but no failure of an app that stops as it goes
            else if (cause?.progress === "failed" && !(isDelete && !this.#isFinal(cause.name))) {
                await animation.clear();
                throw CliError.of(
                    "COMMAND_BLOCKED",
                    `cannot wait on ${type.name} '${label}': '${cause.name}' failed: ${detail}`,
                );
            }

            // show a person the condition it waits on
            const named = terminal.sentence(type.titled(title ?? label));
            if (cause !== null && terminal.isTerminal && !json) {
                const waited = known ?? (isDelete ? undefined : awaited);
                const step =
                    waited === undefined
                        ? []
                        : [terminal.localization.render(waited).replace(/\.$/u, "")];
                work = [named, ...step.map((each) => terminal.style("dim", each))].join(GAP);
                await animation.draw();
            }
            // tell a program what the condition's controller says
            else if (cause !== null && !json && message !== undefined && message !== "") {
                work = `${named}: ${message}`;
                await animation.draw();
            }

            // refuse a wait only a person ends
            if (cause?.progress === "stalled") {
                await animation.clear();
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
            }
        }

        // stop once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was current`,
        );
    }

    /** Report whether a condition's controller finishes the object's removal. */
    #isFinal(name: string): boolean {
        const { conditions, finalizers } = this.type.controlled;
        const controller = conditions[name]?.controller;

        return controller !== undefined && finalizers.includes(controller);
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
        const answer = await context.terminal.prompt.confirm({
            title: {
                ...t`Allow the changes to ${argument("app")}?`,
                values: { app: type.titled(label) },
            },
            lines: planned.plan.steps.map((step) => step.detail),
            action: "Allow",
            isFinal: false,
        });
        if (answer !== "yes") {
            return false;
        }

        // approve it as the person
        const { approval } = await context.package(objectPackage, place);
        await approval.approve({ scope, id: planned.approval.id });

        return true;
    }
}
