import { basename, join } from "node:path";
import { SpaceName } from "@destack/account/address";
import { Account, space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { FileSystemError } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    backup,
    BACKUP_OMISSIONS,
    ISOLATED,
    type BackupInstallation,
    type BackupOmission,
    Backup,
    READY_CONDITION,
} from "@destack/installation/object";
import { exportTitle } from "@destack/installation/package";
import { argument, BYTES, type Message, t } from "@destack/locale";
import { ExportHeader } from "@destack/machine/export";
import { MachineError } from "@destack/machine/error";
import { AccessPresentation, EVERY_SCOPE, type ObjectFile, ObjectFilePart } from "@destack/object";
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
import { BackupRow, Restore, type RestoreDialog } from "./restore.ts";
import { ObjectWatch } from "./status.ts";
import { readRange, YES_OPTION } from "./type.ts";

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

/** What an import says. */
const DIALOG: RestoreDialog = {
    question: t`Import into ${argument("space")}?`,
    action: "Import",
    running: t`Importing into ${argument("space")}`,
    done: t`${argument("space")} imported`,
    declined: t.context("title")`Nothing imported`,
    failed: t`${argument("space")} not imported`,
};

/** The line after a no, when a new space has got other content. */
const RETAINED = t`${argument("space")} has other content and stays`;

/** What a new space means for links and access keys. */
const NEW_ADDRESS = t.context("label")`new address`;

/** The line while a space is created. */
const CREATING = t`Creating ${argument("space")}`;

/** Why a file cannot be read. */
const REASONS = {
    MISSING: t`“${argument("file")}” not found`,
    FOREIGN: t`“${argument("file")}” is not an export of a space`,
    DAMAGED: t`“${argument("file")}” is incomplete or damaged`,
    OLDER: t`“${argument("file")}” is from an earlier version of Destack`,
    NEWER: t`“${argument("file")}” is from a newer Destack`,
} as const;

/** The reason for a file of an unsupported format, by its age. */
const AGES = { older: "OLDER", newer: "NEWER" } as const;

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

