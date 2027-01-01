import { GAP, INDENT } from "../terminal/terminal.ts";
import { Account, space } from "@destack/account/object";
import { backup, installation } from "@destack/installation/object";
import { argument, type Localization, Message, t } from "@destack/locale";
import { Condition, Filter, OrderBy, Predicate, Table, TABLE } from "@destack/db";
import { type ObjectConnection } from "@destack/object/client";
import type { DeviceClient } from "@destack/object/device";
import {
    Declarable,
    Claim,
    customizable,
    type Field,
    Flag,
    type FlagContext,
    type FlagObjects,
    InputSchema,
    FlagSet,
    ObjectCalendarDisplay,
    ObjectError,
    ObjectType,
    layout,
    Layout,
    LayoutName,
    type ObjectQueryInput,
    property,
    Property,
    QueryPhase,
    QueryTime,
    RelationGraph,
    Undo,
} from "@destack/object";
import { principal } from "@destack/access";
import {
    type ObjectReference,
    ObjectTypeReference,
    RequestId,
    Scope,
    type Subject,
} from "@destack/sync";
import {
    Identifier,
    type JsonObject,
    JsonValue,
    MergePatch,
    nth,
    present,
    schema,
    type TimeScale,
    Uuid,
} from "@destack/schema";
import {
    type Command,
    type CommandBody,
    CommandOption,
    type CommandCall,
} from "../command/command.ts";
import { SentenceError, CommandFailure, Interrupt } from "../command/failure.ts";
import type { CommandContext } from "../command/context.ts";
import { root } from "../command/root.ts";
import type { Live, Terminal } from "../terminal/index.ts";

import {
    CommandFlagSet,
    INPUT_OPTION,
    LIST_OPTIONS,
    ListOptions,
    PROPERTY_OPTION,
    REVISION_OPTION,
    SEARCH_OPTION,
    VERSION_OPTION,
} from "./flag.ts";
import type { Discovery, DiscoveryEntry } from "./discovery.ts";
import { ObjectWatch } from "./status.ts";
import type { DiscoveryStore } from "@destack/object/client";
import { UNDO } from "./undo.ts";
import {
    Casing,
    type MethodKind,
    type ObjectFile,
    type PackageImplementationDescription,
} from "@destack/object";
import { Correction } from "@destack/object/error";
import { TERMINAL_SOURCE } from "../terminal/terminal.ts";
import {
    type Action,
    ActionCall,
    type ActionContext,
    Address,
    Method,
    ObjectAppearance,
    VersionId,
} from "@destack/object";
import { Cell } from "../terminal/cell.ts";
import { Frame } from "../terminal/frame.ts";
import { ExplanationList } from "../terminal/explanation.ts";
import { FeedPage } from "../terminal/display/feed.ts";
import { Pager } from "../terminal/pager.ts";
import { type Environment, FileSystemError, Pipe } from "@destack/environment";
import { MediaType } from "@destack/package/file";
import { basename, join } from "node:path";
import { CliError } from "../error/index.ts";
import { backupCommand } from "./backup.ts";

/** The kinds of the methods that edit an object. */
const EDIT_KINDS: ReadonlySet<string> = new Set(["update", "transition", "move"]);

/** The lines a terminal is taken to have when it reports none: 24, the VT100's. */
const DEFAULT_ROWS = 24;

/** How long a changed object stays marked: 2 s, time to look over from another window. */
const CHANGED_MILLISECONDS = 2000;

/** A saved layout as its row stores it. */
const SAVED_LAYOUT = schema.looseObject({
    /** The layout's name. */
    name: LayoutName,
    /** The layout's title. */
    title: Message.or(schema.string()),
    /** What the layout shows and how. */
    layout: Layout.content,
});

/** The most objects a title lookup reads, enough to name the matches of an ambiguous title. */
const TITLE_MATCHES = 10;

/** The word that calls a noun's create method beside the method's own name. */
const NEW = "new";

/** The usual name of a create method, which the word new stands for in help. */
const CREATE = "create";

/** The refusal of a title that no object has. */
const MISSING = t`Could not find the ${argument("type")} “${argument("title")}”`;

/** The refusal of an access check without a permission. */
const UNASKED = t`Say what to check, such as edit`;

/** The refusal of an edit without a value. */
const UNCHANGED = t`Nothing to change`;

/** The refusal of a title that several objects have. */
const AMBIGUOUS = t`Several ${argument("types")} are called “${argument("title")}”`;

/** The word that edits an object, listed for its method named update. */
const EDIT = "edit";

/** The name of the method the word edit calls. */
const UPDATE = "update";

/** The word that restores an object from the trash. */
const RESTORE = "restore";

/** The word that downloads an object's file. */
const DOWNLOAD = "download";

/** The word that checks a permission on an object. */
const CAN = "can";

/** The ending of a file being saved, until it is whole. */
const PARTIAL = ".partial";

/** The option confirming a removal. */
export const YES_OPTION = {
    yes: { type: "boolean", description: "Skip questions" },
} as const;

/** The option to wait until a controlled object is current, or gone after a delete. */
const WAIT_OPTION = {
    wait: { type: "boolean", description: "Wait until done" },
} as const;

/** The method kinds the singular noun's commands run: getting one object and listing them. */
const NOUN_KINDS = new Set(["get", "list"]);

/** The named value of the person signed in. */
const ME = "@me";

/** The method kinds an object's help lists first. */
const MAIN_KINDS: ReadonlySet<string> = new Set(["transition", "delete", "restore"]);

/** The method kinds editors call with edit operations, whose text people write through replace. */
const EDITOR_KINDS = new Set(["edit", "contains"]);

/** The most identifiers completion offers for a noun, one terminal screen of candidates. */
const ID_PAGE = 50;

/** A listed object type opened: its entry with the object type and the actions calling it. */
export class DiscoveryType {
    /** The entry the type was opened from. */
    readonly entry: DiscoveryEntry;
    /** The object type. */
    readonly type: ObjectType;
    /** The actions the installation declares calling the type's methods. */
    readonly actions: readonly Action[];
    /** The relations between the store's types, built lazily on first read. */
    readonly #relations: RelationGraph | (() => RelationGraph);
    /** The cached relation graph once built. */
    #builtRelations: RelationGraph | undefined;
    /** The type's properties once a command reads them. */
    #properties: Promise<Readonly<Record<string, Field>>> | undefined;

    /** Create a noun of an entry, its type, actions and relations. */
    constructor(
        entry: DiscoveryEntry,
        type: ObjectType,
        actions: readonly Action[],
        relations: RelationGraph | (() => RelationGraph),
    ) {
        // copy the entry, type, actions and relation builder
        this.entry = entry;
        this.type = type;
        this.actions = actions;
        this.#relations = relations;
    }

    /** Read the relations between the store's types, computing them once. */
    get relations(): RelationGraph {
        this.#builtRelations ??=
            typeof this.#relations === "function" ? this.#relations() : this.#relations;

        return this.#builtRelations;
    }

    /** Whether a person reads how to take a method's call back: an edit, or a move to trash. */
    offersUndo(method: string): boolean {
        const { kind } = this.type.method(method);

        return this.isUndoable(method) && (EDIT_KINDS.has(kind) || kind === "delete");
    }

    /** Whether the type's undo takes a method's call back. */
    isUndoable(method: string): boolean {
        return (
            this.type.methods["undo"] !== undefined &&
            this.type.isUndoable(method) &&
            !this.type.isDestructive(method)
        );
    }

    /** Say what a call of a batch did to an object, by its title and identifier. */
    receipt(
        method: string,
        { id, title }: { readonly id?: string | undefined; readonly title?: string | undefined },
        terminal: Terminal,
    ): string {
        // title the object, or count it without a title
        const { type } = this;
        const objects = title === undefined ? type.amount(1) : type.titled(title);

        // leave out a long identifier beside a title for a person
        const isLong = id !== undefined && title !== undefined && type.identifies(id);
        const shown = terminal.isTerminal && isLong ? undefined : id;

        return terminal.line("done", type.message(method, "success", objects), shown);
    }

    /** Read the properties people added to the type in its space, by their name in queries. */
    properties(context: CommandContext): Promise<Readonly<Record<string, Field>>> {
        this.#properties ??= this.#readProperties(context);

        return this.#properties;
    }

    /** Read the properties rows show: none before a command read them or a row has a value. */
    async rowProperties(
        rows: readonly JsonObject[],
        context: CommandContext,
    ): Promise<Readonly<Record<string, Field>>> {
        // find a row with a value
        const hasValues = rows.some((row) => {
            const values = this.type.has(customizable) ? row["properties"] : undefined;

            return JsonValue.isObject(values ?? null) && Object.keys(values ?? {}).length > 0;
        });

        return hasValues || this.#properties !== undefined ? await this.properties(context) : {};
    }

    /** Read the type's properties from its space, none for a type that takes none. */
    async #readProperties(context: CommandContext): Promise<Readonly<Record<string, Field>>> {
        // skip the read for a type that takes none
        const { type } = this;
        if (!type.has(customizable)) {
            return {};
        }

        // read them in their order
        const remote = await this.client(context);
        const where = Condition.schema.parse({ of: type.typeReference });
        const rows = await remote.list(property, { where });

