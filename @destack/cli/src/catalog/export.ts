import { basename } from "node:path";
import { PlacementEndpoint } from "@destack/account/object";
import { Pipe } from "@destack/environment";
import { Failure } from "@destack/error";
import { backup, type BackupOmission, type TypeCount } from "@destack/installation/object";
import installationPackage, { EXPORT_PATH } from "@destack/installation/package";
import { argument, type Message, plural, t } from "@destack/locale";
import { ExportHeader } from "@destack/machine/export";
import { FileSize } from "@destack/object";
import type { ObjectConnection } from "@destack/object/client";
import { type Identifier, present, TimeZone } from "@destack/schema";
import { RequestId } from "@destack/sync";
import type { CommandBody, CommandCall } from "../command/command.ts";
import { type CommandContext, UNRESOLVED_ORIGIN } from "../command/context.ts";
import { Interrupt, SentenceError } from "../command/failure.ts";
import { shellWord } from "../command/word.ts";
import { CliError } from "../error/index.ts";
import { Cell } from "../terminal/cell.ts";
import { Progress } from "../terminal/progress.ts";
import type { TableRow } from "../terminal/terminal.ts";
import { BackupRow, countRows } from "./restore.ts";
import { type DiscoveryType, saveFile } from "./type.ts";

/** The end of the name of a space's file. */
export const EXTENSION = ".destack";

/** What a file lacks, by its kind: its label, its count, and what a person does about it. */
export const OMISSIONS: Readonly<
    Record<
        BackupOmission["kind"],
        { readonly label: Message; readonly amount: Message<"count">; readonly action: Message }
    >
> = {
    secret: {
        label: t.context("label")`passwords`,
        amount: t`${plural(argument("count"), { one: "# password", other: "# passwords" })}`,
        action: t.context("action")`enter again`,
    },
    connection: {
        label: t.context("label")`connections`,
        amount: t`${plural(argument("count"), { one: "# connection", other: "# connections" })}`,
        action: t.context("action")`connect again`,
    },
    member: {
        label: t.context("label")`members`,
        amount: t`${plural(argument("count"), { one: "# member", other: "# members" })}`,
        action: t.context("action")`share again`,
    },
    share: {
        label: t.context("label")`shares`,
        amount: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
        action: t.context("action")`share again`,
    },
    installation: {
        label: t.context("label")`missing apps`,
        amount: t`${plural(argument("count"), { one: "# app", other: "# apps" })}`,
        action: t.context("label")`left out`,
    },
    event: {
        label: t.context("label")`events`,
        amount: t`${plural(argument("count"), { one: "# event", other: "# events" })}`,
        action: t.context("label")`left out`,
    },
};

/** The path that means the standard output. */
const PIPE = "-";

/** How long a backup made for a file is stored: a day, as its file is written at once. */
const BACKUP_MILLISECONDS = 86_400_000;

/** The line while a file is written. */
const EXPORTING = t`Exporting ${argument("space")}`;

/** The sentence after a file that is not written. */
const FAILED = t`Could not export ${argument("space")}`;

/** The step while the space is copied. */
const COPYING = t.context("label")`copying`;

/** Why a file is not written. */
const EXISTING = t`“${argument("file")}” exists already`;

/** What a person needs to know about a file. */
const UNENCRYPTED = t.context("label")`not encrypted`;

/** The label of what a file lacks. */
const OMITTED = t.context("label")`left out`;

/** Write the space into a file. */
export const exportCommand: CommandBody = {
    arguments: [{ name: "file", default: "" }],
    isJson: true,
    async run(call, context) {
        // open the backups of the space
        await context.signedIn();
        const noun = await BackupRow.noun(context);
        const remote = await noun.client(context);
        await new Export({ noun, remote, call }, context).run();
    },
};

/** A backup to write into a file. */
export interface ExportOptions {
    /** The type of backups. */
    readonly noun: DiscoveryType;
    /** The connection to the space's objects. */
    readonly remote: ObjectConnection;
    /** The call with the path. */
    readonly call: CommandCall;
    /** The backup, absent to make one for the file. */
    readonly id?: Identifier<"backup">;
}

/** An export of a space into a file, or into a pipe. */
export class Export {
    /** The backup and the call. */
    readonly #options: ExportOptions;
    /** The command. */
    readonly #context: CommandContext;

    /** Export a space in a command. */
    constructor(options: ExportOptions, context: CommandContext) {
        // set the backup and the command
        this.#options = options;
        this.#context = context;
    }

