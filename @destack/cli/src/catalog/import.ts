import { basename, join } from "node:path";
import { SpaceName } from "@destack/account/address";
import { Account, space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { FileSystemError } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    Backup,
    backup,
    BACKUP_OMISSIONS,
    type BackupInstallation,
    type ExportInstallation,
    installation,
    type BackupOmission,
    READY_CONDITION,
} from "@destack/installation/object";
import { argument, type Message, t } from "@destack/locale";
import { ExportHeader } from "@destack/machine/export";
import { MachineError } from "@destack/machine/error";
import {
    AccessPresentation,
    EVERY_SCOPE,
    FileSize,
    type ObjectFile,
    ObjectFilePart,
} from "@destack/object";
import type { ObjectConnection } from "@destack/object/client";
import { type Identifier, schema } from "@destack/schema";
import { RequestId } from "@destack/sync";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { Interrupt, SentenceError } from "../command/failure.ts";
import { shellWord } from "../command/word.ts";
import { CliError } from "../error/index.ts";
import { Cell } from "../terminal/cell.ts";
import { Progress } from "../terminal/progress.ts";
import type { TableRow } from "../terminal/terminal.ts";
import { accessRows } from "./access.ts";
import { EXTENSION } from "./export.ts";
import { BackupRow, changeRows, requireYes, Restore, type RestoreDialog } from "./restore.ts";
import { ObjectWatch } from "./status.ts";
import { readRange, YES_OPTION } from "./type.ts";

/** The date at the end of a file's name, and the number of one written the same day. */
const DATED = /-\d{4}-\d{2}-\d{2}(?:-\d+)?$/u;

/** The directory below the device's home with the parts sent of each file. */
const UPLOAD_DIRECTORY = "upload";

/** The media type of a space's file. */
const MEDIA_TYPE = "application/octet-stream";

/** The line while a file is imported. */
const IMPORTING = t`Importing “${argument("file")}”`;

/** The step while the device or the space reads a file. */
const READING = t.context("label")`reading`;

/** The sentence after a file that is not imported. */
const FAILED = t`Could not import “${argument("file")}”`;

/** Why a space reads no file, by the reason of its import. */
const REFUSALS: ReadonlyMap<string, Message> = new Map([
    ["DISK_EXHAUSTED", t`The disk is full. Nothing was imported.`],
    ["REGISTRY_UNAVAILABLE", t`The registry cannot be reached. Nothing was imported.`],
]);

/** What an import says. */
const DIALOG: RestoreDialog = {
    question: t`Import into ${argument("space")}?`,
    action: "Import",
    running: t`Importing into ${argument("space")}`,
    done: t`${argument("space")} imported`,
    declined: t.context("title")`Nothing imported`,
    failed: t`${argument("space")} not imported: ${argument("reason")}`,
};

/** The question before a new space. */
const NEW_SPACE = t`Create ${argument("space")}?`;

/** What a new space means for links and access keys. */
const NEW_ADDRESS = t.context("label")`new address`;

/** The line while a space is created. */
const CREATING = t`Creating ${argument("space")}`;

/** Why a file cannot be read. */
const REASONS = {
    MISSING: t`“${argument("file")}” not found`,
    FOREIGN: t`“${argument("file")}” is not an export of a space`,
    DAMAGED: t`“${argument("file")}” is incomplete or damaged`,
    NEWER: t`“${argument("file")}” is from a newer Destack`,
} as const;

/** The label of the apps that come with a file. */
const APPS = t.context("label")`apps`;

/** What to know about apps with code from the file. */
const FILE_CODE = t`code from the file`;

/** What to know about apps that every machine has. */
const DESTACK_CODE = t`part of Destack`;