        return Property.read(rows);
    }

    /** List the type's layouts with those its space saved, for the type and for people alike. */
    async layouts(remote: ObjectConnection): Promise<Layout[]> {
        const rows = DiscoveryType.#savesLayouts(remote) ? await this.#saved(remote) : [];

        return Layout.under(this.type.layouts, schema.array(SAVED_LAYOUT).parse(rows));
    }

    /** Read the rows of the layouts a space saved for the type. */
    async #saved(remote: ObjectConnection): Promise<readonly JsonObject[]> {
        const where = Condition.schema.parse({ of: this.type.typeReference });

        return await remote.list(layout, { where });
    }

    /** Report whether a connection's scope saves layouts, which only a space does. */
    static #savesLayouts(remote: ObjectConnection): boolean {
        return space.identifies(scopeOf(remote));
    }

    /** Save a layout in the type's space under a title, in place of the one saved under it. */
    async save(shown: Layout, title: string, remote: ObjectConnection): Promise<void> {
        // refuse objects outside a space, such as an account's
        if (!DiscoveryType.#savesLayouts(remote)) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--save' is invalid: '${this.plural}' are in no space, which saves layouts`,
            );
        }

        // find the layout saved under the title
        const { name: _name, title: _title, icon: _icon, isStart: _isStart, ...stored } = shown;
        const of = this.type.typeReference;
        const rows = await this.#saved(remote);
        const saved = rows.find((row) => row["title"] === title);
        if (saved !== undefined) {
            const id = present(saved["id"], "a saved layout's id");
            const change = MergePatch.diff(
                Layout.content,
                Layout.content.parse(saved["layout"]),
                stored,
            );
            await remote.run(layout, "update", { id, title, layout: change });

            return;
        }

        // name a new one by its title's words without accents, such as `my-plans`
        const words = title.normalize("NFKD").toLowerCase().replaceAll(/\p{M}/gu, "");
        const name = LayoutName.safeParse((words.match(/[a-z0-9]+/gu) ?? []).join("-"));
        const taken = [...this.type.layouts, ...rows].map((each) => each["name"]);
        if (!name.success) {
            throw CliError.of(
                "USAGE_INVALID",
                `layout title '${title}' is invalid: takes a letter from a to z or a digit`,
            );
        } else if (taken.includes(name.data)) {
            throw CliError.of(
                "USAGE_INVALID",
                `layout '${name.data}' is invalid: '${this.plural}' offer it, so give another title`,
            );
        }

        // save it under the name
        await remote.run(layout, "create", { of, name: name.data, title, layout: stored });
    }

    /** Read the singular word. */
    get name(): string {
        return this.entry.name;
    }

    /** Read the plural word, which lists. */
    get plural(): string {
        return this.entry.plural;
    }

    /** Read the qualifier. */
    get qualifier(): string {
        return this.entry.qualifier;
    }

    /** The store running the installation. */
    get store(): DiscoveryStore {
        return this.entry.store;
    }

    /** The package listing the type. */
    get package(): PackageImplementationDescription {
        return this.entry.package;
    }

    /** Open a client of the type's objects, at the store of an object's scope when given. */
    client(context: CommandContext, scope?: string): Promise<ObjectConnection> {
        return this.entry.client(context, scope);
    }

    /** Replicate the type's objects with those its rollups count, until the command ends. */
    async replica(
        context: CommandContext,
        remote: ObjectConnection,
    ): Promise<DeviceClient<{ readonly type: ObjectType }>> {
        const [, ...counted] = this.relations.withRollups([this.type]);
        const objects = Object.fromEntries(counted.map((type) => [type.name, type]));

        return await this.entry.replica(context, { ...objects, type: this.type }, remote);
    }

    /** Watch the object a call returned, else its target, at the store holding it. */
    async watch(
        result: unknown,
        target: string | undefined,
        remote: ObjectConnection,
        context: CommandContext,
    ): Promise<ObjectWatch> {
        // read the object's identifier
        const returned = schema.looseObject({ id: schema.string() }).safeParse(result);
        const id = returned.success
            ? returned.data.id
            : present(target, `the ${this.name} to watch`);

        // follow it through the type's replica
        const objects = await this.replica(context, remote);

        return new ObjectWatch(this.type, objects, id, context);
    }

    /** Read who runs a command's action, where and when. */
    async context(context: CommandContext, remote: ObjectConnection): Promise<ActionContext> {
        return {
            subject: (await context.login())?.subject,
            scope: scopeOf(remote),
            installation: this.package.installation?.id,
            moment: {
                now: context.environment.clock.now(),
                timeZone: context.terminal.timeZone,
            },
        };
    }

    /** Build the commands of its objects: create, and per object get, methods and actions. */
    command(): CommandBody {
        const command = objectCommand(this);

        return this.entry.isOf(backup.typeReference) ? backupCommand(this, command) : command;
    }

    /** Build the command that lists its rows, an identifier or a key leading to one object. */
    list(): CommandBody {
        // combine the object and list commands without evaluating lazy getters upfront
        const object = this.command();
        const list = listCommand(this);
        const { target } = object;
        const isSearchable = this.type.declared.searchable !== undefined;
        const listed = target && {
            ...target,
            // leave every restriction to the list, which refuses an unknown field
            isValue: (word: string) =>
                target.isValue?.(word) !== false &&
                !Filter.isCompact(word) &&
                (!isSearchable || word.startsWith("@") || this.#isAddress(word)),
        };

        return {
            get commands() {
                return object.commands ?? {};
            },
            ...(listed === undefined ? {} : { target: listed }),
            ...(list.isJson === undefined ? {} : { isJson: list.isJson }),
            ...(list.rest === undefined ? {} : { rest: list.rest }),
            get options() {
                return list.options ?? {};
            },
            ...(list.run === undefined ? {} : { run: list.run }),
        };
    }

    /** Find the name of the type's method of a method kind, refusing a type without one. */
    method(kind: MethodKind): string {
        // find the one method of the kind, refusing none and several
        const methods = Object.entries(this.type.methods).filter(([, method]) =>
            Method.isRouted(method),
        );
        const [found, other] = methods.filter(([, method]) => method.kind === kind);
        if (found === undefined) {
            throw CliError.of("METHOD_NOT_FOUND", `${kind} method of '${this.plural}' not found`);
        } else if (other !== undefined) {
            throw CliError.of(
                "METHOD_INVALID",
                `${kind} method of '${this.plural}' is invalid: several match`,
            );
        }

        return found[0];
    }

    /** Find an object by its identifier, live number, key, title or address, with its store. */
    async find(
        value: string,
        context: CommandContext,
    ): Promise<{ readonly remote: ObjectConnection; readonly row: JsonObject }> {
        // read @me as the person, where the type is theirs
        const { type } = this;
        const me = value === ME ? await context.me() : undefined;
        if (me !== undefined && type.identifies(me)) {
            return await this.#read(await this.client(context), me, value, context);
        }
        // get an object by its universe-wide name, where its owner keeps it
        else if (value.startsWith("@") && Claim.isUniversal(type)) {
            const holder = await Claim.identify(type, await context.claims(), value);
            if (holder === undefined) {
                const error = ObjectError.of(
                    "REFERENCE_NOT_FOUND",
                    `'${this.type.name}' with key '${value}' not found`,
                );
                throw this.missing(value, error, context);
            }
            const home = await this.client(context, this.entry.home(holder.scope));

            return await this.#read(home, holder.id, value, context);
        }
        // get an object by its address, unless the type's key takes the value
        else if (value.startsWith("@") && type.keySchema?.safeParse(value).success !== true) {
            const object = await this.#addressed(value, context);
            if (object.type !== type.name) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `address '${value}' is invalid: must locate type '${type.name}', not ${object.type}`,
                );
            }

            const store = await this.client(context, object.scope);

            return await this.#read(store, object.id, value, context);
        }

        // get the object by an identifier, a live number or a key, which its get method resolves
        const remote = await this.client(context);
        const address = type.address.parse(value);
        if (address !== undefined) {
            const read = this.#read(remote, address, value, context);
            const found = await read.catch((error: unknown) => {
                // try a title where no object has the key
                const isKey =
                    !type.identifies(address) && type.address.identify(address) === type.keyed;
                const isTitled = isKey && this.#title !== undefined;
                if (isTitled && new CommandFailure(error).code === "NOT_FOUND") {
                    return undefined;
                }
                throw error;
            });
            if (found !== undefined) {
                return found;
            }
        }

        // find the one object titled so
        return { remote, row: await this.#titled(remote, value, context) };
    }

    /** Get an object, and refuse a missing one by the words of the person. */
    async #read(
        remote: ObjectConnection,
        id: string,
        value: string,
        context: CommandContext,
    ): Promise<{ readonly remote: ObjectConnection; readonly row: JsonObject }> {
        return await this.get(remote, id).catch((error: unknown) => {
            const isMissing = new CommandFailure(error).code === "NOT_FOUND";
            throw isMissing ? this.missing(value, error, context) : error;
        });
    }

    /** Refuse a missing object: a sentence for a person, the cause for a program. */
    missing(value: string, cause: unknown, { terminal }: CommandContext): unknown {
        // write the type in the singular
        const type = plain({ ...this.type.source.title, values: { count: 1 } });
        const sentence = { ...MISSING, values: { type, title: value } };

        return terminal.isTerminal
            ? new SentenceError(sentence, `destack ${this.plural}`, cause, "")
            : cause;
    }

    /** Label an object by its noun and title, else its noun and id. */
    async label(object: ObjectReference, context: CommandContext): Promise<string> {
        // read the object at the store of its scope
        const remote = await this.client(context, object.scope);
        try {
            const { row } = await this.get(remote, object.id);

            return `${this.name} ${ObjectAppearance.label(this.type, row, context.terminal.localization)}`;
        } catch (error) {
            // write the type and id of an object the person cannot read
            if (new CommandFailure(error).code === "NOT_FOUND") {
                return `${this.name} ${object.id}`;
            }
            throw error;
        }
    }

    /** Get an object's row through the type's get method at a store, now or at a version. */
    async get(
        remote: ObjectConnection,
        id: string,
        at?: VersionId,
    ): Promise<{ readonly remote: ObjectConnection; readonly row: JsonObject }> {
        const moment = at === undefined ? {} : { at };
        const row = await remote.run(this.type, this.method("get"), { id, ...moment });

        return { remote, row: schema.jsonObject().parse(row) };
    }

    /** Resolve the object at an address, a space at its account's address too. */
    async #addressed(value: string, context: CommandContext): Promise<ObjectReference> {
        const { object } = await context.resolve(Address.parse(value));
        const isSpace = this.entry.isOf(space.typeReference);

        return isSpace && object.type === "account"
            ? space.reference(object.id, Account.home(object.id))
            : object;
    }

    /** Find the one object of a title at a store, ignoring case. */
    async #titled(
        remote: ObjectConnection,
        value: string,
        context: CommandContext,
    ): Promise<JsonObject> {
        // find the objects titled so
        const title = this.requireTitle(value);
        const where = Condition.schema.parse({ [title]: { ilike: Predicate.literal(value) } });
        const live = await remote.list(this.type, { where, limit: TITLE_MATCHES });

        // look in the trash where none is live
        const isTrashable = live.length === 0 && this.type.lifecycle.trashable !== undefined;
        const trashed = { where, limit: TITLE_MATCHES, ...QueryPhase.only("trashed") };
        const named = isTrashable ? await remote.list(this.type, trashed) : live;
        const rows = named.length > 0 ? named : await this.#findByTime(remote, value, context);
        const [row] = rows;

        // refuse no match and several matches, listing each match
        if (row === undefined) {
            const missing = `${this.name} '${value}' not found`;
            const error = ObjectError.of(
                "OBJECT_NOT_FOUND",
                this.type.presentation.time === undefined
                    ? `${missing}: pass an identifier or a title, as '${this.plural}' lists them`
                    : `${missing}: pass an identifier, a title or a time, as '${this.plural}' lists them`,
            );
            throw this.missing(value, error, context);
        } else if (rows.length > 1) {
            const ids = rows.map(
                (each) => schema.looseObject({ id: schema.string() }).parse(each).id,
            );
            const error = CliError.of(
                "USAGE_INVALID",
                `${this.name} '${value}' is invalid: '${ids.join("', '")}' have this title, so pass an identifier`,
            );
            throw context.terminal.isTerminal ? this.#several(value, rows, error, context) : error;
        }

        return row;
    }

    /** Write the word that finds an object in a command, a number without its "#". */
    word(row: JsonObject): string {
        return Flag.quote(ObjectAppearance.word(this.type, row).replace(/^#/u, ""));
    }

    /** List the objects of one title to a person, by number or identifier and time. */
    #several(
        value: string,
        rows: readonly JsonObject[],
        cause: unknown,
        context: CommandContext,
    ): SentenceError {
        // write the word and the time of each
        const { terminal, environment } = context;
        const now = environment.clock.now();
        const { time = "createdAt" } = this.type.presentation;
        const instantOf = (row: JsonObject) => schema.number().safeParse(row[time]).data;
        const shared = Cell.shared(rows.flatMap((row) => instantOf(row) ?? []));
        const lines = rows.map((row) => {
            // write the word and the moment
            const instant = instantOf(row);
            const word = ObjectAppearance.word(this.type, row);
            const moment =
                instant === undefined
                    ? ""
                    : Cell.moment(instant, terminal, now, Cell.precision(instant, shared));

            return `${word}${GAP}${terminal.style("dim", moment)}`.trimEnd();
        });

        // suggest the first one
        const types = plain({ ...this.type.source.title, values: { count: rows.length } });
        const sentence = { ...AMBIGUOUS, values: { types, title: value } };

        return new SentenceError(
            sentence,
            `destack ${this.name} ${this.word(nth(rows, 0))}`,
            cause,
            lines.join(`\n${INDENT}`),
        );
    }

    /** Find the objects a time names, such as yesterday 18:00. */
    async #findByTime(
        remote: ObjectConnection,
        value: string,
        context: CommandContext,
    ): Promise<JsonObject[]> {
        // skip a type that no time names
        const { time } = this.type.presentation;
        if (time === undefined) {
            return [];
        }

        // compare each object's time in every form
        const { localization } = context.terminal;
        const now = context.environment.clock.now();
        const word = value.toLowerCase();
        const rows = await remote.list(this.type, {});

        return rows.filter((row) => {
            const at = schema.number().parse(row[time]);
            const names = [
                ObjectAppearance.title(this.type, row, localization),
                Cell.moment(at, context.terminal, now),
                Cell.moment(at, context.terminal, now, "second"),
            ];

            return names.some((name) => name.toLowerCase() === word);
        });
    }

    /** The title field where it takes text, absent for a type without one. */
    get #title(): string | undefined {
        const { title } = this.type.presentation;

        return title !== undefined && this.type.fields[title]?.type === "string"
            ? title
            : undefined;
    }

    /** Read the text field a value finds objects by, refusing a type without a text title. */
    requireTitle(value: string): string {
        // read the title field where it takes text
        const { type } = this;
        const title = this.#title;
        if (title !== undefined) {
            return title;
        }
        // ask for a number or an identifier where the type numbers its objects
        else if (type.numbering?.identifier === "live") {
            throw CliError.of(
                "USAGE_INVALID",
                `identifier '${value}' is invalid: pass a number or an identifier, as '${this.plural}' lists them`,
            );
        }
        // ask for an identifier elsewhere
        else {
            throw CliError.of(
                "USAGE_INVALID",
                `identifier '${value}' is invalid: pass an identifier, as '${this.plural}' lists them`,
            );
        }
    }

    /** Report whether a word is an exact address, or a page's with the identifier last. */
    #isAddress(word: string): boolean {
        const address = this.type.address.parse(word);

        return address !== undefined && (address === word || this.type.identifies(address));
    }

    /** Locate an object by a value, as `find` finds it: the store holding it and its identifier. */
    async locate(
        value: string,
        context: CommandContext,
    ): Promise<{ readonly remote: ObjectConnection; readonly id: string }> {
        // take an identifier at the type's store, else read the found row's
        if (this.type.identifies(value)) {
            return { remote: await this.client(context), id: value };
        }
        const { remote, row } = await this.find(value, context);

        return { remote, id: schema.looseObject({ id: schema.string() }).parse(row).id };
    }
}

