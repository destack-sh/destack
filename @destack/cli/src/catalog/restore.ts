import {
    Backup,
    backup,
    BackupComparison,
    BackupOmission,
    BackupRestore,
    BACKUP_INCOMPLETE,
    BACKUP_STEP_TITLES,
    READY_CONDITION,
    TypeCount,
} from "@destack/installation/object";
import { REQUEST_TIMEOUT_MILLISECONDS } from "@destack/environment";
import { Failure } from "@destack/error";
import { argument, type Message, t } from "@destack/locale";
import type { ObjectConnection } from "@destack/object/client";
import { type Identifier, type JsonObject, present, schema } from "@destack/schema";
import { ObjectTypeReference, RequestId } from "@destack/sync";
import type { CommandContext } from "../command/context.ts";
import { CommandFailure, Interrupt, SentenceError } from "../command/failure.ts";
import { CliError } from "../error/index.ts";
import { Cell } from "../terminal/cell.ts";
import { Progress } from "../terminal/progress.ts";
import type { TableRow } from "../terminal/terminal.ts";
import { accessRows } from "./access.ts";
import type { DiscoveryType } from "./type.ts";

/** How often a restore is read: twice a second, as a person sees a step change. */
const READ_MILLISECONDS = 500;

/** How long a space can stay closed without an answer, as long as a restore retries a step. */
const CLOSED_MILLISECONDS = 300_000;

/** What a command reads of a backup. */
const backupRow = schema.looseObject({
    id: schema.identifier("backup"),
    number: schema.number(),
    title: schema.string().nullish(),
    createdAt: schema.number(),
    contents: schema.array(TypeCount).nullish(),
    omitted: schema.array(BackupOmission).nullish(),
    restore: BackupRestore.pick({ requestId: true, step: true }).loose().nullish(),
    conditions: schema.record(
        schema.string(),
        schema.looseObject({
            status: schema.string(),
            reason: schema.string(),
            message: schema.string(),
        }),
    ),
});

/** What a command reads of a backup. */
export type BackupRow = schema.Infer<typeof backupRow>;

/** What a command reads of a backup. */
export const BackupRow = Object.assign(backupRow, {
    /** Open the type of backups. */
    async noun(context: CommandContext): Promise<DiscoveryType> {
        const entry = (await context.discovery()).noun(backup.typeReference);

        return await present(entry, "the noun of backups").open(context);
    },

    /** Wait until a new backup is stored, and read it. */
    async finish(
        noun: DiscoveryType,
        remote: ObjectConnection,
        created: unknown,
        context: CommandContext,
        progress?: (reason: Message | undefined) => void,
    ): Promise<BackupRow> {
        // wait for the backup
        const { id } = schema.looseObject({ id: schema.identifier("backup") }).parse(created);
        const watch = await noun.watch(created, undefined, remote, context);
        await watch.settle(false, true, undefined, progress);
        const { row } = await noun.get(remote, id);

        return backupRow.parse(row);
    },
});

/** The sentence before a restore that changes nothing. */
const EQUAL = t`Nothing to change`;

/** The state of the space after a failed restore that was undone. */
const UNDONE = t.context("title")`Nothing changed`;

/** Why a full disk stops a restore. */
const DISK_FULL = t.context("label")`the disk is full`;

/** The state of the space after a failed restore that could not be undone. */
const PARTIAL = t`Restored in part`;

/** The line after a person stops watching a restore. */
const CONTINUING = t`The restore of ${argument("space")} continues`;

/** The line while a backup is compared, and the apps of a file are read. */
const COMPARING = t`Comparing with ${argument("space")}`;

/** What a command that restores a backup says. */
export interface RestoreDialog {
    /** The question before it. */
    readonly question: Message;
    /** The button that confirms it. */
    readonly action: string;
    /** The line while it runs. */
    readonly running: Message;
    /** The sentence after it. */
    readonly done: Message;
    /** The sentence after a no. */
    readonly declined: Message;
    /** The sentence after a failure. */
    readonly failed: Message;
}

/** A backup to restore, and how to tell of it. */
export interface RestoreOptions {
    /** The backup. */
    readonly id: Identifier<"backup">;
    /** The space. */
    readonly spaceId: Identifier<"space">;
    /** The connection to the space's objects. */
    readonly remote: ObjectConnection;
    /** What the command says. */
    readonly dialog: RestoreDialog;
    /** Whether the output is JSON. */
    readonly isJson: boolean;
}