    /** Write the file, and tell what it has. */
    async run(): Promise<void> {
        // select a path without a file
        const context = this.#context;
        const { isJson } = this.#options.call;
        const spaceId = await context.requireSpace();
        const place = await context.place(spaceId);
        const path = this.#path(place);
        const isPiped = path === PIPE;
        await (isPiped ? undefined : this.#requireFree(path));

        // copy the space, and write the backup
        const values = { space: await context.spaceTitle(spaceId) };
        await using progress = new Progress({ ...EXPORTING, values }, context, isJson || isPiped);
        const { id, contents, size, omitted } = await SentenceError.wrap(
            { ...FAILED, values },
            undefined,
            async () => {
                progress.step(COPYING);
                const backed = await this.#backUp();

                return { ...backed, ...(await this.#write(backed.id, path, place, progress)) };
            },
        );
        await progress.clear();

        // tell what the file has and lacks, beside the bytes of a pipe
        const { terminal } = context;
        if (isJson && !isPiped) {
            const result = { file: path, size, backup: id, contents, omitted };
            await terminal.print(JSON.stringify(result));
        } else {
            const written = FileSize.write(size, terminal.localization.number);
            const table = terminal.table(await this.#rows(contents, omitted));
            const text = `${terminal.line("done", path, written)}\n${table}`;
            await (isPiped ? terminal.printDiagnostic(text) : terminal.print(text));
        }
    }

    /** Read the path of the call, by default the space's name with the date. */
    #path({ address }: { readonly address: string }): string {
        // read the path and the space's name
        const { clock, timeZone } = this.#context.environment;
        const path = this.#options.call.arguments["file"] ?? "";
        const name = present(address.slice(1).split("/").at(-1), "the name of the space");

        return path === "" ? `${name}-${TimeZone.date(timeZone, clock.now())}${EXTENSION}` : path;
    }

    /** Refuse a path with a file, with the command that writes beside it. */
    async #requireFree(path: string): Promise<void> {
        // allow a free path
        const { files } = this.#context.environment;
        if (!(await files.exists(path))) {
            return;
        }

        // find the next number that no file has
        const end = path.endsWith(EXTENSION) ? EXTENSION : "";
        const start = path.slice(0, path.length - end.length);
        let count = 2;
        while (await files.exists(`${start}-${count}${end}`)) {
            count += 1;
        }

        // refuse it
        const { id } = this.#options;
        const noun = id === undefined ? "" : `backup ${id} `;
        throw new SentenceError(
            { ...EXISTING, values: { file: basename(path) } },
            `destack ${noun}export ${shellWord(`${start}-${count}${end}`)}`,
            CliError.of("USAGE_INVALID", `file '${path}' is invalid: exists already`),
            "",
        );
    }

    /** Back up the space for the file, unless the call has a backup. */
    async #backUp(): Promise<{
        readonly id: Identifier<"backup">;
        readonly contents: readonly TypeCount[];
    }> {
        // make one that expires
        const { environment } = this.#context;
        const { noun, remote, id: selected } = this.#options;
        using interrupted = new Interrupt(environment.process);
        const input = {
            reason: "export",
            expiresAt: environment.clock.now() + BACKUP_MILLISECONDS,
            requestId: RequestId.create(environment),
        };
        const created =
            selected === undefined ? await remote.run(backup, "create", input) : { id: selected };

        // wait until it has the space
        const { id, contents } = await BackupRow.finish(noun, remote, created, this.#context);
        interrupted.require();

        return { id, contents: contents ?? [] };
    }

    /** Write a backup into a path, or nothing of it after an interrupt. */
    async #write(
        id: Identifier<"backup">,
        path: string,
        place: PlacementEndpoint,
        progress: Progress,
    ): Promise<{ readonly size: number; readonly omitted: readonly BackupOmission[] }> {
        // read it as the person, who confirms a fresh sign-in
        const { terminal, environment } = this.#context;
        await progress.clear();
        const session = await this.#context.session();
        const response = await session.send(
            new Request(`${UNRESOLVED_ORIGIN}${EXPORT_PATH}/${id}`),
            installationPackage.id,
            PlacementEndpoint.host(place),
            this.#context.consent(),
        );
        if (!response.ok || response.body === null) {
            throw Failure.error(await Failure.read(response));
        }

        // count its bytes, and check them beside that
        using interrupted = new Interrupt(environment.process);
        const { signal } = interrupted;
        let size = 0;
        progress.move(size);
        progress.show();
        const counting = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
            transform: (chunk, controller) => {
                size += chunk.byteLength;
                progress.move(size);
                controller.enqueue(chunk);
            },
        });
        const [body, copy] = Pipe.through(response.body, counting, signal).tee();
        const header = ExportHeader.of(copy, environment.compression);

        // write them
        const output = new WritableStream<Uint8Array>({
            write: (chunk) => terminal.process.stdout.write(chunk),
        });
        const writing =
            path === PIPE ? Pipe.to(body, output) : saveFile(this.#context, path, body, true);
        const [, { omitted }] = await Promise.all([writing, header]).catch((error: unknown) => {
            interrupted.require();
            throw error;
        });

        return { size, omitted };
    }

    /** Write a row for each type of a file, one for what it lacks, and that anyone can read it. */
    async #rows(
        contents: readonly TypeCount[],
        omitted: readonly BackupOmission[],
    ): Promise<TableRow[]> {
        // count what it lacks by kind
        const { localization } = this.#context.terminal;
        const amounts = [...Map.groupBy(omitted, ({ kind }) => kind)].map(([kind, each]) => {
            const count = kind === "member" ? (each[0]?.count ?? 0) : each.length;

            return localization.render(OMISSIONS[kind].amount, { count });
        });
        const value = Cell.plain(localization.list(amounts, { type: "unit" }));
        const missing = { label: localization.render(OMITTED), cells: [value] as const };

        return [
            ...(await countRows(contents, this.#context)),
            ...(amounts.length === 0 ? [] : [missing]),
            { label: localization.render(UNENCRYPTED), cells: [] },
        ];
    }
}