/** Read the lifecycle phase a list selects alone, none for the live rows. */
function listPhase(given: string | undefined): QueryPhase | undefined {
    // refuse a phase the engine does not select
    const phase = QueryPhase.safeParse(given);
    if (given !== undefined && !phase.success) {
        throw CliError.of(
            "USAGE_INVALID",
            `--'phase' '${given}' is invalid: must be trashed, archived or template`,
        );
    }

    return phase.data;
}

/** Read the version `--at` gives, refusing one to follow. */
function versionOf(options: CommandCall["options"]): VersionId | undefined {
    // skip a read of now
    const given = CommandOption.string(options["at"], "at");
    if (given === undefined) {
        return undefined;
    }

    // refuse what is no version, and following one
    const version = VersionId.safeParse(given);
    if (!version.success) {
        throw CliError.of(
            "USAGE_INVALID",
            `option '--at' '${given}' is invalid: must be the identifier of a revision or a checkpoint`,
        );
    } else if (options["watch"] === true) {
        throw CliError.of(
            "USAGE_INVALID",
            "option '--watch' is invalid: a version does not change",
        );
    }

    return version.data;
}

/** Read the flags that filter a list, `--at` being the version it is read at. */
function listFlags(noun: DiscoveryType): FlagSet {
    return FlagSet.filter(noun.type, noun.relations).without(Object.keys(VERSION_OPTION));
}

/** Build the command that lists a noun's rows, once or live. */
function listCommand(noun: DiscoveryType): CommandBody {
    return {
        isJson: true,
        rest: { name: "filter", usage: "field:value" },
        get options() {
            // offer a search where the type is searchable
            const searched = noun.type.declared.searchable === undefined ? {} : SEARCH_OPTION;

            return {
                ...CommandFlagSet.options(listFlags(noun)),
                ...(noun.type.has(customizable) ? PROPERTY_OPTION : {}),
                ...LIST_OPTIONS,
                ...VERSION_OPTION,
                ...searched,
            };
        },
        async run(call, context) {
            // read the flags where the command acts, @me as the person
            const { isJson: json, options } = call;
            const remote = await noun.client(context);
            const acting = await noun.context(context, remote);
            const flags = await flagSetOf(noun, listFlags(noun), remote, context);
            const list = new ListOptions(noun.type, noun.relations, call, flags);

            // build the query from the filter words, the flags, --where and --search
            const where = await list.condition();
            const orderBy = await list.order();
            const limit = CommandOption.count(options["limit"], "limit");
            const phase = listPhase(CommandOption.string(options["phase"], "phase"));
            const at = versionOf(options);
            const past = at === undefined ? {} : { at };
            const query = {
                ...(phase === undefined ? {} : QueryPhase.only(phase)),
                ...(where === undefined ? {} : { where: Condition.schema.parse(where) }),
                ...(orderBy === undefined ? {} : { orderBy }),
                ...(limit === undefined ? {} : { limit }),
            };

            // shape a layout: its fields from --fields, its query and its window bound to now
            const named = await list.columns();
            const groupBy = await list.groups();
            const shape = (shown: Layout): Shaped => {
                // draw the named fields as a table, or in a feed's lines
                const isTable = named !== undefined && shown.display.kind !== "feed";
                const display = isTable ? { kind: "table" as const, fields: named } : shown.display;
                const now = context.environment.clock.now();
                const { timeZone } = context.environment;
                const window =
                    display.kind === "calendar"
                        ? ObjectCalendarDisplay.month(now, timeZone)
                        : undefined;

                // drop a time grouping --sort replaces
                const { groupBy: _groupBy, ...ungrouped } = shown;
                const hasGroups =
                    orderBy === undefined || Layout.isPeriodSorted({ ...shown, orderBy });
                const drawn = {
                    ...(hasGroups ? shown : ungrouped),
                    display,
                    ...(named === undefined ? {} : { fields: named }),
                };
                const narrowed = noun.type.narrow(drawn, query, acting, window);
                const laidOut = QueryTime.bind(narrowed, acting.moment);

                return { layout: drawn, window, query: laidOut };
            };
            const chosen = chosenLayout(
                noun,
                await noun.layouts(remote),
                CommandOption.string(options["layout"], "layout"),
                context.terminal.localization,
            );
            const shaped = shape(
                arrangedLayout(
                    noun,
                    chosen,
                    CommandOption.string(options["display"], "display"),
                    groupBy,
                ),
            );
            // read whether a filter hides objects, the layout's own only where any exist
            const isHiding = async () =>
                phase !== undefined ||
                where !== undefined ||
                (shaped.query.where !== undefined &&
                    (await remote.list(noun.type, { limit: 1, ...past })).length > 0);
            const draw = async (rows: readonly JsonObject[]) => {
                if (json) {
                    return JSON.stringify(rows);
                }

                // tell a person why a list is empty
                const frame = await Frame.of(context, noun, rows, acting, named, at);
                const isEmpty = rows.length === 0 && context.terminal.isTerminal;

                // leave out how to add one where the noun has a command of its own
                const isCommand = Object.hasOwn(root.commands ?? {}, noun.name);

                return isEmpty
                    ? frame.empty(noun.type, noun.name, await isHiding(), !isCommand)
                    : frame.draw(rows, shaped.layout, noun.type, shaped.window);
            };
            const appended = async (rows: readonly JsonObject[]) =>
                json
                    ? FeedPage.ordered(rows)
                          .map((row) => JSON.stringify(row))
                          .join("\n")
                    : FeedPage.draw(
                          await Frame.of(context, noun, rows, acting, named),
                          rows,
                          shaped.layout,
                          noun.type,
                      );

            // save what is shown for the space, with its order and its filter for each reader
            const title = CommandOption.string(options["save"], "save");
            if (title !== undefined) {
                const lasting = await list.condition("variable");
                const filters = [shaped.layout.where, lasting].filter((each) => each !== undefined);
                const [only] = filters;
                const joined = filters.length > 1 ? { AND: filters } : only;
                const saved: Layout = {
                    ...shaped.layout,
                    ...(joined === undefined ? {} : { where: Condition.schema.parse(joined) }),
                    ...(orderBy === undefined ? {} : { orderBy: OrderBy.schema.parse(orderBy) }),
                };
                await noun.save(saved, title, remote);
            }

            // page the rows under the keys on a terminal, else print them after every change
            const { terminal } = context;
            if (options["watch"] === true) {
                const live = terminal.live(json);
                using interrupted = new Interrupt(context.environment.process);
                // append each new event of a feed as it arrives, as tail -f follows a file
                if (shaped.layout.display.kind === "feed") {
                    let previous = new Set<string>();
                    for await (const rows of watch(
                        noun,
                        shaped.query,
                        remote,
                        interrupted.signal,
                        context,
                    )) {
                        // print only the events outside the previous window, which held every older one printed
                        const printed = previous;
                        const fresh = rows.filter((row) => !printed.has(Frame.key(row["id"])));
                        previous = new Set(rows.map((row) => Frame.key(row["id"])));
                        if (fresh.length > 0) {
                            await terminal.print(await appended(fresh));
                        }
                    }
                }
                // page the rows under the keys on a terminal
                else if (terminal.isTerminal && terminal.process.stdin.isTerminal && !json) {
                    await page({
                        shaped,
                        shape,
                        noun,
                        remote,
                        live,
                        context,
                        signal: interrupted.signal,
                    });
                } else {
                    for await (const rows of watch(
                        noun,
                        shaped.query,
                        remote,
                        interrupted.signal,
                        context,
                    )) {
                        await live.show(await draw(rows));
                    }
                }
                interrupted.require();
            }
            // print the rows once, nothing for a program when there are none
            else {
                const drawn = await draw(
                    await remote.list(noun.type, { ...shaped.query, ...past }),
                );
                if (drawn !== "") {
                    await terminal.print(drawn);
                }
            }
        },
    };
}

