import { type JsonCondition, type OrderBy, Filter, TABLE } from "@destack/db";
import {
    type Flag,
    type FlagContext,
    FlagSet,
    isAccepted,
    type ObjectType,
    type RelationGraph,
} from "@destack/object";
import { type JsonObject, JsonValue, nth } from "@destack/schema";
import { GLOBAL_OPTIONS, CommandOption, type CommandCall } from "../command/command.ts";
import { TERMINAL_SOURCE } from "../terminal/terminal.ts";
import { CliError } from "../error/index.ts";

/** The options a list reads beside its field flags. */
export const LIST_OPTIONS = {
    where: {
        type: "string",
        description: "A filter the rows meet, such as 'status = open AND due < @friday'",
        argument: "filter",
    },
    sort: {
        type: "string",
        description: "The fields the rows sort by, a minus first for descending",
        argument: "fields",
    },
    limit: { type: "string", description: "The most rows to show", argument: "count" },
    fields: {
        type: "string",
        description: "The fields to show, comma separated",
        argument: "fields",
    },
    watch: { type: "boolean", description: "Follow the rows as they change" },
    phase: {
        type: "string",
        description: "The lifecycle phase whose rows alone it lists: trashed, archived or template",
        argument: "phase",
    },
    layout: {
        type: "string",
        description: "The layout to show, one the type offers by name, such as waterfall",
        argument: "name",
    },
    display: {
        type: "string",
        description: "How to draw the layout, one of the type's displays, such as board",
        argument: "kind",
    },
    group: {
        type: "string",
        description:
            "The fields to group the layout's objects by, outer first, such as status,assignee",
        argument: "fields",
    },
} as const;

/** The option a searchable noun's list reads beside its filter. */
export const SEARCH_OPTION = {
    search: {
        type: "string",
        description: "The words the rows' text contains, such as 'launch notes'",
        argument: "text",
    },
} as const;

/** The option giving a method's whole input as JSON, under its field flags. */
export const INPUT_OPTION = {
    input: {
        type: "string",
        description: "The method's input as a JSON object, - for stdin, @path for a file",
        argument: "json",
    },
} as const;

/** The option giving the revision a change expects, which forms fill themselves. */
export const REVISION_OPTION = {
    revision: {
        type: "string",
        description: "The revision the change expects, refused once the object moved past it",
        argument: "integer",
    },
} as const;

/** The options every noun's list reads itself, which no field's flag takes. */
const RESERVED: ReadonlySet<string> = new Set([
    ...Object.keys(LIST_OPTIONS),
    ...Object.keys(SEARCH_OPTION),
    ...Object.keys(INPUT_OPTION),
    ...Object.keys(REVISION_OPTION),
    ...Object.keys(GLOBAL_OPTIONS),
]);

/** The engine's flags of a call or a list, read where a command runs. */
export class CommandFlagSet {
    /** The flags, without those the command reads itself. */
    readonly set: FlagSet;
    /** How the flags read and write values where the command runs. */
    readonly context: FlagContext;

    /** Read a set's flags in a context. */
    constructor(set: FlagSet, context: FlagContext) {
        this.set = CommandFlagSet.#own(set);
        this.context = context;
    }

