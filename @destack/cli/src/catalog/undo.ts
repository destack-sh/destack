import { Table } from "@destack/db";
import { argument, t } from "@destack/locale";
import {
    FieldRevision,
    Location,
    ObjectAppearance,
    Reversion,
    revision,
    REVISION_KINDS,
} from "@destack/object";
import type { ObjectConnection } from "@destack/object/client";
import { type JsonObject, present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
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

/** The fields a taken back change leaves, as a later one changed them. */
const LEFT = t`Not undone: ${argument("fields")}`;

/** The refusal to take back a change that a later one replaced. */
const KEPT = t`“${argument("name")}” stays as it is`;

/** The sentence where no change is left to take back. */
const NOTHING = t`Nothing to undo in ${argument("space")}`;

/** The codes of an undo that takes nothing back. */
const REFUSALS: ReadonlySet<string> = new Set(["NOT_FOUND", "CONFLICT"]);

/** The columns of a revision that its undo reads. */
const UndoRevision = schema.looseObject({
    id: schema.string(),
    scope: schema.string(),
    parent: schema.jsonObject(),
    kind: schema.enum(REVISION_KINDS),
    fields: schema.record(schema.string(), FieldRevision),
});

/** A change to take back: the object it changed, and the call that does. */
interface UndoCall {
    /** The changed object. */
    readonly object: ObjectReference;
    /** The method. */
    readonly method: string;
    /** What it takes back. */
    readonly input: JsonObject;
}

/** The command taking back a revision, else the last change made at this computer's terminal. */
export const undoCommand: CommandBody = {
    arguments: [{ name: "revision", default: "" }],
    async run({ arguments: { revision: id = "" } }, context) {
        // leave a program the undo of a request it made
        const { terminal } = context;
        if (id === "" && !terminal.isInteractive) {
            throw CliError.of(
                "COMMAND_BLOCKED",
                "cannot run 'undo' without a terminal: run 'destack undo <revision>' instead",
            );
        }

        // find the revision, else the person's last change in the space
        await context.signedIn();
        const space = await context.requireSpace();
        const change = id === "" ? await lastCall(context) : await revisionCall(id, context);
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
        const { object, method, input } = change;
        const noun = await entry.open(context);
        const remote = await noun.client(context, object.scope);
        const { row: before } = await noun.get(remote, object.id);

        // take the change back, unless a later one replaced it
        let result: unknown;
        try {
            result = await remote.run(noun.type, method, { id: object.id, ...input });
        } catch (error) {
            if (method === "undo" && REFUSALS.has(new CommandFailure(error).code)) {
                throw await blocked(noun, before, remote, context);
            }
            throw error;
        }
        await (id === "" ? context.setLastChange(undefined) : undefined);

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

        // refuse a revision whose every field a later one changed
        const { left = [] } = Reversion.safeParse(result).data ?? {};
        if (left.length > 0 && changes === "" && !isGone) {
            throw await blocked(noun, before, remote, context);
        }

        // tell what is back, and the fields it left
        const sentence = isGone
            ? noun.type.message("delete", "success", objects)
            : { ...RETURNED, values: { objects } };
        await terminal.print(terminal.line("done", sentence));
        await (changes === "" ? undefined : terminal.print(changes));
        const { localization } = terminal;
        const fields = localization.list(
            left.map((name) => {
                const title = noun.type.label(name);

                return title === undefined ? name : localization.render(title);
            }),
        );
        await (left.length === 0
            ? undefined
            : terminal.print(terminal.line("waiting", { ...LEFT, values: { fields } })));
    },
};

/** Read the undo of the person's last change in the space, absent without one. */
async function lastCall(context: CommandContext): Promise<UndoCall | undefined> {
    const change = await context.lastChange();

    return change === undefined
        ? undefined
        : { object: change.object, method: "undo", input: { request: change.request } };
}

/** Read the call taking back a revision of the space. */
async function revisionCall(id: string, context: CommandContext): Promise<UndoCall> {
    // read the revision in the space
    const discovery = await context.discovery();
    const entry = present(discovery.noun(revision.typeReference), "the revisions of the space");
    const noun = await entry.open(context);
    const remote = await noun.client(context, await context.requireSpace());
    const { row } = await noun.get(remote, id);

    // find the method taking it back on the object it changed
    const session = UndoRevision.parse(row);
    const { scope, parent } = session;
    const object = ObjectReference.parse({ scope, ...parent });
    const changed = await discovery.noun(object)?.open(context);
    const method = changed?.type.inverse(session);
    if (changed === undefined || method === undefined) {
        throw CliError.of("CHANGE_BLOCKED", `cannot undo change '${session.id}': it has no undo`);
    }
    const isRevert = changed.type.method(method).kind === "revert";

    return { object, method, input: isRevert ? { of: session.id } : {} };
}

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