/** A layout shaped for a list: its display, its calendar window and the query reading its rows. */
interface Shaped {
    /** The layout drawn, its fields from --fields. */
    readonly layout: Layout;
    /** The month a calendar shows, absent for other layouts. */
    readonly window: TimeScale | undefined;
    /** The query reading the layout's rows. */
    readonly query: Pick<ObjectQueryInput, "where" | "orderBy" | "limit">;
}

/** Page followed rows under a terminal's keys: move, filter, switch layouts and run actions. */
async function page(paging: {
    readonly shaped: Shaped;
    readonly shape: (layout: Layout) => Shaped;
    readonly noun: DiscoveryType;
    readonly remote: ObjectConnection;
    readonly live: Live;
    readonly context: CommandContext;
    readonly signal: AbortSignal;
}): Promise<void> {
    // follow the layout's rows and read the keys at once
    const { shape, noun, remote, live, context, signal } = paging;
    const { terminal } = context;
    const { type } = noun;
    const reading = new AbortController();
    const keys = terminal.prompt.keys(reading.signal);
    let shaped = paging.shaped;
    let following = new AbortController();
    const follow = () =>
        watch(noun, shaped.query, remote, AbortSignal.any([signal, following.signal]), context);
    let followed = follow();
    let rows: readonly JsonObject[] = [];
    const acting = await noun.context(context, remote);

    // follow whether the store answers, with the rows' replica
    const { $sync } = await noun.replica(context, remote);
    const connections = $sync.watch(reading.signal);
    let connection = $sync.value.connection.status;
    let nextConnection = connections.next();

    // start on the first rows
    let frame = await Frame.of(context, noun, rows, acting);
    let pager = Pager.start(type, noun.actions, await noun.layouts(remote));
    let changed: ReadonlySet<string> = new Set();
    let settled: Promise<void> | undefined;
    let isFirst = true;
    const pageOf = (fitted: Frame) =>
        fitted.page(fitted.titled(rows, type, pager.filter), shaped.layout, type, shaped.window);
    let nextRows = followed.next();
    let nextKey = keys.next();
    try {
        for (;;) {
            // wait for the next rows or key
            const event = await Promise.race([
                nextRows.then((read) => ({ kind: "rows", read }) as const),
                nextKey.then((read) => ({ kind: "key", read }) as const),
                nextConnection.then((read) => ({ kind: "connection", read }) as const),
                ...(settled === undefined
                    ? []
                    : [settled.then(() => ({ kind: "settled" }) as const)]),
            ]);
            const height = (terminal.rows ?? DEFAULT_ROWS) - 1;

            // take new rows and their frame, ending with them
            if (event.kind === "rows") {
                if (event.read.done === true) {
                    return;
                }
                // mark the objects that are new or changed since the last rows
                const before = new Map(rows.map((row) => [Frame.key(row["id"]), row]));
                rows = event.read.value;
                const isChanged = (row: JsonObject) =>
                    !JsonValue.equals(before.get(Frame.key(row["id"])), row);
                changed = new Set(
                    isFirst ? [] : rows.filter(isChanged).map((row) => Frame.key(row["id"])),
                );
                isFirst = false;
                settled =
                    changed.size === 0
                        ? undefined
                        : context.environment.clock.sleep(CHANGED_MILLISECONDS);

                // draw them in a new frame, and read the next
                frame = await Frame.of(context, noun, rows, acting);
                nextRows = followed.next();
            }
            // stop marking them after a moment
            else if (event.kind === "settled") {
                changed = new Set();
                settled = undefined;
            }
            // take the connection's status, ending with its replica
            else if (event.kind === "connection") {
                if (event.read.done === true) {
                    return;
                }
                connection = event.read.value.connection.status;
                nextConnection = connections.next();
            }
            // end with the keys, else answer the key
            else if (event.read.done === true) {
                return;
            } else {
                nextKey = keys.next();
                const drawn = pageOf(Pager.fit(frame));
                const answered = pager.press(event.read.value, drawn, shaped.layout, frame, height);
                pager = answered.pager;
                const { step } = answered;

                // quit, follow another layout's rows, or run a command on its targets
                if (step.kind === "quit") {
                    return;
                } else if (step.kind === "layout") {
                    following.abort();
                    await followed.return(undefined);
                    following = new AbortController();
                    shaped = shape(step.layout);
                    isFirst = true;
                    followed = follow();
                    nextRows = followed.next();
                } else if (step.kind === "run") {
                    pager = pager.told(
                        await ran(noun, step.action, step.targets, step.input, remote, context),
                    );
                }
            }

            // draw the page under the pager
            await live.show(
                pager.draw(
                    { page: pageOf, layout: shaped.layout, changed, connection },
                    frame,
                    height,
                ),
            );
        }
    } finally {
        reading.abort();
        following.abort();
        await keys.return(undefined);
        await followed.return(undefined);
        await connections.return(undefined);
    }
}