/** What a command adds to the result of a restore. */
export interface RestoreResult {
    /** What else the JSON has. */
    readonly json?: JsonObject;
    /** The command after it, by default the one that undoes it. */
    readonly next?: string;
}

/** A restore of a backup that a command shows, confirms, runs and watches. */
export class Restore {
    /** The backup, and how to tell of it. */
    readonly #options: RestoreOptions;
    /** The command. */
    readonly #context: CommandContext;

    /** Whether the space is as it was before the restore. */
    #isUnchanged = true;

    /** Restore a backup in a command. */
    constructor(options: RestoreOptions, context: CommandContext) {
        // set the backup and the command
        this.#options = options;
        this.#context = context;
    }

    /** Whether the space is as it was before the restore, false while that is unknown. */
    get isUnchanged(): boolean {
        return this.#isUnchanged;
    }

    /** Restore it once a person confirms what it changes, unless it changes nothing. */
    async run({
        isApproved,
        details,
        rowsOf,
        ...result
    }: RestoreResult & {
        /** Whether the command line confirms it. */
        readonly isApproved: boolean;
        /** What stands beside the space, such as the time of the backup. */
        readonly details: readonly string[];
        /** List what else a person needs to know, absent for nothing. */
        readonly rowsOf?: (comparison: BackupComparison) => readonly TableRow[];
    }): Promise<void> {
        // count what it changes
        const { terminal } = this.#context;
        const { dialog, spaceId, isJson } = this.#options;
        const comparison = await this.#compare();
        const { changes, other, people, resources } = comparison;
        const isOtherEqual = other.added + other.changed + other.deleted === 0;
        if (changes.length === 0 && resources.length === 0 && isOtherEqual) {
            await (isJson
                ? this.#printJson(comparison, null, result)
                : terminal.print(terminal.line("waiting", EQUAL)));

            return;
        }

        // refuse a call that nobody confirms
        const space = await this.#context.spaceTitle(spaceId);
        if (!isApproved && !terminal.isInteractive) {
            const message = `cannot restore '${space}': confirm it with --yes`;
            throw CliError.of("COMMAND_BLOCKED", message);
        }

        // show it, a file's apps by their names, and ask
        if (!isJson) {
            const rows = [
                ...(await changeRows(comparison, this.#context)),
                ...(await accessRows(people, this.#context)),
                ...(rowsOf?.(comparison) ?? []),
            ];
            await terminal.print(terminal.heading(space, ...details));
            await terminal.print(terminal.table(rows));
        }
        await requireYes(dialog, space, isApproved, this.#context);
        await this.#write(comparison, result);
    }

    /** Count what the backup changes in its space. */
    async #compare(): Promise<BackupComparison> {
        // read the title of the space
        const { id, spaceId, remote, dialog, isJson } = this.#options;
        const space = await this.#context.spaceTitle(spaceId);

        // draw a line until it answers
        const comparing = { ...COMPARING, values: { space } };
        await using _progress = new Progress(comparing, this.#context, isJson);
        try {
            return BackupComparison.parse(await remote.run(backup, "compare", { id }));
        } catch (error) {
            // refuse a full disk, before anything is written
            if (Failure.find(error)?.reason !== "DISK_EXHAUSTED") {
                throw error;
            }
            const { localization } = this.#context.terminal;
            const values = { space, reason: localization.render(DISK_FULL) };
            const detail = localization.render(UNDONE);
            throw new SentenceError({ ...dialog.failed, values }, undefined, error, detail);
        }
    }

    /** Restore it, and tell how it ended. */
    async #write(comparison: BackupComparison, result: RestoreResult): Promise<void> {
        // restore it, and find the copy before it
        const { terminal, environment } = this.#context;
        const { id, spaceId, remote, dialog, isJson } = this.#options;
        const space = await this.#context.spaceTitle(spaceId);
        const values = { space };
        const requestId = RequestId.create(environment);
        const running = { ...dialog.running, values };
        const watch = new RestoreWatch(
            { id, requestId, space, remote, isJson, running },
            this.#context,
        );
        this.#isUnchanged = false;
        const { copy, condition } = await watch.run(
            async () => void (await remote.run(backup, "restore", { id, requestId })),
        );

        // tell why it failed, and whether anything changed
        if (condition?.status === "false") {
            const isFull = condition.reason === "DISK_EXHAUSTED";
            const reason = isFull ? terminal.localization.render(DISK_FULL) : reasonOf(condition);
            const isPartial = condition.reason === BACKUP_INCOMPLETE;
            this.#isUnchanged = !isPartial;
            throw new SentenceError(
                { ...dialog.failed, values: { space, reason } },
                isPartial ? await this.#undo(copy) : undefined,
                CliError.of("COMMAND_BLOCKED", `cannot restore '${space}': '${reason}'`),
                terminal.localization.render(isPartial ? PARTIAL : UNDONE),
            );
        }

        // tell that it is done, with the command after it
        if (isJson) {
            await this.#printJson(comparison, copy ?? null, result);
        } else {
            await terminal.print(terminal.line("done", { ...dialog.done, values }));
            await terminal.print(terminal.next(result.next ?? (await this.#undo(copy))));
        }
    }

    /** Print what changed, with the copy that undoes it. */
    async #printJson(
        { changes, other, people, resources, file }: BackupComparison,
        undo: string | null,
        { json = {} }: RestoreResult,
    ): Promise<void> {
        const { id } = this.#options;
        const output = { id, undo, changes, other, people, resources, file, ...json };
        await this.#context.terminal.print(JSON.stringify(output));
    }

    /** Write the command that restores the copy, by its number. */
    async #undo(id: string | undefined): Promise<string> {
        // select the space, unless commands act there
        const { spaceId, remote } = this.#options;
        const { spaceOption } = this.#context;
        const isCurrent = spaceOption === undefined && spaceId === (await this.#context.space());
        const selected = isCurrent ? "" : `--space ${await this.#context.spaceAddress(spaceId)} `;

        // read its number
        const copy = present(id, "the copy before the restore");
        const [row] = await remote.list(backup, { where: { id: copy } });
        const { number } = BackupRow.parse(row);

        return `destack ${selected}backup ${number} restore`;
    }
}

/** Ask a person, and cancel the command after a no. */
async function requireYes(
    { question, action, declined }: Pick<RestoreDialog, "question" | "action" | "declined">,
    space: string,
    isApproved: boolean,
    context: CommandContext,
): Promise<void> {
    const { terminal } = context;
    const title = { ...question, values: { space } };
    if (!(await context.isConfirmed(isApproved, { title, action, isFinal: false }))) {
        await terminal.print(terminal.line("waiting", declined));
        throw CliError.of("COMMAND_CANCELLED", "command was cancelled");
    }
}

/** Read why a restore failed, without the code that starts a condition's message. */
function reasonOf({ reason, message }: { readonly reason: string; readonly message: string }) {
    const code = `${reason}: `;
    const start = message.indexOf(code);

    return start < 0 ? message : message.slice(start + code.length);
}

/** Write a row for each kind of content that changes, what people do not know in the last. */
async function changeRows(
    comparison: BackupComparison,
    context: CommandContext,
): Promise<TableRow[]> {
    // read the titles of the types
    const { terminal } = context;
    const titles = await titlesOf(comparison.changes, context);
    const changes = BackupComparison.changes(comparison, (type) =>
        titles.get(ObjectTypeReference.key(type)),
    );

    return changes.map(({ title, count }) => ({
        label: terminal.localization.render(title),
        cells: [Cell.changes(count, terminal)],
    }));
}

/** Write the counts of a backup, a row for each type that people know. */
export async function countRows(
    contents: readonly TypeCount[],
    context: CommandContext,
): Promise<TableRow[]> {
    // read the titles of the types
    const { terminal } = context;
    const counts = Backup.counts({ contents: [...contents] });
    const titles = await titlesOf(counts, context);

    return counts.flatMap(({ count, ...type }) => {
        const title = titles.get(ObjectTypeReference.key(type));
        const cells = [Cell.number(count, terminal)] as const;

        return title === undefined ? [] : [{ label: terminal.localization.render(title), cells }];
    });
}

/** Read the plurals of the types that people know: those of an app or attached to objects. */
async function titlesOf(
    types: readonly ObjectTypeReference[],
    context: CommandContext,
): Promise<ReadonlyMap<string, Message>> {
    const discovery = await context.discovery();
    const titles = types.map(async (type): Promise<[string, Message][]> => {
        // write the name of a type that the space lacks
        const key = ObjectTypeReference.key(type);
        const entry = discovery.noun(type);
        if (entry === undefined) {
            return [[key, { ...t`${argument("name")}`, values: { name: type.type } }]];
        }

        // read the plural of the others
        const { type: opened } = await entry.open(context);
        const isKnown = entry.package.installation !== undefined || opened.isAttachment;

        return isKnown ? [[key, { ...opened.source.title, values: { count: 2 } }]] : [];
    });

    return new Map((await Promise.all(titles)).flat());
}

/** A request to restore a backup, and how to read it. */
export interface RestoreWatchOptions {
    /** The backup. */
    readonly id: string;
    /** The request, which the copy before the restore has too. */
    readonly requestId: string;
    /** The address of the space. */
    readonly space: string;
    /** The connection to the space's objects. */
    readonly remote: ObjectConnection;
    /** Whether the output is JSON. */
    readonly isJson: boolean;
    /** The line while it runs. */
    readonly running: Message;
}

/** A restore that a command started, watched until it ends. */
export class RestoreWatch {
    /** The backup, the request, and how to read them. */
    readonly #options: RestoreWatchOptions;
    /** The command. */
    readonly #context: CommandContext;
    /** The step it is at, absent before the first answer. */
    #step: BackupRestore["step"] | undefined;

    /** Watch a request of a command. */
    constructor(options: RestoreWatchOptions, context: CommandContext) {
        // set the request and the command
        this.#options = options;
        this.#context = context;
    }

    /** Request the restore, and wait until it ends. */
    async run(request: () => Promise<void>) {
        // request it, which the space can store before the answer is lost
        const { terminal, environment } = this.#context;
        const { space, isJson } = this.#options;
        const lost = await request().then(
            () => undefined,
            (error: unknown) => {
                if (!isTransient(error)) {
                    throw error;
                }

                return { error };
            },
        );

        // read it until it ends
        const isDrawn = terminal.isTerminal && !isJson;
        using interrupted = new Interrupt(environment.process);
        await using progress = new Progress(this.#options.running, this.#context, isJson);
        let answeredAt = environment.clock.now();
        while (!interrupted.signal.aborted) {
            // read it again where the space closed
            const state = await this.#readMaybe(answeredAt, lost);

            // refuse a request that the space did not store
            if (state?.isStored === false) {
                throw lost === undefined
                    ? new TypeError(`the restore of '${space}' is missing`)
                    : lost.error;
            }
            // end with it
            else if (state !== undefined && state.step === undefined) {
                await progress.clear();

                return { copy: state.copy, condition: state.condition };
            }

            // show its step, then wait
            answeredAt = state === undefined ? answeredAt : environment.clock.now();
            this.#step = state?.step ?? this.#step;
            if (this.#step !== undefined) {
                progress.step(BACKUP_STEP_TITLES[this.#step]);
            }
            await environment.clock
                .sleep(READ_MILLISECONDS, interrupted.signal)
                .catch(() => undefined);
        }

        // tell a person who stops watching that it continues
        await progress.clear();
        if (isDrawn) {
            await terminal.print(terminal.line("waiting", { ...CONTINUING, values: { space } }));
        }

        // stop as cancelled
        throw CliError.of("COMMAND_CANCELLED", "command was cancelled");
    }

    /** Read the state, absent where the space closed since an answer that is not too old. */
    async #readMaybe(answeredAt: number, lost: { readonly error: unknown } | undefined) {
        try {
            return await this.#read();
        } catch (error) {
            // read it again within the time that the space may be closed
            const limit =
                this.#step === undefined ? REQUEST_TIMEOUT_MILLISECONDS : CLOSED_MILLISECONDS;
            const age = this.#context.environment.clock.now() - answeredAt;
            if (isTransient(error) && age <= limit) {
                return undefined;
            }

            // end a request that no answer followed with its own error
            throw isTransient(error) && lost !== undefined ? lost.error : error;
        }
    }

    /** Read the step, or how it ended with the copy before it. */
    async #read() {
        // read the backup and the copy of the request
        const { id, requestId, remote } = this.#options;
        const [rows, copies] = await Promise.all([
            remote.list(backup, { where: { id }, limit: 1 }),
            remote.list(backup, { where: { requestId }, limit: 1 }),
        ]);
        const row = BackupRow.parse(present(rows[0], `the backup '${id}'`));
        const copy = copies.map((each) => BackupRow.parse(each).id).at(0);
        const isRunning = row.restore?.requestId === requestId;
        const condition = row.conditions[READY_CONDITION];

        // find one that failed before its copy was there
        const isFailed = row.restore === null && condition?.status === "false";

        return {
            isStored: isRunning || copy !== undefined || isFailed,
            step: isRunning ? row.restore?.step : undefined,
            copy,
            condition,
        };
    }
}

/** Report whether a later call can succeed, as once a space opened or its server started. */
function isTransient(error: unknown): boolean {
    const { failure } = new CommandFailure(error);

    return failure !== undefined && Failure.isTransient(failure);
}