/** Bring a file into a space, or into a new one. */
export const importCommand: CommandBody = {
    arguments: [{ name: "file" }],
    options: {
        name: { type: "string", description: "Name of a new space", example: "work-2" },
        ...YES_OPTION,
    },
    isJson: true,
    async run({ arguments: { file: path = "" }, options, isJson }, context) {
        // refuse a call that nobody confirms before anything is sent
        await context.signedIn();
        const isApproved = options["yes"] === true;
        if (!isApproved && !context.terminal.isInteractive) {
            throw CliError.of("COMMAND_BLOCKED", `cannot import '${path}': confirm it with --yes`);
        }

        // import it
        const name =
            options["name"] === undefined ? undefined : schema.string().parse(options["name"]);
        const file = await Import.open({ path, isApproved, isJson, name }, context);
        await file.run();
    },
};

/** A file to import, and how. */
interface ImportOptions {
    /** The path of the file. */
    readonly path: string;
    /** Whether the command line confirms it. */
    readonly isApproved: boolean;
    /** Whether the output is JSON. */
    readonly isJson: boolean;
    /** The name of a new space, absent for the space of the file where the person has it. */
    readonly name: string | undefined;
}

/** An import of a file into a space. */
class Import {
    /** The file, and how to import it. */
    readonly #options: ImportOptions;
    /** What the file says of itself. */
    readonly #header: ExportHeader;
    /** The bytes of the file. */
    readonly #size: number;
    /** The command. */
    readonly #context: CommandContext;

    /** Import a file in a command. */
    private constructor(
        options: ImportOptions,
        header: ExportHeader,
        size: number,
        context: CommandContext,
    ) {
        // set the file and the command
        this.#options = options;
        this.#header = header;
        this.#size = size;
        this.#context = context;
    }

    /** Read a file to its end, refusing a damaged or foreign one before anything is sent. */
    static async open(options: ImportOptions, context: CommandContext): Promise<Import> {
        // refuse a path without a file
        const { path, isJson } = options;
        const { files, compression } = context.environment;
        const status = await files.stat(path).catch((error: unknown) => {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        });
        if (status?.kind !== "file") {
            throw Import.#refuse(path, "MISSING", "not found");
        }

        // read all of it, and tell what is wrong with it
        try {
            const values = { file: basename(path) };
            await using progress = new Progress({ ...IMPORTING, values }, context, isJson);
            progress.step(READING);
            await using file = await files.open(path, { read: true });
            const header = await ExportHeader.of(file.readable(), compression);

            return new Import(options, header, status.size, context);
        } catch (error) {
            if (!MachineError.is(error)) {
                throw error;
            }
            const isNewer = MachineError.is(error, "ARCHIVE_UNSUPPORTED");
            const isForeign = MachineError.is(error, "ARCHIVE_INVALID");
            const reason = isNewer ? "NEWER" : isForeign ? "FOREIGN" : "DAMAGED";
            throw Import.#refuse(path, reason, Failure.of(error).message);
        }
    }