/** Run an action's call on each target, telling what it did or why it failed. */
async function ran(
    noun: DiscoveryType,
    action: Action,
    targets: readonly JsonObject[],
    input: JsonObject,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<string> {
    // call the method once per target, stopping at the first refusal
    const title = context.terminal.localization.render(action.title);
    const acting = await noun.context(context, remote);
    const call = present(action.call, `the call of action '${action.name}'`);
    try {
        for (const target of targets) {
            const id = schema.string().parse(target["id"]);
            const values = { ...input, ...targetOf(noun, call, remote, id) };
            await invoke(noun, call, remote, values, acting, context);
        }
    } catch (error) {
        return `${title} failed: ${error instanceof Error ? error.message : String(error)}`;
    }

    return `${title}: ${targets.length} ${targets.length === 1 ? call.object.name : call.object.plural}`;
}

/** Read the scope a connection calls in, the universe without one. */
function scopeOf(remote: ObjectConnection): string {
    return remote.scope ?? Scope.universe.id;
}

/** Read the value of the object an action's call acts on or under, by its identifier. */
function targetOf(
    noun: DiscoveryType,
    call: ActionCall,
    remote: ObjectConnection,
    id: string,
): JsonObject {
    // take the object a call acts on
    if (call.target !== undefined) {
        return { [call.target]: call.object.policy.reference(scopeOf(remote), id) };
    }
    // take the host an attachment's call acts under
    else if (call.parent !== undefined) {
        return { [call.parent]: [noun.type.policy.reference(scopeOf(remote), id)] };
    }
    // take neither
    else {
        return {};
    }
}

/** Run an action's call on values, reading the rows it needs, and answer its last result. */
async function invoke(
    noun: DiscoveryType,
    call: ActionCall,
    remote: ObjectConnection,
    values: JsonObject,
    acting: ActionContext,
    context: CommandContext,
): Promise<JsonValue> {
    // declare the types the call's inputs take, as the store describes them
    const inputTypes = await Promise.all(
        call.inputs
            .flatMap((input) => {
                const types = input.type.kind === "object" ? input.objectTypes(values) : "any";

                return types === "any" ? [] : types;
            })
            .map((each) => noun.entry.type(each)),
    );
    const typeOf = (reference: ObjectTypeReference) =>
        present(
            inputTypes.find((each) => each.isTypeOf(reference)),
            `the type ${ObjectTypeReference.key(reference)}`,
        );

    // require the revision given, and take each object and person by identifier as its reference
    const { revision } = values;
    const required = revision === undefined ? {} : { revision };
    const referred = Object.fromEntries(
        call.inputs.flatMap((input) => {
            // leave out an input nobody gave
            const { name, type: takes } = input;
            const value = values[name];
            if (value === undefined) {
                return [];
            }

            // take a person by identifier
            if (typeof value === "string" && takes.kind === "person") {
                return [[name, principal.user.reference(Scope.universe.id, value)]];
            }
            // find an object's type by its identifier's prefix, refusing an input of any type
            else if (typeof value === "string" && takes.kind === "object") {
                const types = input.objectTypes(values);
                const candidates = types === "any" ? [] : types.map(typeOf);
                const type = present(
                    candidates.find((each) => each.idSchema.safeParse(value).success),
                    `the type of '${value}' for input '${name}': give its full reference`,
                );

                return [[name, type.policy.reference(scopeOf(remote), value)]];
            }

            return [[name, value]];
        }),
    );

    // call the method for each target, as the person, reading the rows it needs
    const calls = await call.calls(
        { values: JsonValue.object(referred) },
        {
            context: acting,
            typeOf,
            read: async (type, references) =>
                remote.list(type, { where: { id: { in: references.map(({ id }) => id) } } }),
        },
    );
    const discovery = await context.discovery();
    let result: JsonValue = null;
    for (const { scope, input } of calls) {
        // run each call at the store of its scope, such as a space's own relationships
        const called =
            scope === undefined || scope === remote.scope
                ? remote
                : await discovery
                      .at(scope, call.object.typeReference, noun.entry)
                      .client(context, scope);
        const requestId = RequestId.create(context.environment);
        const isUndoable = noun.type === call.object && noun.isUndoable(call.method);
        result = await called.run(call.object, call.method, {
            ...input,
            ...required,
            ...(isUndoable ? { requestId } : {}),
        });

        // remember the change
        if (call.object.method(call.method).mutates) {
            const changed = idOf(input) ?? idOf(result);
            const object =
                isUndoable && changed !== undefined
                    ? call.object.reference(scopeOf(called), changed)
                    : undefined;
            await context.setLastChange(object && { object, request: requestId });
        }
    }

    return result;
}

/** Pick the layout a list asks for by name, else the type's default. */
function chosenLayout(
    noun: DiscoveryType,
    offered: readonly Layout[],
    name: string | undefined,
    localization: Localization,
): Layout {
    // take the layout by its name, else by its title, else the default as the space saved it
    const titled = (each: Layout) =>
        typeof each.title === "string" ? each.title : localization.render(each.title);
    const wanted = name ?? noun.type.layout.name;
    const chosen =
        offered.find((each) => each.name === wanted) ??
        offered.find((each) => titled(each) === wanted) ??
        (name === undefined ? noun.type.layout : undefined);

    // refuse a layout the type does not offer, listing those it does
    if (chosen === undefined) {
        const names = offered.map((each) => each.name).join(", ");
        throw CliError.of(
            "USAGE_INVALID",
            `layout '${name}' is invalid: '${noun.plural}' offer '${names}'`,
        );
    }

    return chosen;
}

/** Change a layout by --display and --group, as a person's change to a layout does. */
function arrangedLayout(
    noun: DiscoveryType,
    chosen: Layout,
    asked: string | undefined,
    groups: readonly string[] | undefined,
): Layout {
    // take the type's display of the kind asked, refusing one it does not offer
    const display =
        asked === undefined ? undefined : noun.type.displays.find((each) => each.kind === asked);
    if (asked !== undefined && display === undefined) {
        const offered = noun.type.displays.map((each) => each.kind).join(", ");
        throw CliError.of(
            "USAGE_INVALID",
            `layout '${asked}' is invalid: '${noun.plural}' draw as '${offered}'`,
        );
    }

    // group a board by its type's state where nothing else groups it
    const state = Frame.state(noun.type);
    const isUngrouped = display?.kind === "board" && (chosen.groupBy ?? []).length === 0;
    const fields = groups ?? (isUngrouped && state !== undefined ? [state] : undefined);
    const groupBy = fields?.map((field) => ({ field, by: "value" }));

    // apply both, refusing a board left without a field grouping it
    const arranged = Layout.safeParse({
        ...chosen,
        ...(display === undefined ? {} : { display }),
        ...(groupBy === undefined ? {} : { groupBy }),
    });
    if (!arranged.success) {
        throw CliError.of(
            "USAGE_INVALID",
            `layout '${chosen.name}' is invalid: a board groups its objects, so give --group <fields>`,
        );
    }

    return arranged.data;
}

/** Build the commands of a noun's objects: create, and per object get, methods and actions. */
function objectCommand(noun: DiscoveryType): CommandBody {
    let builtCommands: Readonly<Record<string, Command>> | undefined;
    const scopeCommands = (): Readonly<Record<string, Command>> => {
        if (builtCommands !== undefined) {
            return builtCommands;
        }

        // call the methods of the scope without an object, such as the noun's create
        const methods = Object.entries(noun.type.methods).filter(
            ([, method]) =>
                Method.isRouted(method) &&
                !NOUN_KINDS.has(method.kind) &&
                !EDITOR_KINDS.has(method.kind),
        );
        const creates = methods.filter(([, method]) => method.target === "scope");

        // split the actions by whether they call on an object or on the scope
        const onScope = noun.actions.filter(
            ({ call }) => call !== undefined && call.target === undefined,
        );

        // call the type's create method by the word new too, unless a method or an action has the word
        const created = creates.find(([, method]) => method.kind === "create");
        const isTaken =
            creates.some(([name]) => name === NEW) || onScope.some((action) => action.verb === NEW);
        const added: [string, Command][] =
            created === undefined || isTaken
                ? []
                : [[NEW, { ...methodCommand(noun, created[0], undefined), section: "main" }]];

        // build scope commands on first read so listing skips constructing create/action commands
        builtCommands = Object.fromEntries([
            // list a method named create under the word new alone, taking both words
            ...creates.map(([name]): [string, Command] => [
                Casing.kebab(name),
                {
                    ...methodCommand(noun, name, undefined),
                    ...(name === CREATE && added.length > 0 ? { isHidden: true } : {}),
                },
            ]),
            ...added,
            ...onScope.map((action): [string, Command] => [
                action.verb,
                actionCommand(noun, action, undefined),
            ]),
        ]);

        return builtCommands;
    };

    return {
        get commands() {
            return scopeCommands();
        },
        // call the methods and actions of one object, getting it without either
        target: {
            name: "id",
            // leave filter words to the list
            isValue: (word) => {
                // take a restriction of a property too, whose name only its space knows
                const aliases = FlagSet.fields(noun.type, noun.relations).aliases(TERMINAL_SOURCE);
                const isProperty = noun.type.has(customizable) && Filter.isCompact(word);

                return !isProperty && !Filter.isRestriction(word, new Set(aliases.keys()));
            },
            // offer the identifiers of the first page of objects
            complete: async (context) => {
                const rows = await (await noun.client(context)).list(noun.type, { limit: ID_PAGE });

                return rows.map((row) => schema.string().parse(row["id"]));
            },
            command: (id) => {
                // select per-object routed methods and actions when a target id is addressed
                const called = Object.entries(noun.type.methods).filter(
                    ([, method]) =>
                        Method.isRouted(method) &&
                        !NOUN_KINDS.has(method.kind) &&
                        !EDITOR_KINDS.has(method.kind) &&
                        method.target !== "scope",
                );
                const onObject = noun.actions.filter(({ call }) => call?.target !== undefined);
                // edit under the word edit too, unless a method or an action has the word
                const isTaken =
                    called.some(([name]) => name === EDIT) ||
                    onObject.some((action) => action.verb === EDIT);
                const edits: [string, Command][] =
                    isTaken || !called.some(([name]) => name === UPDATE)
                        ? []
                        : [[EDIT, { ...methodCommand(noun, UPDATE, id), section: "main" }]];

                // call the object's own methods and actions
                const own: [string, Command][] = [
                    ...edits,
                    ...(fileFields(noun.type).length === 0
                        ? []
                        : [[DOWNLOAD, downloadCommand(noun, id)] satisfies [string, Command]]),
                    ...called.map(([name]): [string, Command] => [
                        Casing.kebab(name),
                        {
                            ...methodCommand(noun, name, id),
                            ...(name === UPDATE && !isTaken ? { isHidden: true } : {}),
                            ...placeOf(noun.type, name),
                        },
                    ]),
                    ...onObject.map((action): [string, Command] => [
                        action.verb,
                        { ...actionCommand(noun, action, id), ...sectionOf(noun.type, action) },
                    ]),
                    [CAN, canCommand(noun, id)],
                ];

                // call its attachments' actions by their titles, unless its own take the word
                const taken = new Set(own.map(([word]) => word));
                const attached = noun.type.attachers().flatMap((action): [string, Command][] => {
                    const word = plain(action.title).toLowerCase().replaceAll(" ", "-");

                    return taken.has(word)
                        ? []
                        : [
                              [
                                  word,
                                  { ...actionCommand(noun, action, id, word), section: "attached" },
                              ],
                          ];
                });

                return {
                    ...getCommand(noun, id),
                    section: "main",
                    commands: Object.fromEntries([...own, ...attached]),
                };
            },
        },
    };
}

/** List an action first in help where it calls a method listed first. */
function sectionOf(type: ObjectType, { call }: Action): Pick<Command, "section"> {
    const isMain = call?.object === type && MAIN_KINDS.has(type.method(call.method).kind);

    return isMain ? { section: "main" } : {};
}

/** Place an object's method in help: what people do first, else what only a program calls. */
function placeOf(type: ObjectType, name: string): Pick<Command, "section" | "isProgrammatic"> {
    // list the changes of its state, its deletion and its restoration first
    const { kind } = type.method(name);
    if (MAIN_KINDS.has(kind)) {
        return { section: "main" };
    }

    // leave out what no menu titles, and what manages a declaration's object
    const isManaged = Object.hasOwn(Declarable, name);

    return isManaged || type.actionTitle(name) === undefined ? { isProgrammatic: true } : {};
}

/** List a type's file fields. */
function fileFields(type: ObjectType): string[] {
    return Object.entries(type.fields)
        .filter(([, field]) => field.limits !== undefined)
        .map(([name]) => name);
}

/** Build the command downloading an object's file to this machine. */
function downloadCommand(noun: DiscoveryType, id: string): Command {
    // take a field by its flag's name, the only one when there is one
    const fields = new Map(fileFields(noun.type).map((name) => [Casing.kebab(name), name]));
    const names = [...fields.keys()];
    const [only] = names;

    return {
        description: "Download a file",
        isJson: true,
        arguments: [
            {
                name: "field",
                usage: names.join("|"),
                ...(only === undefined || names.length > 1 ? {} : { default: only }),
                complete: async () => names,
            },
        ],
        options: {
            output: {
                type: "string",
                description: "Destination",
                example: "~/Downloads",
            },
        },
        async run({ arguments: given, options, isJson: json }, context) {
            // read the object, refusing a field without a file
            const named = given["field"] ?? "";
            const field = fields.get(named);
            if (field === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `file '${named}' is invalid: '${noun.name}' has '${names.join(", ")}'`,
                );
            }
            const { remote, row } = await noun.find(id, context);
            const found = noun.type.fields[field]?.file(row[field]);
            if (found === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `${noun.name} '${id}' is invalid: missing file for '${named}'`,
                );
            }

            // save it under the given path, else its own name
            const { file } = found;
            const output = CommandOption.string(options["output"], "output");
            const isDirectory =
                output !== undefined &&
                (await context.environment.files.exists(output)) &&
                (await context.environment.files.stat(output)).kind === "directory";

            // save into a given directory
            const path =
                output === undefined ? file.name : isDirectory ? join(output, file.name) : output;
            const client = await remote.files();
            const reference = noun.type.reference(
                schema.string().parse(row["scope"]),
                schema.string().parse(row["id"]),
            );
            const body = await client.open(reference, field);
            await saveFile(context, path, body, output === undefined || isDirectory);
            await context.terminal.print(
                json
                    ? JSON.stringify({ path, size: file.size, type: file.type })
                    : context.terminal.line("done", "File saved", path),
            );
        },
    };
}

/** Build the command that checks a permission on an object. */
function canCommand(noun: DiscoveryType, id: string): Command {
    return {
        description: "Check access",
        isJson: true,
        arguments: [
            {
                name: "permission",
                usage: "permission",
                default: "",
                complete: async () => [...noun.type.permissions],
            },
        ],
        options: {
            as: {
                type: "string",
                description: "Person",
                example: "@nora",
            },
            app: {
                type: "string",
                example: "mail",
            },
            verbose: {
                type: "boolean",
                description: "Show every rule",
            },
        },
        async run({ arguments: given, options, isJson: json }, context) {
            // read the permission, by its name or by a method that needs it
            const word = given["permission"] ?? "";
            if (word === "") {
                const typed = `destack ${noun.name} ${Flag.quote(id)} can`;
                const error = CliError.of(
                    "ARGUMENT_INVALID",
                    `command '${typed}' is invalid: missing 'permission'`,
                    { data: { next: `${typed} --help` } },
                );
                const isPerson = context.terminal.isTerminal;
                throw isPerson ? new SentenceError(UNASKED, `${typed} edit`, error, "") : error;
            }
            const named = noun.type.permissions.includes(word)
                ? word
                : Object.entries(noun.type.methods).find(
                      ([name]) =>
                          Casing.kebab(name) === (word === EDIT ? UPDATE : word) &&
                          Method.isRouted(noun.type.method(name)),
                  )?.[1].permission;
            if (named === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `permission '${word}' is invalid: '${noun.name}' has '${noun.type.permissions.join("', '")}'`,
                );
            }
            const permission = schema.string().parse(named);

            // read the object's scope
            const as = CommandOption.string(options["as"], "as");
            const app = CommandOption.string(options["app"], "app");
            const { remote, row } = await noun.find(id, context);
            const { scope, ...object } = noun.type.reference(
                schema.string().parse(row["scope"]),
                schema.string().parse(row["id"]),
            );

            // check the permission
            const explanation = await remote.check({
                scope,
                object,
                permission,
                ...(as === undefined ? {} : { subject: await context.subject(as) }),
                ...(app === undefined ? {} : { actor: await context.installation(app) }),
            });
            if (json) {
                await context.terminal.print(JSON.stringify(explanation));
                return;
            }

            // label each object of the grants by its noun, the universe by its type
            const discovery = await context.discovery();
            const objects = ExplanationList.objects(explanation);
            const labels = await Promise.all(
                objects.map(async (reference) => {
                    const entry = discovery.noun(reference);
                    const label =
                        entry === undefined
                            ? reference.type
                            : await (await entry.open(context)).label(reference, context);

                    return [ExplanationList.key(reference), label] as const;
                }),
            );

            // draw the answer and its grants
            const list = new ExplanationList(context.terminal, explanation, new Map(labels));
            const label = ObjectAppearance.title(noun.type, row, context.terminal.localization);
            await context.terminal.print(list.draw(as, word, label, options["verbose"] === true));
        },
    };
}