/** What a space answers for a file that it reads. */
const BackupReference = schema.looseObject({ id: schema.identifier("backup") });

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
    /** The backup of the file, absent before a space has it. */
    #id: Identifier<"backup"> | undefined;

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
            // read an unsupported format by its age
            let reason: keyof typeof REASONS;
            if (MachineError.is(error, "ARCHIVE_UNSUPPORTED")) {
                reason = AGES[error.data.age];
            }
            // read a file of another kind
            else if (MachineError.is(error, "ARCHIVE_INVALID")) {
                reason = "FOREIGN";
            }
            // read any other fault of the file
            else if (MachineError.is(error)) {
                reason = "DAMAGED";
            }
            // leave other errors as they are
            else {
                throw error;
            }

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
        // create a space, unless the person has one for the file
        const { isApproved, isJson, name } = this.#options;
        const context = this.#context;
        const selected = name === undefined ? await this.#space() : undefined;
        const spaceId = selected ?? (await this.#create());
        const isCreated = selected === undefined;
        const { address } = await context.place(spaceId);
        const remote = await (await BackupRow.noun(context)).client(context, spaceId);

        // send the file, and restore it after a yes
        let restore: Restore | undefined;
        try {
            const { id, omitted } = await this.#send(spaceId, remote);
            restore = new Restore({ id, spaceId, remote, isJson, dialog: DIALOG }, context);
            await restore.run({
                isApproved,
                json: { space: spaceId, address, omitted },
                details: this.#details(isCreated),
                rowsOf: ({ file }) => [
                    ...this.#installations(file?.installations ?? []),
                    ...(file?.installations ?? []).flatMap((each) => this.#access(each)),
                    ...this.#omissions([...omitted, ...(file?.omitted ?? [])]),
                ],
                ...(isCreated ? { next: `destack switch ${shellWord(address)}` } : {}),
            });
        } catch (error) {
            // delete what it left, unless the restore wrote something
            if (restore?.isUnchanged !== false && isCreated) {
                await this.#remove(spaceId, address, remote, error);
            } else if (restore?.isUnchanged === true) {
                await this.#delete(remote);
            }
            throw error;
        }

        // delete a file that changes nothing
        if (restore.isUnchanged) {
            await this.#delete(remote);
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

    /** Create a space, with the identifier of the file's where that is free. */
    async #create(): Promise<Identifier<"space">> {
        // select a free name, by default the file's
        const context = this.#context;
        const { path, name: option, isJson } = this.#options;
        const accountId = await context.account();
        const accounts = (await context.session()).client(accountPackage);
        const title = option ?? exportTitle(basename(path));
        const others = await accounts.space.findMany({ scope: accountId });
        const slug = SpaceName.slug(title) || "space";
        const name = SpaceName.free(slug, new Set(others.map((each) => each.name)));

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

    /** Delete a new space after a no or a failure, or write the command that does. */
    async #remove(
        spaceId: Identifier<"space">,
        address: string,
        remote: ObjectConnection,
        cause: unknown,
    ): Promise<void> {
        const context = this.#context;
        try {
            // leave a space with other content, without the file
            const isNew = schema.boolean().parse(await remote.run(backup, "isNew", {}));
            if (!isNew) {
                const { terminal } = context;
                const values = { space: await context.spaceTitle(spaceId) };
                await terminal.print(terminal.line("waiting", { ...RETAINED, values }));
                await this.#delete(remote);

                return;
            }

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

    /** Delete the backup of the file, if the space has it. */
    async #delete(remote: ObjectConnection): Promise<void> {
        if (this.#id !== undefined) {
            await remote.run(backup, "delete", { id: this.#id });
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

    /** Write when the file was made and its size, and that a new space has another address. */
    #details(isCreated: boolean): string[] {
        const { terminal, environment } = this.#context;

        return [
            Cell.moment(this.#header.createdAt, terminal, environment.clock.now()),
            terminal.localization.number(this.#size, BYTES),
            ...(isCreated ? [terminal.localization.render(NEW_ADDRESS)] : []),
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
            this.#id = BackupReference.parse(created).id;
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
            const { id } = BackupReference.parse(created);
            const { row } = await noun.get(remote, id);
            const condition = BackupRow.parse(row).conditions[READY_CONDITION];
            if (condition?.reason === "FILE_INVALID") {
                throw Import.#refuse(this.#options.path, "DAMAGED", Failure.of(error).message);
            }

            // say why nothing was imported
            const remedy = Backup.remedy(condition?.reason);
            if (remedy !== undefined) {
                const { path } = this.#options;
                const values = { file: basename(path) };
                const { localization } = this.#context.terminal;
                const detail = [remedy, DIALOG.declined].map((each) => localization.render(each));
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
    #installations(installations: readonly BackupInstallation[]): TableRow[] {
        const appsOf = (code: BackupInstallation["code"]) =>
            installations.filter((each) => each.code === code).map((each) => this.#title(each));

        return [
            this.#row(APPS, appsOf("release")),
            this.#row(APPS, appsOf("destack"), DESTACK_CODE),
            this.#row(APPS, appsOf("file"), FILE_CODE),
        ].flat();
    }

    /** Write what the file lacks by kind. */
    #omissions(omitted: readonly BackupOmission[]): TableRow[] {
        const { localization } = this.#context.terminal;

        const shown = omitted.filter(({ kind }) => kind !== "event");

        return [...Map.groupBy(shown, ({ kind }) => kind)].flatMap(([kind, each]) => {
            // read how its kind is written, and count what is missing
            const { title: label, amount, reason } = BACKUP_OMISSIONS[kind];
            const count = each.reduce((total, one) => total + one.count, 0);

            // write the passwords by title, each with its number when there are several
            if (kind === "secret") {
                const lines = each.map(({ title, count: values }) => {
                    const several = localization.render(amount, { count: values });

                    return localization.list(values === 1 ? [title] : [title, several], {
                        type: "unit",
                    });
                });

                return this.#lines(localization.render(label), [
                    ...lines,
                    localization.render(reason),
                ]);
            }

            // write the others in one line
            const values =
                kind === "member" || kind === "file"
                    ? [localization.render(amount, { count })]
                    : each.map(({ title }) => title);

            return this.#row(label, values, reason);
        });
    }

    /** Write what an app may do, and whether the space isolates it. */
    #access(row: BackupInstallation): TableRow[] {
        // write each access as a request for it does
        const { access, trust } = row;
        const { localization } = this.#context.terminal;
        const lines = access.map((each) => AccessPresentation.write(each, localization));
        const texts = trust === "untrusted" ? [localization.render(ISOLATED), ...lines] : lines;

        return this.#lines(this.#title(row), texts);
    }

    /** Write the title of an app. */
    #title({ title }: BackupInstallation): string {
        return typeof title === "string"
            ? title
            : this.#context.terminal.localization.render(title);
    }

    /** Write a row of values, with what to know about them below, none without values. */
    #row(label: Message, values: readonly string[], action?: Message): TableRow[] {
        // separate them by commas alone
        const { localization } = this.#context.terminal;
        const value = localization.list(values, { type: "unit" });
        const texts = [value, ...(action === undefined ? [] : [localization.render(action)])];

        return values.length === 0 ? [] : this.#lines(localization.render(label), texts);
    }

    /** Write a row for each text, the first one with the label. */
    #lines(label: string, texts: readonly string[]): TableRow[] {
        return texts.map((text, index) => ({
            label: index === 0 ? label : "",
            cells: [Cell.plain(text)] as const,
        }));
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