    /** Refuse a file for a reason, with the command that helps. */
    static #refuse(path: string, reason: keyof typeof REASONS, message: string): SentenceError {
        return new SentenceError(
            { ...REASONS[reason], values: { file: basename(path) } },
            reason === "NEWER" ? "destack upgrade" : undefined,
            CliError.of("USAGE_INVALID", `file '${path}' is invalid: ${message}`),
            "",
        );
    }

    /** Import it into the person's space, or into a new one, after one question. */
    async run(): Promise<void> {
        // ask before a new space, or send the file, whose question follows
        const { isApproved, isJson, name } = this.#options;
        const present = name === undefined ? await this.#space() : undefined;
        const spaceId = present ?? (await this.#create());
        const { address } = await this.#context.place(spaceId);
        const remote = await (await BackupRow.noun(this.#context)).client(this.#context, spaceId);
        if (present === undefined) {
            await this.#fill(spaceId, address, remote);

            return;
        }

        // restore the file
        const { id, omitted } = await this.#send(spaceId, remote);
        const restore = new Restore({ id, spaceId, remote, isJson, dialog: DIALOG }, this.#context);
        await restore.run({
            isApproved,
            json: { space: spaceId, address, omitted },
            details: this.#details(),
            rowsOf: ({ file }) => [
                ...this.#installations(file?.installations ?? []),
                ...(file?.installations ?? []).flatMap((each) => this.#access(each)),
                ...this.#omissions([...omitted, ...(file?.omitted ?? [])]),
            ],
        });
    }

    /** Restore the file into its new space, and delete the space when nothing was written. */
    async #fill(
        spaceId: Identifier<"space">,
        address: string,
        remote: ObjectConnection,
    ): Promise<void> {
        const { isJson } = this.#options;
        let restore: Restore | undefined;
        try {
            // send the file, then restore it
            const { id, omitted } = await this.#send(spaceId, remote);
            restore = new Restore({ id, spaceId, remote, isJson, dialog: DIALOG }, this.#context);
            await restore.create({
                json: { space: spaceId, address, omitted },
                next: `destack switch ${shellWord(address)}`,
            });
        } catch (error) {
            // delete the empty space
            if (restore?.isUnchanged !== false) {
                await this.#remove(spaceId, address, error);
            }
            throw error;
        }
    }

    /** Find the person's space for the file: the one selected, its own, or a home for a home. */
    async #space(): Promise<Identifier<"space"> | undefined> {
        // use the space of the command line
        const context = this.#context;
        const { space: spaceId, ancestors } = this.#header;
        const [accountId] = ancestors;
        if (context.spaceOption !== undefined) {
            return await context.requireSpace();
        }

        // use the space of the file, where the person manages it
        const accounts = (await context.session()).client(accountPackage);
        const [own] = await accounts.space.findMany({
            scope: EVERY_SCOPE,
            permission: "manage",
            where: { id: spaceId },
        });
        if (own !== undefined) {
            return spaceId;
        }

        // use the person's home for a home
        const isHome = accountId !== undefined && Account.home(accountId) === spaceId;

        return isHome ? Account.home(await context.account()) : undefined;
    }

    /** Create a space after a yes, with the identifier of the file's where that is free. */
    async #create(): Promise<Identifier<"space">> {
        // select a free name, by default the file's
        const context = this.#context;
        const { path, name: option, isApproved, isJson } = this.#options;
        const accountId = await context.account();
        const accounts = (await context.session()).client(accountPackage);
        const title = option ?? basename(path).replace(EXTENSION, "").replace(DATED, "");
        const others = await accounts.space.findMany({ scope: accountId });
        const slug = SpaceName.slug(title) || "space";
        const name = SpaceName.free(slug, new Set(others.map((each) => each.name)));

        // show what the file has, and ask
        await (isJson ? undefined : this.#show(title, accountId));
        const question = { ...DIALOG, question: NEW_SPACE, action: "Create" };
        await requireYes(question, title, isApproved, context);

        // create it, under another identifier where someone has the file's
        await using progress = new Progress(
            { ...CREATING, values: { space: title } },
            context,
            isJson,
        );
        const input = { accountId, name, title };
        const create = async (id?: Identifier<"space">) =>
            await accounts.space.create({ ...input, ...(id === undefined ? {} : { id }) });
        const created = await create(this.#header.space).catch(async (error: unknown) => {
            if (Failure.of(error).reason !== "SPACE_EXISTS") {
                throw error;
            }

            return await create();
        });

        // wait until its machine serves it
        const id = schema.identifier("space").parse(created.id);
        const spaces = await context.replica({ scope: accountId }, { type: space });
        await new ObjectWatch(space, spaces, id, context).settle(false, true);
        await progress.clear();

        return id;
    }

    /** Delete a new space without content after a failure, or write the command that does. */
    async #remove(spaceId: Identifier<"space">, address: string, cause: unknown): Promise<void> {
        const context = this.#context;
        try {
            // delete it, which frees its address
            const accounts = (await context.session()).client(accountPackage);
            await accounts.space.delete({ accountId: await context.account(), id: spaceId });
        } catch (error) {
            // write the command that deletes it
            const values = { file: basename(this.#options.path) };
            const next = `destack space ${shellWord(address)} delete`;
            throw new SentenceError(
                { ...FAILED, values },
                next,
                new AggregateError([cause, error], "the new space is not deleted"),
            );
        }
    }

    /** The command that imports the file again. */
    get #retry(): string {
        // name the new space, else the one that the command line selects
        const { path, name } = this.#options;
        const { spaceOption } = this.#context;
        if (name !== undefined) {
            return `destack import ${shellWord(path)} --name ${shellWord(name)}`;
        }
        const selected = spaceOption === undefined ? "" : `--space ${shellWord(spaceOption)} `;

        return `destack ${selected}import ${shellWord(path)}`;
    }

    /** Show what a new space gets, which the space checks against the content of the file. */
    async #show(title: string, accountId: string): Promise<void> {
        // count the objects as added ones, and people where the account stays the same
        const { terminal } = this.#context;
        const { contents, installations, people, ancestors, omitted } = this.#header;
        const { subject } = (await this.#context.signedIn()).row;
        const isMoved = ancestors[0] !== accountId;
        const others = people.filter(({ id }) => id !== subject.id && !ancestors.includes(id));
        const nothing = { added: 0, changed: 0, deleted: 0 };
        const changes = Backup.counts({ contents: [...contents] }).map(({ count, ...type }) => ({
            ...type,
            ...nothing,
            added: count,
            trashed: 0,
        }));
        const comparison = { changes, other: nothing, people: [], resources: [], file: null };
        const rows = [
            ...(await changeRows(comparison, this.#context)),
            ...(await accessRows(isMoved ? [] : others, this.#context)),
            ...this.#installations(installations),
            ...this.#omissions(omitted),
        ];

        // print them below the title
        const address = terminal.localization.render(NEW_ADDRESS);
        await terminal.print(terminal.heading(title, ...this.#details(), address));
        await terminal.print(terminal.table(rows));
    }

    /** Write when the file was made, and its size. */
    #details(): string[] {
        const { terminal, environment } = this.#context;

        return [
            Cell.moment(this.#header.createdAt, terminal, environment.clock.now()),
            FileSize.write(this.#size, terminal.localization.number),
        ];
    }

    /** Send the file to a space, and wait until it has read it as a backup. */
    async #send(
        spaceId: Identifier<"space">,
        remote: ObjectConnection,
    ): Promise<{ readonly id: Identifier<"backup">; readonly omitted: readonly BackupOmission[] }> {
        // name the file
        const context = this.#context;
        const { path, isJson } = this.#options;
        const values = { file: basename(path) };

        return await SentenceError.wrap({ ...FAILED, values }, this.#retry, async () => {
            // upload it
            using interrupted = new Interrupt(context.environment.process);
            await using progress = new Progress({ ...IMPORTING, values }, context, isJson);
            const file = await this.#upload(spaceId, remote, progress, interrupted);
            interrupted.require();

            // let the space read it
            progress.step(READING);
            const created = await remote.run(backup, "import", {
                file,
                requestId: RequestId.create(context.environment),
                ...(this.#header.title === null ? { title: values.file } : {}),
            });
            const { id, omitted } = await this.#finish(remote, created, progress);
            interrupted.require();

            return { id, omitted: omitted ?? [] };
        });
    }

    /** Wait until the space has read the file, refusing a damaged one. */
    async #finish(
        remote: ObjectConnection,
        created: unknown,
        progress: Progress,
    ): Promise<BackupRow> {
        const noun = await BackupRow.noun(this.#context);
        try {
            return await BackupRow.finish(noun, remote, created, this.#context, (reason) => {
                progress.step(reason ?? READING);
            });
        } catch (error) {
            // tell a damaged file from another failure
            const { id } = schema.looseObject({ id: schema.string() }).parse(created);
            const { row } = await noun.get(remote, id);
            const condition = BackupRow.parse(row).conditions[READY_CONDITION];
            if (condition?.reason === "FILE_INVALID") {
                throw Import.#refuse(this.#options.path, "DAMAGED", Failure.of(error).message);
            }

            // say why nothing was imported
            const refused = REFUSALS.get(condition?.reason ?? "");
            if (refused !== undefined) {
                const { path } = this.#options;
                const values = { file: basename(path) };
                const detail = this.#context.terminal.localization.render(refused);
                throw new SentenceError({ ...FAILED, values }, this.#retry, error, detail);
            }
            throw error;
        }
    }

    /** Upload the file without the parts that an interrupted command sent. */
    async #upload(
        spaceId: Identifier<"space">,
        remote: ObjectConnection,
        progress: Progress,
        interrupted: Interrupt,
    ): Promise<ObjectFile> {
        // read which parts the space has
        const { environment, home } = this.#context;
        const { files } = environment;
        const { path } = this.#options;
        const size = this.#size;
        const directory = join(await home(), UPLOAD_DIRECTORY);
        const state = join(directory, `${spaceId}.json`);
        const parts = (await files.exists(state))
            ? schema.array(ObjectFilePart).safeParse(readJson(await files.readTextFile(state))).data
            : undefined;
        await files.mkdir(directory, { recursive: true });

        // send the others
        progress.move(0, size);
        const slice = (start: number, end: number) => ({
            bytes: () => readRange(environment, path, start, end),
        });
        const client = await remote.files();
        const file = { name: basename(path), type: MEDIA_TYPE };
        const upload = client.upload({ size, slice }, file, parts);
        interrupted.signal.addEventListener("abort", () => upload.cancel(), { once: true });

        // write down each one, in order
        let writing = Promise.resolve();
        const unwatch = upload.watch(() => {
            progress.move(upload.loaded, size);
            const text = JSON.stringify(upload.parts);
            writing = writing.then(() => files.writeTextFile(state, text));
        });
        try {
            const uploaded = await upload.done;
            await writing;
            await files.remove(state, { force: true });

            return uploaded;
        } catch (error) {
            // send every part again after a refusal
            await writing;
            await (upload.reason === "refusal" ? files.remove(state, { force: true }) : undefined);
            interrupted.require();
            throw error;
        } finally {
            unwatch();
        }
    }

    /** Write the apps, a row for each place their code comes from. */
    #installations(installations: readonly ExportInstallation[]): TableRow[] {
        const appsOf = (code: ExportInstallation["code"]) =>
            installations.filter((each) => each.code === code).map(({ name }) => name);

        return [
            this.#row(APPS, appsOf("release")),
            this.#row(APPS, appsOf("destack"), DESTACK_CODE),
            this.#row(APPS, appsOf("file"), FILE_CODE),
        ].flat();
    }

    /** Write what the file lacks by kind. */
    #omissions(omitted: readonly BackupOmission[]): TableRow[] {
        const { localization } = this.#context.terminal;

        return [...Map.groupBy(omitted, ({ kind }) => kind)].flatMap(([kind, each]) => {
            // write the members as a number and the others by title
            const { title: label, amount, reason } = BACKUP_OMISSIONS[kind];
            const count = each[0]?.count ?? 0;
            const values =
                kind === "member"
                    ? [localization.render(amount, { count })]
                    : each.map(({ title }) => title);

            return this.#row(label, values, reason);
        });
    }

    /** Write what an app may do, and whether the space isolates it. */
    #access({ name, access, trust }: BackupInstallation): TableRow[] {
        // write each access as a request for it does
        const { localization } = this.#context.terminal;
        const lines = access.map((each) => AccessPresentation.write(each, localization));
        const { title } = installation.fields.trust.choice(trust, localization);
        const cells = trust === "untrusted" ? [title, ...lines] : lines;

        return cells.map((line, index) => ({
            label: index === 0 ? name : "",
            cells: [Cell.plain(line)] as const,
        }));
    }

    /** Write a row of values with what to know about them, none without values. */
    #row(label: Message, values: readonly string[], action?: Message): TableRow[] {
        // separate them by commas alone
        const { localization } = this.#context.terminal;
        const value = Cell.plain(localization.list(values, { type: "unit" }));
        const actions = action === undefined ? [] : [Cell.plain(localization.render(action))];
        const [note] = actions;
        const cells = note === undefined ? ([value] as const) : ([value, note] as const);

        return values.length === 0 ? [] : [{ label: localization.render(label), cells }];
    }
}

/** Read JSON, null for text that a crash left incomplete. */
function readJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}