/** Save a file's bytes as they arrive, replacing a file only at a path the person wrote. */
export async function saveFile(
    { environment: { files } }: { readonly environment: Pick<Environment<"files">, "files"> },
    path: string,
    body: ReadableStream<Uint8Array>,
    isNew: boolean,
): Promise<void> {
    // refuse to replace a file that another person's name picked
    if (isNew && (await files.exists(path))) {
        await body.cancel();
        throw CliError.of(
            "USAGE_INVALID",
            `file '${path}' is invalid: exists already, so give another --output`,
        );
    }

    // write it beside its place, and put it there once it is whole
    const partial = `${path}${PARTIAL}`;
    try {
        await using file = await files.open(partial, { write: true, createNew: true });
        await Pipe.to(body, file.writable());
    } catch (error) {
        await files.remove(partial, { force: true });
        throw error;
    }
    await files.rename(partial, path);
}

/** Build the command getting one object, once or live. */
function getCommand(noun: DiscoveryType, id: string): Command {
    return {
        description: `Show the ${plain({ ...noun.type.source.title, values: { count: 1 } })}`,
        isJson: true,
        options: { watch: LIST_OPTIONS.watch, ...VERSION_OPTION },
        async run({ options, isJson: json }, context) {
            // find the object, showing it as fields or JSON
            const found = await noun.find(id, context);
            const { remote } = found;
            const acting = await noun.context(context, remote);
            const at = versionOf(options);
            const show = async (row: JsonObject) =>
                json ? JSON.stringify(row) : await Frame.record(context, noun, row, acting, at);

            // follow the object as it changes until interrupted
            if (options["watch"] === true) {
                const live = context.terminal.live(json);
                const query = { where: { id: schema.string().parse(found.row["id"]) } };
                using interrupted = new Interrupt(context.environment.process);
                for await (const rows of watch(noun, query, remote, interrupted.signal, context)) {
                    const [row] = rows;
                    await live.show(row === undefined ? `No ${noun.name} ${id}.` : await show(row));
                }
                interrupted.require();
            }
            // print the object once, now or at a version
            else {
                const { id: identifier } = schema
                    .looseObject({ id: schema.string() })
                    .parse(found.row);
                const { row } = at === undefined ? found : await noun.get(remote, identifier, at);
                await context.terminal.print(await show(row));
            }
        },
    };
}

/** Render a title for the terminal, a plain string as it is. */
function plain(title: Message | string): string {
    return typeof title === "string" ? title : TERMINAL_SOURCE.render(title);
}

/** Report whether a method writes the values of a type's properties. */
function takesProperties(type: ObjectType, method: string): boolean {
    return type.hasInput(method, "properties");
}

/** Build the command that calls one method, on an object or on the collection. */
function methodCommand(noun: DiscoveryType, method: string, id: string | undefined): Command {
    // describe a transition by the states it leaves and enters, else the method by its title
    const title = noun.type.actionTitle(method) ?? noun.type.method(method).title;
    const fallback =
        noun.type.method(method).kind === "create"
            ? `New ${noun.name}`
            : `Call ${noun.name}.${method}`;
    const transition = noun.type.transition(method);
    const description =
        transition !== undefined
            ? `${TERMINAL_SOURCE.list(transition.from.map(plain), { type: "disjunction" })} → ${plain(transition.to)}`
            : title === undefined
              ? fallback
              : TERMINAL_SOURCE.render(title);

    // take a creation's title as a word
    const { title: titled } = ActionCall.of(noun.type, method);

    return {
        description,
        isJson: true,
        ...titleArgument(titled),
        get options() {
            return {
                ...CommandFlagSet.options(FlagSet.method(noun.type, method)),
                ...(takesProperties(noun.type, method) ? PROPERTY_OPTION : {}),
                ...INPUT_OPTION,
                ...("revision" in InputSchema.fields(noun.type.input(method)).shape
                    ? REVISION_OPTION
                    : {}),
                ...(noun.type.isDestructive(method) ? YES_OPTION : {}),
                ...(noun.type.conditions.length > 0 ? WAIT_OPTION : {}),
            };
        },
        async run(call, context) {
            // tell a person which change failed, and a program its failure alone
            const options = titledOptions(titled, call);
            await runMethod(noun, method, id, { ...call, options }, context).catch(
                async (error: unknown) => {
                    const isPlain = !CliError.is(error) && !(error instanceof SentenceError);
                    throw context.terminal.isTerminal && isPlain
                        ? await failureOf(noun, method, id, error, context)
                        : error;
                },
            );
        },
    };
}

/** Title a failed change by its object, with the command that ends what blocks it. */
export async function failureOf(
    noun: DiscoveryType,
    method: string,
    id: string | undefined,
    error: unknown,
    context: CommandContext,
    called: ObjectType = noun.type,
): Promise<unknown> {
    // title the object, or count one that nobody can read
    const { type } = noun;
    const { localization } = context.terminal;
    const found = id === undefined ? undefined : await noun.find(id, context).catch(() => {});
    const now = context.environment.clock.now();
    const label = found === undefined ? "" : Cell.title(type, found.row, context.terminal, now);
    const objects = label === "" ? type.amount(1) : type.titled(label);

    // refuse a missing object
    if (id !== undefined && found === undefined && new CommandFailure(error).code === "NOT_FOUND") {
        return noun.missing(id, error, context);
    }

    // offer to restore an object in the trash
    const isTrashed = ObjectError.is(new CommandFailure(error).cause, "TRASH_BLOCKED");
    const next =
        isTrashed && found !== undefined
            ? `destack ${noun.name} ${noun.word(found.row)} ${RESTORE}`
            : undefined;

    // tell what to correct in each value it refuses
    const corrections = Correction.of(error).map(({ path: [name = ""], message }) => {
        const title = called.fields[name]?.label ?? name;

        return `${localization.capitalize(localization.render(title))}: ${localization.render(message)}.`;
    });
    const detail = corrections.length === 0 ? undefined : corrections.join(" ");

    return new SentenceError(called.message(method, "failure", objects), next, error, detail);
}

/** What a person reads after a method in place of its own sentence. */
export interface Outcome {
    /** The object's title. */
    readonly title: string;
    /** The sentence after it. */
    readonly message: Message;
    /** The sentence where the person says no, absent for a method without a question. */
    readonly kept?: Message;
    /** Read the command to run next, absent where none helps. */
    readonly next?: () => Promise<string | undefined>;
}

/** Run a method as its command was given: ask, call it, and show what it changed. */
export async function runMethod(
    noun: DiscoveryType,
    method: string,
    id: string | undefined,
    { options, isJson: json }: CommandCall,
    context: CommandContext,
    outcome?: Outcome,
): Promise<void> {
    // ask before a method that removes its target for good
    if (noun.type.isDestructive(method)) {
        await requireConfirmation(method, method, noun, id, options, context, outcome?.kept);
    }

    // read the method's flags and JSON input
    const flags = FlagSet.method(noun.type, method);
    const parsed = await CommandOption.jsonInput(
        options["input"],
        "input",
        context.environment,
        context.terminal,
    );

    // run batch input (JSON array or NDJSON) over one connection for scope methods
    if (parsed.kind !== "single") {
        if (id !== undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                "option '--input' is invalid: batch input requires a scope method",
            );
        }
        await runBatch(noun, method, flags, options, parsed, json, context);

        return;
    }

    // locate the object, else take the type's store
    const { remote, id: target } =
        id === undefined
            ? { remote: await noun.client(context), id: undefined }
            : await noun.locate(id, context);

    // build the input from the JSON option, the flags and the object's identifier
    const flagSet = await flagSetOf(noun, flags, remote, context);
    const given = await flagSet.readFiles(options, context.environment, context.terminal);
    const { kind, result: answers } = noun.type.method(method);
    const filled = await flagSet.input(given, parsed.item);
    const { timeZone } = flagSet.context;

    // start a new object in the person's time zone unless given
    const { timed } = noun.type;
    const written =
        kind === "create" && timed !== undefined ? timed.zoned(filled, timeZone) : filled;

    // place it at its target
    const placed =
        target === undefined
            ? {}
            : { ...(await keyOf(noun, method, target, written, remote)), id: target };
    const input = { ...written, ...placed };

    // refuse an input that lacks a required one before calling, and a person's edit of nothing
    flags.require(input);
    const isEdit = context.terminal.isTerminal && EDIT_KINDS.has(kind);
    const [first] = Object.keys(CommandFlagSet.options(flags));
    if (
        isEdit &&
        kind !== "transition" &&
        first !== undefined &&
        Object.keys(written).length === 0
    ) {
        const words = [noun.name, ...(id === undefined ? [] : [Flag.quote(id)])].join(" ");
        const verb = method === UPDATE ? EDIT : Casing.kebab(method);
        throw new SentenceError(
            UNCHANGED,
            `destack ${words} ${verb} --help`,
            CliError.of("USAGE_INVALID", `command '${method}' is invalid: missing a value`),
            `Give a value, such as --${first}.`,
        );
    }

    // call a locating method at its own scope
    const read = noun.type.method(method).locate;
    const called = read === undefined ? remote : await noun.client(context, read(input));

    // write each text beside the other fields, all under the request undo takes
    const run = () => Uuid.v7(context.environment);
    const requestId = RequestId.create(context.environment);
    const isUndoable = noun.isUndoable(method);
    const calls = flags.calls(method, written, run).map((each, index) => {
        const named = isUndoable && index === 0 ? { requestId } : {};
        const complete: JsonObject = { ...each.input, ...placed, ...named };

        return { object: noun.type, method: each.method, input: complete };
    });

    // read the target for the receipt, and for what an edit replaces
    const before =
        json || (answers !== "value" && !isEdit) || target === undefined
            ? undefined
            : (await noun.get(remote, target)).row;

    // run them, and show the result of the method unless only texts change
    const [result = null] = await called.runMany(calls);
    const texts = calls.flatMap(({ method: writer, input: { field } }) =>
        isTextWrite(noun, writer) ? [schema.string().parse(field)] : [],
    );
    if (texts.length < calls.length) {
        // wait before a person's receipt, which reads the object as it then is
        const isPerson = !json && context.terminal.isTerminal;
        const settle = async () => {
            if (options["wait"] === true) {
                const follow = await noun.watch(result, target, remote, context);
                await follow.settle(kind === "delete", json, outcome?.title);
            }
        };
        await (isPerson ? settle() : undefined);
        const changed = idOf(result);
        const isFresh = isPerson && options["wait"] === true && changed !== undefined;
        const shown = isFresh && kind !== "delete" ? (await noun.get(remote, changed)).row : result;
        const { terminal } = context;
        await terminal.print(
            json
                ? JSON.stringify(result)
                : isPerson && outcome !== undefined
                  ? terminal.line("done", outcome.message)
                  : await renderResult(
                        context,
                        noun,
                        method,
                        shown,
                        target === undefined || kind === "copy" ? undefined : id,
                        await noun.context(context, remote),
                        before,
                        kind === "create" && isPerson ? await spaceOf(called, context) : undefined,
                    ),
        );
        await (isPerson ? undefined : settle());

        // read the types of an app that came or went, for the next command
        const isInstallation = noun.entry.isOf(installation.typeReference);
        await (isInstallation && options["wait"] === true ? context.discover() : undefined);
        const next = isPerson ? await outcome?.next?.() : undefined;
        await (next === undefined ? undefined : terminal.print(terminal.next(next)));
    }

    // report the texts after, by the new title
    if (texts.length > 0) {
        const edited = present(target, `the ${noun.name} to edit`);
        await reportTexts(noun, method, edited, remote, context);
    }

    // show the blocks a splice removed with its replacements
    const removed =
        kind === "splice"
            ? flags.removals(nth(texts, 0), Undo.parse(result), flagSet.context)
            : undefined;
    if (removed !== undefined) {
        const isPerson = context.terminal.isTerminal;
        await context.terminal.print(`${isPerson ? INDENT : ""}Removed ${removed}`);
    }

    // remember the change, and tell a person how to take it back
    if (noun.type.method(method).mutates) {
        const changed = target ?? idOf(result);
        const object =
            isUndoable && changed !== undefined
                ? noun.type.reference(scopeOf(called), changed)
                : undefined;
        await context.setLastChange(object && { object, request: requestId });
    }
    if (!json && context.terminal.isTerminal && noun.offersUndo(method)) {
        await context.terminal.print(context.terminal.next(UNDO));
    }
}

