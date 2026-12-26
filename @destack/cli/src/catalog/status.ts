import { AWAITING_APPROVAL, Controlled, ObjectAppearance, type ObjectType } from "@destack/object";
import { type Row, Table } from "@destack/db";
import { Installation, installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { type JsonObject, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { DeviceClient } from "@destack/object/device";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { Interrupt } from "../command/failure.ts";
import { TelemetryScope } from "@destack/telemetry";

/** A reference to a revision of an installation. */
const REVISION = ObjectReference.extend({
    type: schema.literal("installation-revision"),
    scope: schema.identifier("space"),
    id: schema.identifier("installation-revision"),
});

/** The revision an installation targets and the one its space serves. */
const REVISIONS = schema.looseObject({
    desired: REVISION.nullable(),
    current: REVISION.nullable(),
});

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
    /** The page the call returned, if any. */
    readonly page: string | undefined;
    /** The object as the watch last read it, absent before its first read. */
    #row: Row | undefined;

    /** Take the type, its replica, the object, the command and its page. */
    constructor(
        type: ObjectType,
        objects: DeviceClient<{ readonly type: ObjectType }>,
        id: string,
        context: CommandContext,
        page?: string,
    ) {
        // set the type, its objects, the object, the command and its page, its address escaped
        this.type = type;
        this.objects = objects;
        this.id = id;
        this.context = context;
        this.page = page === undefined ? undefined : new URL(page).href;
        this.#row = undefined;
    }

    /** The object as JSON as the watch last read it, absent before its first read. */
    get row(): JsonObject | undefined {
        return this.#row === undefined ? undefined : Table.json(this.type.table, this.#row);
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
        let opened: string | undefined;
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
            this.#row = row;
            const cause = type.cause(row);
            const isServing = cause === null && !isDelete && !this.#isServed(row);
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
            const detail = isServing
                ? "its space does not serve it yet"
                : message === undefined || message === ""
                  ? unmet
                  : message;

            // end once current, an installation once its space serves it
            if (cause === null && !isDelete && !isServing) {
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
            if ((cause !== null || isServing) && !json) {
                const title = isDelete ? "Removing" : "Waiting";
                await live.show(
                    context.terminal.event(title, "running", `${type.name} '${label}': ${detail}`),
                );
            }

            // ask for a plan's approval
            if (reason === AWAITING_APPROVAL) {
                await this.#approve(label, detail, json);
                live.release();
            }
            // open the page the person signs in on, refusing any other wait only a person ends
            else if (cause?.progress === "stalled" && reason !== opened) {
                const isOpened = opened === undefined && (await this.#open(json));
                if (!isOpened) {
                    const linkDetail = this.page === undefined ? "" : `, so open '${this.page}'`;
                    throw CliError.of(
                        "COMMAND_BLOCKED",
                        `cannot wait on ${type.name} '${label}': ${detail}${linkDetail}`,
                    );
                }
                opened = reason;
                live.release();
            }
        }

        // stop once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was current`,
        );
    }

    /** Report whether the space serves an installation's revision, true for other types. */
    #isServed(row: Row): boolean {
        // count another type or a suspended installation as served
        if (!this.type.same(installation) || row["status"] === "suspended") {
            return true;
        }
        const { conditions, generation } = present(Controlled.status(row), "its status");

        return Installation.isServed({ ...REVISIONS.parse(row), conditions, generation });
    }

    /** Ask the person to open the call's page in their browser, reporting whether it opened. */
    async #open(json: boolean): Promise<boolean> {
        // leave a call without a page, and one whose output a program reads
        const { page, context } = this;
        if (page === undefined || json) {
            return false;
        }

        // show the host it leads to, and open it as the person says
        const { host } = new URL(page);
        const question = [
            "The app asks to open a page:",
            `  ${host}`,
            `  ${page}`,
            "Open it?",
        ].join("\n");
        const answer = await context.terminal.prompt.confirm(question);
        if (answer === "yes") {
            await context.environment.opener.openUrl(page);
        }

        return answer === "yes";
    }

    /** Ask the person to approve the plan it waits on, refusing one they leave open. */
    async #approve(label: string, detail: string | undefined, json: boolean): Promise<void> {
        // leave the plan of another type to its installation
        const { type, objects, context } = this;
        const message = `cannot wait on ${type.name} '${label}': ${detail}, so approve it with 'destack approvals'`;
        if (!type.same(installation)) {
            throw CliError.of("APPROVAL_BLOCKED", message, { data: {} });
        }

        // read the plan, and wait while its approval opens or closes
        const id = schema.identifier("installation").parse(this.id);
        const scope = schema.identifier("space").parse(objects.$scope);
        const place = await context.place(scope);
        const { installation: installations } = await context.package(installationPackage, place);
        const planned = await installations.plan({ scope, id });
        if (planned?.approval?.state !== "requested") {
            return;
        }

        // ask with each step in words
        const steps = planned.plan.steps.map((step) => `  - ${step.detail}`);
        const question = [
            `${type.name} '${label}' waits for approval:`,
            ...steps,
            "Approve it?",
        ].join("\n");
        const answer = json ? "unanswered" : await context.terminal.prompt.confirm(question);
        if (answer !== "yes") {
            throw CliError.of("APPROVAL_BLOCKED", message, {
                data: { approval: planned.approval.id },
            });
        }

        // approve it as the person
        const { approval } = await context.package(objectPackage, place);
        await approval.approve({ scope, id: planned.approval.id });
    }
}