    /** Describe a set's flags as a command's options. */
    static options(set: FlagSet): Readonly<Record<string, CommandOption>> {
        return Object.fromEntries(
            CommandFlagSet.#own(set).flags.map((flag) => {
                const { description, argument } = flag.usage(TERMINAL_SOURCE);
                const option =
                    argument === undefined
                        ? { type: "boolean" as const, description, isNegatable: true }
                        : { type: "string" as const, description, argument };

                return [flag.name, option];
            }),
        );
    }

    /** Build a call's input: the JSON of --input, with the given flags written over it. */
    async input(options: CommandCall["options"], given: JsonObject): Promise<JsonObject> {
        return CommandFlagSet.merge(given, await this.parse(options));
    }

    /** Parse the given flags and revision option once for one or more calls. */
    async parse(options: CommandCall["options"]): Promise<JsonObject> {
        // read the flags, and the revision the change expects
        const read = await this.set.parse(CommandFlagSet.#given(options), this.context);
        const written = CommandOption.string(options["revision"], "revision");
        const revision =
            written === undefined ? {} : { revision: CommandFlagSet.#revision(written) };

        return { ...read, ...revision };
    }

    /** Read a revision as its whole number. */
    static #revision(text: string): number {
        // refuse anything but a whole number
        const revision = Number(text);
        if (!Number.isSafeInteger(revision) || revision < 0) {
            throw CliError.of("USAGE_INVALID", `'${text}' is invalid: pass a revision number`);
        }

        return revision;
    }

    /** Read the given flags as a list's conditions, one per flag. */
    async condition(options: CommandCall["options"]): Promise<JsonCondition[]> {
        return await this.set.condition(CommandFlagSet.#given(options), this.context);
    }

    /** Refuse a file outside its flag's field's limits before it is sent. */
    static require(type: ObjectType, flag: Flag, path: string, media: string, size: number): void {
        const limits = type.fields[nth(flag.path, 0)]?.limits;
        const most = limits?.size;
        if (limits !== undefined && !isAccepted(media, limits)) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${flag.name}' file '${path}' is invalid: wrong file type '${media}'`,
            );
        } else if (most !== undefined && size > most) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${flag.name}' file '${path}' is invalid: takes at most ${most} bytes`,
            );
        }
    }

    /** Leave out the flags the command reads itself. */
    static #own(set: FlagSet): FlagSet {
        return set.without(
            set.flags.filter(({ name }) => RESERVED.has(name)).map(({ path }) => nth(path, 0)),
        );
    }

    /** Read the options a flag gives: text, and a yes or no. */
    static #given(options: CommandCall["options"]): Record<string, string | boolean> {
        return Object.fromEntries(
            Object.entries(options).flatMap(([name, value]) =>
                typeof value === "string" || typeof value === "boolean" ? [[name, value]] : [],
            ),
        );
    }

    /** Write the flags' values over a JSON input, nested objects member by member. */
    static merge(base: JsonObject, over: JsonObject): JsonObject {
        return Object.fromEntries([
            ...JsonValue.entries(base).filter(([name]) => over[name] === undefined),
            ...JsonValue.entries(over).map(([name, value]) => {
                // merge an object into the object below it, and write anything else whole
                const below = base[name];
                const isNested =
                    below !== undefined && JsonValue.isObject(below) && JsonValue.isObject(value);

                return [name, isNested ? CommandFlagSet.merge(below, value) : value] as const;
            }),
        ]);
    }
}

/** The options a list call gives: its filter, flags, search, order and columns. */
export class ListOptions {
    /** The type whose rows the list shows. */
    readonly type: ObjectType;
    /** The relations between the store's types. */
    readonly relations: RelationGraph;
    /** The options given, by name. */
    readonly options: CommandCall["options"];
    /** The words of the filter after the command, such as `status:open,done`. */
    readonly rest: CommandCall["rest"];
    /** The type's field flags, read where the command runs. */
    readonly flags: CommandFlagSet;

    /** Read a list call's filter and options. */
    constructor(
        type: ObjectType,
        relations: RelationGraph,
        call: Pick<CommandCall, "options" | "rest">,
        flags: CommandFlagSet,
    ) {
        // keep the call's options and filter words beside the flags
        this.type = type;
        this.relations = relations;
        this.options = call.options;
        this.rest = call.rest;
        this.flags = flags;
    }

    /** Build the condition the filter, --where, --search and the flags give, absent for none. */
    async condition(): Promise<JsonCondition | undefined> {
        // read the filter words and --where as filters, --search as a search, and each flag's values
        const words = this.rest.join(" ");
        const written = CommandOption.string(this.options["where"], "where");
        const searched = CommandOption.string(this.options["search"], "search");
        const filters = [words, written ?? ""].filter((filter) => filter !== "");
        const options = FlagSet.options(this.type, this.relations, this.flags.context);
        const conditions: JsonCondition[] = [
            ...filters.map((filter) => Filter.parse(filter, options)),
            ...(searched === undefined ? [] : [{ SEARCH: searched }]),
            ...(await this.flags.condition(this.options)),
        ];

        // join the restrictions
        const [only] = conditions;

        return conditions.length <= 1 ? only : { AND: conditions };
    }

    /** Read the order --sort gives, fields separated by commas, a minus first for descending. */
    order(): OrderBy | undefined {
        const sort = CommandOption.string(this.options["sort"], "sort");

        return sort === undefined
            ? undefined
            : Object.fromEntries(
                  sort
                      .split(",")
                      .filter((field) => field !== "")
                      .map((field) =>
                          field.startsWith("-") ? [field.slice(1), "desc"] : [field, "asc"],
                      ),
              );
    }

    /** Read the columns --fields names, refusing a property the rows lack. */
    columns(): string[] | undefined {
        // read the named columns
        const fields = CommandOption.string(this.options["fields"], "fields");
        if (fields === undefined) {
            return undefined;
        }
        const { type } = this;
        const named = fields.split(",").filter((field) => field !== "");
        const unknown = named.find((field) => !type.table[TABLE].fields.includes(field));
        if (unknown !== undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `field '${unknown}' is invalid: unknown to '${type.plural}'`,
            );
        }

        return named;
    }
}