/** Read the title of the space a new object is in, absent for one outside spaces. */
async function spaceOf(
    remote: ObjectConnection,
    context: CommandContext,
): Promise<string | undefined> {
    const { data: spaceId } = schema.identifier("space").safeParse(scopeOf(remote));

    return spaceId === undefined ? undefined : await context.spaceTitle(spaceId);
}

/** Read the identifier of the object a method answers, absent for any other answer. */
function idOf(result: JsonValue): string | undefined {
    return schema.looseObject({ id: schema.string() }).safeParse(result).data?.id;
}

/** Read a keyed method's key fields from the object. */
async function keyOf(
    noun: DiscoveryType,
    method: string,
    id: string,
    written: JsonObject,
    remote: ObjectConnection,
): Promise<JsonObject> {
    // take the key fields the input lacks
    const key = noun.type.method(method).key ?? [];
    const missing = key.filter((field) => field !== "id" && written[field] === undefined);
    if (missing.length === 0) {
        return {};
    }

    // read them from the object
    const row = schema.jsonObject().parse(await remote.run(noun.type, noun.method("get"), { id }));

    return Object.fromEntries(
        missing.map((field) => [field, present(row[field], `the ${noun.name} key field ${field}`)]),
    );
}

/** Ask before a removal on a terminal, unless --yes. */
async function requireConfirmation(
    verb: string,
    method: string,
    noun: DiscoveryType,
    id: string | undefined,
    options: Readonly<Record<string, unknown>>,
    context: CommandContext,
    kept: Message | string = "Nothing changed",
): Promise<void> {
    // take --yes
    if (options["yes"] === true) {
        return;
    }

    // title the object for the question
    const { type } = noun;
    const { localization, isInteractive } = context.terminal;
    const row = !isInteractive || id === undefined ? {} : (await noun.find(id, context)).row;
    const now = context.environment.clock.now();
    const label = id === undefined ? "" : Cell.title(type, row, context.terminal, now) || id;
    const objects = label === "" ? type.amount(1) : type.titled(label);

    // ask the method's question in its space, with its consequence
    const { description } = type.method(method);
    const consequence =
        description === undefined ? "You cannot undo this." : localization.render(description);
    const asked = type.message(method, "question", objects);
    const here = await context.space();
    const address = here === undefined ? undefined : await context.spaceAddress(here);
    const question = {
        title: {
            ...asked,
            values: { ...asked.values, ...(address === undefined ? {} : { space: address }) },
        },
        lines: [consequence],
        action: type.message(method, "title", objects),
        isFinal: true,
    };
    const isConfirmed = await context.isConfirmed(false, question);

    // cancel where a person says no, and tell a program how to confirm
    if (!isConfirmed && isInteractive) {
        await context.terminal.print(context.terminal.line("waiting", kept));
        throw CliError.of("COMMAND_CANCELLED", "command was cancelled");
    } else if (!isConfirmed) {
        throw CliError.of(
            "COMMAND_BLOCKED",
            `cannot run '${verb}' on '${id ?? noun.plural}': confirm it with --yes`,
        );
    }
}

/** Build the argument of a creation's title, none for a call without one. */
function titleArgument(title: string | undefined): Pick<Command, "arguments"> {
    return title === undefined ? {} : { arguments: [{ name: title, default: "" }] };
}

/** Read a creation's options with its title argument, refusing a title given twice. */
function titledOptions(title: string | undefined, call: CommandCall): CommandCall["options"] {
    // list only the options without a title argument
    const word = title === undefined ? "" : (call.arguments[title] ?? "");
    if (title === undefined || word === "") {
        return call.options;
    }

    // refuse the option beside the argument
    if (call.options[title] !== undefined) {
        throw CliError.of(
            "USAGE_INVALID",
            `argument '${title}' is invalid: given as an option too`,
        );
    }

    return { ...call.options, [title]: word };
}

/** Build the command running a declared action's call on a matching object, or on its scope. */
function actionCommand(
    noun: DiscoveryType,
    action: Action,
    id: string | undefined,
    word: string = action.verb,
): Command {
    // ask each input but the object the action is on, the parent too where it is on none
    const call = present(action.call, `the call of action '${action.name}'`);
    const isHosted = id !== undefined && call.parent !== undefined;
    const asked = () =>
        call.inputs.filter(
            ({ name }) => name !== call.target && !(isHosted && name === call.parent),
        );
    const flags = () => FlagSet.of(call.object, asked(), "each");

    // take an attachment's one required input as words, once per word
    const [lone, ...others] = asked().filter((input) => input.presence === "required");
    const positional = isHosted && others.length === 0 ? lone : undefined;

    // take a title as the argument otherwise
    const title = positional === undefined ? call.title : undefined;

    return {
        description: TERMINAL_SOURCE.render(action.title),
        isJson: true,
        ...(positional === undefined ? {} : { rest: { name: positional.name } }),
        ...titleArgument(title),
        get options() {
            return {
                ...CommandFlagSet.options(flags()),
                ...INPUT_OPTION,
                ...("revision" in InputSchema.fields(call.object.input(call.method)).shape
                    ? REVISION_OPTION
                    : {}),
                ...(call.isDestructive ? YES_OPTION : {}),
                ...(call.object.conditions.length > 0 ? WAIT_OPTION : {}),
            };
        },
        async run(given, context) {
            // refuse an object the action does not apply to, or which the person may not call it on
            const { remote, id: target } =
                id === undefined
                    ? { remote: await noun.client(context), id: undefined }
                    : await noun.locate(id, context);
            const [applies] =
                target === undefined || call.target === undefined
                    ? []
                    : await remote.list(noun.type, { ...call.query([target]), limit: 1 });
            if (target !== undefined && call.target !== undefined && applies === undefined) {
                throw CliError.of(
                    "COMMAND_BLOCKED",
                    `cannot run '${word}' on ${noun.name} '${id}': does not apply`,
                );
            }

            // ask before an action that removes its target for good
            if (call.isDestructive) {
                await requireConfirmation(word, call.method, noun, id, given.options, context);
            }

            // run once for each word of the positional input, else once
            const words = positional === undefined ? [] : given.rest;
            const runs =
                words.length === 0
                    ? [titledOptions(title, given)]
                    : words.map((each) => ({ ...given.options, [positional?.name ?? ""]: each }));
            for (const options of runs) {
                // fill the inputs from the JSON option, the flags and the object, refusing a missing one
                const values = {
                    ...(await methodInput(noun, flags(), options, remote, context)),
                    ...(target === undefined ? {} : targetOf(noun, call, remote, target)),
                };
                const missing = call.inputs.find(
                    (each) => each.presence === "required" && !(each.name in values),
                );
                if (missing !== undefined) {
                    throw CliError.of(
                        "USAGE_INVALID",
                        `input '${missing.name}' of action '${word}' is invalid: must be given`,
                    );
                }

                // call the method
                const acting = await noun.context(context, remote);
                const result = await invoke(noun, call, remote, values, acting, context).catch(
                    async (error: unknown) => {
                        // tell a person which change failed
                        const { method, object } = call;
                        throw context.terminal.isTerminal && !CliError.is(error)
                            ? await failureOf(noun, method, id, error, context, object)
                            : error;
                    },
                );

                // tell a program its answer
                if (given.isJson) {
                    await context.terminal.print(JSON.stringify(result));
                }
                // tell what it did to the host, by the host's title
                else if (isHosted) {
                    const { row } = await noun.get(remote, present(target, "the host"));
                    const addressed =
                        positional === undefined ? id : String(options[positional.name]);
                    const { terminal } = context;
                    const frame = new Frame(terminal, acting, new Map(), noun.relations, {});
                    await terminal.print(
                        frame.receipt(call.method, noun.type, row, addressed, call.object),
                    );
                }
                // show what it answered
                else {
                    const { method } = call;
                    await context.terminal.print(
                        await renderResult(context, noun, method, result, target, acting, applies),
                    );
                }

                // follow the result until its conditions settle, when asked
                if (given.options["wait"] === true) {
                    const isDelete = call.object.method(call.method).kind === "delete";
                    const follow = await noun.watch(result, target, remote, context);
                    await follow.settle(isDelete, given.isJson);
                }
            }
        },
    };
}

/** Find the subject a typed mention names: an object, else a person. */
async function mentionOf(word: string, context: CommandContext): Promise<Subject> {
    return (await subjectOf(word, context)) ?? (await context.subject(`@${word}`));
}

/** Find the object of any type a word names by its identifier or live number, none for others. */
async function subjectOf(word: string, context: CommandContext): Promise<Subject | undefined> {
    // find the types whose identifier or live number the word is
    const discovery = await context.discovery();
    const known = await Promise.all(
        discovery.entries.map(async (noun) => {
            const type = await noun.type({
                packageId: noun.entry.packageId,
                type: noun.entry.type,
            });

            return type.identifies(word) || type.address.identify(word) === "number" ? [noun] : [];
        }),
    );
    const [noun, ...others] = known.flat();

    // take the one object, refusing a word several types know
    if (others.length > 0) {
        throw CliError.of(
            "USAGE_INVALID",
            `'${word}' is invalid: several nouns know it, so give its identifier`,
        );
    } else if (noun !== undefined) {
        const found = await noun.open(context);
        const { remote, id } = await found.locate(word, context);

        return found.type.reference(scopeOf(remote), id);
    }

    return undefined;
}

/** Read a method's input: the JSON of --input, with the flags written over it. */
async function methodInput(
    noun: DiscoveryType,
    set: FlagSet,
    options: CommandCall["options"],
    remote: ObjectConnection,
    context: CommandContext,
): Promise<JsonObject> {
    // read the JSON of --input
    const given = await CommandOption.json(
        options["input"],
        "input",
        context.environment,
        context.terminal,
    );

    // write the flags over it, rich text from files too
    const flags = await flagSetOf(noun, set, remote, context);
    const read = await flags.readFiles(options, context.environment, context.terminal);

    return await flags.input(read, given);
}

