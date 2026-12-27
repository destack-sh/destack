import { Table } from "@destack/db";
import { argument, t } from "@destack/locale";
import { Location, ObjectAppearance, revision } from "@destack/object";
import type { ObjectConnection } from "@destack/object/client";
import { type JsonObject, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CommandFailure, SentenceError } from "../command/failure.ts";
import { CliError } from "../error/index.ts";
import { Frame } from "../terminal/frame.ts";
import type { DiscoveryType } from "./type.ts";

/** The command that takes the last change back. */
export const UNDO = "destack undo";

/** The sentence after a change is taken back. */
const RETURNED = t`${argument("objects")} is back as it was`;

/** The refusal to take back a change that a later one replaced. */
const KEPT = t`“${argument("name")}” stays as it is`;

/** The sentence where no change is left to take back. */
const NOTHING = t`Nothing to undo in ${argument("space")}`;

/** The codes of an undo that takes nothing back. */
const REFUSALS: ReadonlySet<string> = new Set(["NOT_FOUND", "CONFLICT"]);

/** The command taking back the last change a person made at this computer's terminal. */
export const undoCommand: CommandBody = {
    async run(_call, context) {
        // leave a program the undo of a request it made
        const { terminal } = context;
        if (!terminal.isInteractive) {
            throw CliError.of(
                "COMMAND_BLOCKED",
                "cannot run 'undo' without a terminal: run 'destack <object> <id> undo --request <id>' instead",
            );
        }

        // read the person's last change in the space
        await context.signedIn();
        const space = await context.requireSpace();
        const change = await context.lastChange();
        const entry =
            change === undefined ? undefined : (await context.discovery()).noun(change.object);
        if (change === undefined || entry === undefined) {
            const address = await context.spaceAddress(space);
            await terminal.print(
                terminal.line("waiting", { ...NOTHING, values: { space: address } }),
            );

            return;
        }

        // read its object before
        const { object, request } = change;
        const noun = await entry.open(context);
        const remote = await noun.client(context, object.scope);
        const { row: before } = await noun.get(remote, object.id);

        // take the change back, unless a later one replaced it
        try {
            await remote.run(noun.type, "undo", { id: object.id, request });
        } catch (error) {
            if (REFUSALS.has(new CommandFailure(error).code)) {
                throw await blocked(noun, before, remote, context);
            }
            throw error;
        }
        await context.setLastChange(undefined);

        // read its object after, absent once the undo of its creation removed it
        const after = await noun.get(remote, object.id).catch((error: unknown) => {
            if (new CommandFailure(error).code === "NOT_FOUND") {
                return undefined;
            }
            throw error;
        });

        // show what is back
        const label = ObjectAppearance.title(
            noun.type,
            after?.row ?? before,
            terminal.localization,
        );
        const objects = label === "" ? noun.type.amount(1) : noun.type.titled(label);
        const acting = await noun.context(context, remote);
        const now = context.environment.clock.now();
        const isGone =
            after === undefined ||
            (noun.type.lifecycle.phase(after.row, now) === "trashed" &&
                noun.type.lifecycle.phase(before, now) !== "trashed");
        const rows = after === undefined ? [before] : [before, after.row];
        const frame = await Frame.of(context, noun, rows, acting);
        const changes = isGone ? "" : frame.changes(noun.type, before, after.row);
        const sentence = isGone
            ? noun.type.message("delete", "success", objects)
            : { ...RETURNED, values: { objects } };
        await terminal.print(terminal.line("done", sentence));
        await (changes === "" ? undefined : terminal.print(changes));
    },
};

/** Refuse to take a change back, with the later change of its object where history has it. */
async function blocked(
    noun: DiscoveryType,
    row: JsonObject,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<Error> {
    // read the newest change of the object
    const { terminal } = context;
    const { type } = noun;
    const { localization } = terminal;
    const parent = type.reference(
        schema.string().parse(row["scope"]),
        schema.string().parse(row["id"]),
    );
    const isTracked = type.declared.tracked !== undefined;
    const [newest] = isTracked
        ? await remote.list(revision, { where: { parent }, orderBy: { endedAt: "desc" }, limit: 1 })
        : [];

    // tell that it changed since where history has nothing
    const name = ObjectAppearance.title(type, row, localization) || parent.id;
    const error = CliError.of("CHANGE_BLOCKED", `cannot undo change '${name}': it changed since`);
    const sentence = { ...KEPT, values: { name } };
    if (newest === undefined) {
        return new SentenceError(sentence, undefined, error, "It changed since.");
    }

    // tell who changed it, over each value before and after unless the object is new
    const session = Table.parse(revision.table, newest);
    const who = await context.address(Location.of(Subject.object(session.caller)));
    const changed = Object.entries(session.kind === "create" ? {} : session.fields);
    const before = {
        ...row,
        ...Object.fromEntries(changed.map(([field, value]) => [field, value.before])),
    };
    const frame = await Frame.of(context, noun, [before, row], await noun.context(context, remote));
    const changes = frame.changes(type, before, row);
    const cause = `${who ?? session.caller.id} changed it since`;

    return new SentenceError(
        sentence,
        undefined,
        error,
        changes === "" ? cause : `${cause}\n${changes}`,
    );
}