/** Run a batch of scope-method calls (JSON array or NDJSON) over one connection. */
async function runBatch(
    noun: DiscoveryType,
    method: string,
    flags: FlagSet,
    options: CommandCall["options"],
    parsed: Exclude<Awaited<ReturnType<typeof CommandOption.jsonInput>>, { kind: "single" }>,
    json: boolean,
    context: CommandContext,
): Promise<void> {
    // open one connection and parse shared flags once for the entire batch
    const remote = await noun.client(context);
    const flagSet = await flagSetOf(noun, flags, remote, context);
    const given = await flagSet.readFiles(options, context.environment, context.terminal);
    const shared = await flagSet.parse(given);
    const read = noun.type.method(method).locate;
    const renderContext = json ? undefined : await noun.context(context, remote);

    // merge and validate every item before sending mutations
    const inputs = parsed.items.map((item) => {
        const written = CommandFlagSet.merge(item, shared);
        flags.require(written);

        return written;
    });

    // run batches over one connection, grouping by target connection when located per item
    const callOf = (input: JsonObject) => ({ object: noun.type, method, input });
    let results: JsonValue[];
    if (read === undefined) {
        results = await remote.runMany(inputs.map(callOf));
    } else {
        results = [];
        let index = 0;
        while (index < inputs.length) {
            const first = nth(inputs, index);
            const called = await noun.client(context, read(first));
            const group: JsonObject[] = [first];
            index += 1;
            while (index < inputs.length) {
                const next = nth(inputs, index);
                const nextClient = await noun.client(context, read(next));
                if (nextClient !== called) {
                    break;
                }
                group.push(next);
                index += 1;
            }
            results.push(...(await called.runMany(group.map(callOf))));
        }
    }

    // format each result as JSON or a rendered terminal line
    const format = async (result: JsonValue) =>
        json
            ? JSON.stringify(result)
            : await renderResult(
                  context,
                  noun,
                  method,
                  result,
                  undefined,
                  present(renderContext, "render context"),
              );

    // print NDJSON line by line, or JSON array once all items succeed
    if (parsed.kind === "stream") {
        for (const result of results) {
            await context.terminal.print(await format(result));
        }
    } else if (json) {
        await context.terminal.print(JSON.stringify(results));
    } else {
        const rendered = await Promise.all(results.map(format));
        if (rendered.length > 0) {
            await context.terminal.print(rendered.join("\n"));
        }
    }

    // wait for each result to settle when requested
    if (options["wait"] === true) {
        const isDelete = noun.type.method(method).kind === "delete";
        for (const result of results) {
            const follow = await noun.watch(result, undefined, remote, context);
            await follow.settle(isDelete, json);
        }
    }
}

/** Read a set's flags where a command acts, beside the properties of its noun. */
async function flagSetOf(
    noun: DiscoveryType,
    set: FlagSet,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<CommandFlagSet> {
    return new CommandFlagSet(set, await flagContext(noun, remote, context), () =>
        noun.properties(context),
    );
}

/** Read flags where a command acts: as the person, finding objects through discovery. */
async function flagContext(
    noun: DiscoveryType,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<FlagContext> {
    const discovery = await context.discovery();

    return {
        names: "value",
        option: ({ name }) => `--${name}`,
        me: await context.me(),
        now: context.environment.clock.now(),
        timeZone: context.environment.timeZone,
        localization: TERMINAL_SOURCE,
        find: (word, taken) => findOf(word, taken, discovery, remote, context),
        identify: (word, identity) => identifierOf(word, identity, discovery, context),
        word: (subject) => subject.id,
        send: async (path, flag) => await sendFile(noun.type, flag, path, remote, context),
    };
}

/** Find the subject a flag's word names: a mention, a person, or an object by key or identifier. */
async function findOf(
    word: string,
    taken: FlagObjects,
    discovery: Discovery,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<Subject> {
    // find a mention and a person
    if (taken === "mention") {
        return await mentionOf(word, context);
    } else if (taken.kind === "person") {
        return await context.subject(word);
    }

    // read a noun before a slash, as in `space/desk`, else the whole word as the key
    const slash = word.indexOf("/");
    const prefixed = slash > 0 ? discovery.find(word.slice(0, slash)) : undefined;
    const [named, key] =
        prefixed === undefined ? [undefined, word] : [prefixed, word.slice(slash + 1)];

    // find the named noun, the noun listing the one type, or the identifier's type
    const [only, ...others] = taken.types === "any" ? [] : taken.types;
    const parsed = schema.anyIdentifier().safeParse(key);
    const listed =
        named ??
        (only !== undefined && others.length === 0
            ? discovery.noun(only)
            : parsed.success
              ? discovery.identity(Identifier.prefix(parsed.data))
              : undefined);

    // find an object of any type by its live number
    const subject =
        listed === undefined && taken.types === "any" ? await subjectOf(key, context) : undefined;
    if (subject !== undefined) {
        return subject;
    }

    // locate the object through its noun, taking an unlisted type's identifier as given
    if (listed !== undefined) {
        const found = await listed.open(context);
        const { remote: located, id } = await found.locate(key, context);

        return found.type.reference(found.type.scopeOf(id, scopeOf(located)), id);
    } else if (only !== undefined && others.length === 0) {
        return { ...only, scope: scopeOf(remote), id: word };
    }

    // refuse a word no noun lists
    throw CliError.of(
        "USAGE_INVALID",
        `'${word}' is invalid: pass the identifier of an object a noun lists`,
    );
}

/** Read the identifier of the object of an identity a word names, as given for an unlisted one. */
async function identifierOf(
    word: string,
    identity: string,
    discovery: Discovery,
    context: CommandContext,
): Promise<string> {
    // locate it through the noun listing the identity
    const listed = discovery.identity(identity);
    if (listed !== undefined) {
        const found = await listed.open(context);

        return (await found.locate(word, context)).id;
    }
    // take an identifier of an unlisted identity as given
    else if (schema.identifier(identity).safeParse(word).success) {
        return word;
    }

    // refuse a key no noun lists
    throw CliError.of(
        "USAGE_INVALID",
        `'${word}' is invalid: pass the identifier of a '${identity}', as no noun lists them here`,
    );
}

/** Whether a method writes one text. */
function isTextWrite(noun: DiscoveryType, method: string): boolean {
    const { kind } = noun.type.method(method);

    return kind === "replace" || kind === "splice";
}

/** Report the texts a call wrote. */
async function reportTexts(
    noun: DiscoveryType,
    method: string,
    id: string,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<void> {
    // tell it by the object's title and the identifier people use
    const read = await remote.run(noun.type, noun.method("get"), { id });
    const row = schema.jsonObject().parse(read);
    const acting = await noun.context(context, remote);
    const frame = new Frame(context.terminal, acting, new Map(), noun.relations, {});
    await context.terminal.print(frame.receipt(method, noun.type, row, id));
}

/** Send a file at a path to a store, refusing a path without one. */
async function sendFile(
    object: ObjectType,
    flag: Flag,
    path: string,
    remote: ObjectConnection,
    context: CommandContext,
): Promise<ObjectFile> {
    // find it and its size
    const { files } = context.environment;
    const status = await files.stat(path).catch((error: unknown) => {
        if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
            return undefined;
        }
        throw error;
    });
    if (status?.kind !== "file") {
        throw CliError.of(
            "USAGE_INVALID",
            status === undefined
                ? `option '--${flag.name}' file '${path}' is invalid: does not exist`
                : `option '--${flag.name}' file '${path}' is invalid: not a file`,
        );
    }

    // refuse one its field does not take
    const { size } = status;
    const type = MediaType.of(path);
    CommandFlagSet.require(object, flag, path, type, size);

    // send each part as it is read, under the file's own name
    const slice = (start: number, end: number) => ({
        bytes: () => readRange(context.environment, path, start, end),
    });
    const client = await remote.files();

    return client.upload({ size, slice }, { name: basename(path), type }).done;
}

/** Read the bytes of a file from a start to an end, refusing a file that became shorter. */
export async function readRange(
    { files }: Environment<"files">,
    path: string,
    start: number,
    end: number,
): Promise<Uint8Array<ArrayBuffer>> {
    // read until the range is whole
    await using file = await files.open(path, { read: true });
    await file.seek(start);
    const bytes = new Uint8Array(end - start);
    for (let read = 0; read < bytes.byteLength;) {
        const count = await file.read(bytes.subarray(read));
        if (count === null) {
            throw CliError.of("USAGE_INVALID", `file '${path}' is invalid: became shorter`);
        }
        read += count;
    }

    return bytes;
}

/** Render a method's result: a change as its sentence, any other result as it is. */
async function renderResult(
    context: CommandContext,
    noun: DiscoveryType,
    method: string,
    result: JsonValue,
    addressed: string | undefined,
    acting: ActionContext,
    before: JsonObject = {},
    spaceTitle?: string,
): Promise<string> {
    // tell a change that answers no object by the object it addressed
    const declared = noun.type.method(method);
    const row = schema.jsonObject().safeParse(result);
    const frame = new Frame(context.terminal, acting, new Map(), noun.relations, {});
    const isTold = noun.type.hasSuccess(method);
    if (isTold && declared.result === "value") {
        return frame.receipt(method, noun.type, before, addressed);
    }
    // show what a method returned in words to a person, and as it is to a program
    else if (declared.result !== "object" || !row.success) {
        return context.terminal.isTerminal ? frame.answer(result) : JSON.stringify(result);
    }
    // tell a change by the object it answers, and what an edit replaced
    else if (isTold) {
        const receipt = frame.receipt(
            method,
            noun.type,
            row.data,
            addressed,
            noun.type,
            spaceTitle,
        );
        if (!context.terminal.isTerminal || !("id" in before)) {
            return receipt;
        }
        const compared = await Frame.of(context, noun, [before, row.data], acting);
        const changes = compared.changes(noun.type, before, row.data);

        return changes === "" ? receipt : `${receipt}\n${changes}`;
    }
    // show the object a method without a sentence answers
    else {
        return await Frame.record(context, noun, row.data, acting);
    }
}

/** Follow a query's rows on a replica until the signal aborts. */
async function* watch(
    noun: DiscoveryType,
    query: Pick<ObjectQueryInput, "where" | "orderBy" | "limit">,
    remote: ObjectConnection,
    signal: AbortSignal,
    context: CommandContext,
): AsyncGenerator<readonly JsonObject[]> {
    // refuse a type with rows only in the log
    const definition = noun.type.table[TABLE];
    if (definition.storage === "log") {
        throw CliError.of(
            "USAGE_INVALID",
            `option '--watch' is invalid: '${noun.plural}' live only in the log, so list them without it`,
        );
    }

    // follow the rows as JSON
    const objects = await noun.replica(context, remote);
    for await (const rows of objects.type.findMany(query).watch(signal)) {
        yield rows.map((row) => Table.json(noun.type.table, row));
    }
}
