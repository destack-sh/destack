import { type JsonCondition, type OrderBy, TABLE } from "@destack/db";
import {
    type Field,
    Flag,
    type FlagContext,
    FlagSet,
    isAccepted,
    type ObjectType,
    type RelationGraph,
} from "@destack/object";
import { type JsonObject, JsonValue, nth, present } from "@destack/schema";
import type { Environment } from "@destack/environment";
import {
    GLOBAL_OPTIONS,
    CommandOption,
    STDIN_VALUE,
    type CommandCall,
} from "../command/command.ts";
import type { Terminal } from "../terminal/index.ts";
import { TERMINAL_SOURCE } from "../terminal/terminal.ts";
import { CliError } from "../error/index.ts";

/** The options a list reads beside its field flags. */
export const LIST_OPTIONS = {
    where: {
        type: "string",
        description: "Filter",
        example: '"status = open"',
    },
    sort: {
        type: "string",
        description: "Order",
        example: "-due",
    },
    limit: { type: "string", description: "Number of objects", example: "20" },
    fields: {
        type: "string",
        description: "Columns",
        example: "title,due",
    },
    watch: { type: "boolean", description: "Follow changes" },
    phase: {
        type: "string",
        example: "archived",
    },
    layout: {
        type: "string",
        example: "active",
    },
    display: {
        type: "string",
        example: "board",
    },
    group: {
        type: "string",
        description: "Groups",
        example: "status,assignee",
    },
    save: {
        type: "string",
        description: "New layout",
        example: '"Due this week"',
    },
} as const;

/** The option giving the version that objects are read at. */
export const VERSION_OPTION = {
    at: {
        type: "string",
        description: "Revision or checkpoint",
        example: "checkpoint-…",
    },
} as const;

/** The option a searchable noun's list reads beside its filter. */
export const SEARCH_OPTION = {
    search: {
        type: "string",
        example: '"launch notes"',
    },
} as const;

/** The option giving a method's whole input as JSON, under its field flags. */
export const INPUT_OPTION = {
    input: {
        type: "string",
        description: "JSON input",
        example: "@file",
    },
} as const;

/** The option giving the revision a change expects, which forms fill themselves. */
export const REVISION_OPTION = {
    revision: {
        type: "string",
        description: "Expected revision",
        example: "12",
    },
} as const;

/** The option giving a value of a property people added, by the property's name. */
export const PROPERTY_OPTION = {
    property: {
        type: "strings",
        example: "Cost=12",
    },
} as const;

/** The options every noun's list reads itself, which no field's flag takes. */
const RESERVED: ReadonlySet<string> = new Set([
    ...Object.keys(LIST_OPTIONS),
    ...Object.keys(SEARCH_OPTION),
    ...Object.keys(INPUT_OPTION),
    ...Object.keys(REVISION_OPTION),
    ...Object.keys(PROPERTY_OPTION),
    ...Object.keys(GLOBAL_OPTIONS),
]);

/** The engine's flags of a call or a list, read where a command runs. */
export class CommandFlagSet {
    /** The flags, without those the command reads itself. */
    readonly set: FlagSet;
    /** How the flags read and write values where the command runs. */
    readonly context: FlagContext;
    /** Read the properties people added to the type, by their name in queries. */
    readonly properties: () => Promise<Readonly<Record<string, Field>>>;

    /** Read a set's flags in a context, beside the type's properties. */
    constructor(
        set: FlagSet,
        context: FlagContext,
        properties: () => Promise<Readonly<Record<string, Field>>>,
    ) {
        this.set = CommandFlagSet.#own(set);
        this.context = context;
        this.properties = properties;
    }

    /** Describe a set's flags as a command's options. */
    static options(set: FlagSet): Readonly<Record<string, CommandOption>> {
        const options: Record<string, CommandOption> = {};
        for (const flag of CommandFlagSet.#own(set).flags) {
            // describe the flag, which repeats for each passage of a text
            const description = labelOf(flag);
            const example = exampleOf(flag);
            const type = set.requirement === "replacements" ? "strings" : "string";
            options[flag.name] =
                example === undefined
                    ? { type: "boolean", ...description, isNegatable: true }
                    : { type, ...description, example };

            // offer rich text from a file too
            if (isRichText(flag)) {
                options[fileOption(flag)] = {
                    type,
                    description: "Markdown file",
                    example: "notes.md",
                };
            }
        }

        return options;
    }

    /** Read each rich text given as a file into its flag's option, refusing one given twice. */
    async readFiles(
        options: CommandCall["options"],
        environment: Environment<"files">,
        terminal: Terminal,
    ): Promise<CommandCall["options"]> {
        // find the options given as files
        const given = this.set.flags.filter(isRichText).flatMap((flag) => {
            const name = fileOption(flag);
            const paths = this.#isRepeated
                ? CommandOption.strings(options[name], name)
                : [CommandOption.string(options[name], name) ?? []].flat();

            return paths.length === 0 ? [] : [{ flag, name, paths }];
        });

        // refuse a text given twice, and a second reader of standard input
        const twice = given.find(({ flag }) => options[flag.name] !== undefined);
        const paths = [options["input"], ...given.flatMap((each) => each.paths)];
        const readers = paths.filter((path) => path === STDIN_VALUE);
        if (twice !== undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${twice.name}' is invalid: must be given without '--${twice.flag.name}'`,
            );
        } else if (readers.length > 1) {
            throw CliError.of(
                "USAGE_INVALID",
                "option '-' is invalid: only one option can read stdin",
            );
        }

        // read each file as its flag's text
        const texts: Record<string, string | readonly string[]> = {};
        for (const { flag, name, paths: each } of given) {
            const read = await Promise.all(
                each.map((path) => CommandOption.file(path, name, environment, terminal)),
            );
            texts[flag.name] = this.#isRepeated ? read : read.join("");
        }

        return { ...options, ...texts };
    }

    /** Build a call's input: the JSON of --input, with the given flags written over it. */
    async input(options: CommandCall["options"], given: JsonObject): Promise<JsonObject> {
        return CommandFlagSet.merge(given, await this.parse(options));
    }

    /** Parse the given flags and revision option once for one or more calls. */
    async parse(options: CommandCall["options"]): Promise<JsonObject> {
        // read the flags, and the revision the change expects
        const read = this.#isRepeated
            ? await this.set.replacements(CommandFlagSet.#repeated(options), this.context)
            : await this.set.parse(CommandFlagSet.#given(options), this.context);
        const written = CommandOption.string(options["revision"], "revision");
        const revision =
            written === undefined ? {} : { revision: CommandFlagSet.#revision(written) };

        // read each property's value under its key
        const properties: Record<string, JsonValue> = {};
        for (const { flag, text } of await this.#propertyFlags(options)) {
            properties[nth(flag.path, 1)] = await flag.parse(text, this.context);
        }
        const values = Object.keys(properties).length === 0 ? {} : { properties };

        return { ...read, ...values, ...revision };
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
        // compare each property like a field of its own
        const properties = await this.#propertyFlags(options);
        const conditions = await Promise.all(
            properties.map(({ flag, text }) =>
                new FlagSet(this.set.type, [flag], "each").condition(
                    { [flag.name]: text },
                    this.context,
                ),
            ),
        );
        const fields = await this.set.condition(CommandFlagSet.#given(options), this.context);

        return [...fields, ...conditions.flat()];
    }

    /** Read the same flags with `@name` as its value now, or as a variable. */
    reading(names: FlagContext["names"]): CommandFlagSet {
        return new CommandFlagSet(this.set, { ...this.context, names }, this.properties);
    }

    /** Find a property's name in queries by the name people gave it, ignoring case. */
    async property(name: string): Promise<string> {
        // match the names people read
        const { localization } = this.context;
        const properties = Object.entries(await this.properties()).map(([path, { label }]) => ({
            path,
            name: localization.render(present(label, "a property's name")),
        }));
        const found = properties.filter((each) => each.name.toLowerCase() === name.toLowerCase());
        const [only, other] = found;

        // refuse an unknown name, and one several properties have
        if (only === undefined) {
            const names = properties.map((each) => each.name);
            throw CliError.of(
                "USAGE_INVALID",
                `property '${name}' is invalid: must be one of '${names.join("', '")}'`,
            );
        } else if (other !== undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `property '${name}' is invalid: several properties have this name`,
            );
        }

        return only.path;
    }

    /** Read each --property as its property's flag and the text after the equals sign. */
    async #propertyFlags(
        options: CommandCall["options"],
    ): Promise<{ readonly flag: Flag; readonly text: string }[]> {
        const flags: { readonly flag: Flag; readonly text: string }[] = [];
        for (const given of CommandOption.strings(options["property"], "property")) {
            // split the name from the value
            const split = given.indexOf("=");
            if (split <= 0) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '--property' value '${given}' is invalid: must be 'name=value'`,
                );
            }

            // read the value as the property's flag does
            const name = given.slice(0, split).trim();
            const path = await this.property(name);
            const field = present((await this.properties())[path], path);
            flags.push({ flag: Flag.property(path, name, field), text: given.slice(split + 1) });
        }

        return flags;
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

    /** Read the texts of each repeated option. */
    static #repeated(options: CommandCall["options"]): Record<string, readonly string[]> {
        return Object.fromEntries(
            Object.entries(options).flatMap(([name, value]) =>
                typeof value === "object" ? [[name, value]] : [],
            ),
        );
    }

    /** Whether each flag repeats, once for each passage of a text. */
    get #isRepeated(): boolean {
        return this.set.requirement === "replacements";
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

/** Report whether a flag takes rich text. */
function isRichText(flag: Flag): boolean {
    return flag.type.kind === "text" && flag.type.form === "spans";
}

/** Name the option reading a rich text flag from a file. */
function fileOption(flag: Flag): string {
    return `${flag.name}-file`;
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
    async condition(names: FlagContext["names"] = "value"): Promise<JsonCondition | undefined> {
        // read the filter words and --where as filters, --search as a search, and each flag's values
        const words = this.rest.join(" ");
        const written = CommandOption.string(this.options["where"], "where");
        const searched = CommandOption.string(this.options["search"], "search");
        const filters = [words, written ?? ""].filter((filter) => filter !== "");
        const flags = this.flags.reading(names);
        const read = await Promise.all(filters.map((filter) => this.#where(filter, flags)));
        const conditions: JsonCondition[] = [
            ...read.flat(),
            ...(searched === undefined ? [] : [{ SEARCH: searched }]),
            ...(await flags.condition(this.options)),
        ];

        // join the restrictions
        const [only] = conditions;

        return conditions.length <= 1 ? only : { AND: conditions };
    }

    /** Read a filter, written or as a JSON object, with the properties people added. */
    async #where(filter: string, { context }: CommandFlagSet): Promise<JsonCondition[]> {
        // name a field in a refusal as the filter does
        const set = await this.#fields();
        const written = filter.trimStart().startsWith("{")
            ? CommandOption.object(filter, "where")
            : filter;

        return await set.where(written, { ...context, option: ({ key }) => key.join(".") });
    }

    /** Read the fields filters and columns name, with the properties people added. */
    async #fields(): Promise<FlagSet> {
        const { context, properties } = this.flags;
        const fields = FlagSet.fields(this.type, this.relations);

        return fields.adding(await properties(), context.localization);
    }

    /** Read the order --sort gives, fields separated by commas, a minus first for descending. */
    async order(): Promise<OrderBy | undefined> {
        // read each field without its minus
        const sort = CommandOption.string(this.options["sort"], "sort");
        const sorted = (sort ?? "").split(",").filter((field) => field !== "");
        const order = await Promise.all(
            sorted.map(async (field) => {
                const isDescending = field.startsWith("-");
                const name = await this.#ordered(isDescending ? field.slice(1) : field);

                return [name, isDescending ? "desc" : "asc"] as const;
            }),
        );

        return sort === undefined ? undefined : Object.fromEntries(order);
    }

    /** Read the fields --group gives, separated by commas, the outer one first. */
    async groups(): Promise<string[] | undefined> {
        const group = CommandOption.string(this.options["group"], "group");
        const fields = group?.split(",").filter((field) => field !== "");

        return fields && (await Promise.all(fields.map((field) => this.#ordered(field))));
    }

    /** Read the columns --fields gives, separated by commas. */
    async columns(): Promise<string[] | undefined> {
        const given = CommandOption.string(this.options["fields"], "fields");
        const fields = given?.split(",").filter((field) => field !== "");

        return fields && (await Promise.all(fields.map((field) => this.#column(field))));
    }

    /** Find the column of a name people give a field, an attachment or a property. */
    async #column(name: string): Promise<string> {
        // take a field by its own name, else as filters name it
        const { type } = this;
        if (type.table[TABLE].fields.includes(name)) {
            return name;
        }
        const flag = (await this.#fields()).find(name, this.flags.context.localization);

        // refuse an unknown name
        if (flag === undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `field '${name}' is invalid: unknown to '${type.plural}'`,
            );
        }

        return flag.path.join(".");
    }

    /** Find the column of a field rows sort and group by, refusing an attachment. */
    async #ordered(name: string): Promise<string> {
        // find it as a column is found
        const { type } = this;
        const column = await this.#column(name);

        // refuse an attachment, as an object may have several
        if (type.attachments.some(({ object }) => object.plural === column)) {
            throw CliError.of(
                "USAGE_INVALID",
                `field '${name}' is invalid: '${type.plural}' may have several`,
            );
        }

        return column;
    }
}

/** Read a flag's label where its name does not say it. */
function labelOf({ name, label }: Flag): Pick<CommandOption, "description"> {
    const written = label === undefined ? name : TERMINAL_SOURCE.render(label);
    const isSaid = written.toLowerCase().replaceAll(" ", "-") === name;

    return isSaid ? {} : { description: TERMINAL_SOURCE.capitalize(written) };
}

/** Write a value a flag takes, none for a yes or no. */
function exampleOf({ type, isFile }: Flag): string | undefined {
    switch (type.kind) {
        case "boolean":
            return undefined;
        case "choice":
            return Flag.words(type.choices, TERMINAL_SOURCE).join("|");
        case "object":
            return "id";
        case "time":
        case "date":
            return "@tomorrow";
        case "duration":
            return '"1h 30m"';
        case "person":
            return "@nora";
        case "number":
            return "12";
        case "fields":
            return "title,due";
        case "email":
            return "nora@example.com";
        case "url":
            return "https://example.com";
        case "phone":
            return "+41441234567";
        case "language":
            return "de";
        case "zone":
            return "Europe/Zurich";
        case "json":
        case "struct":
        case "variant":
            return isFile ? "photo.jpg" : "json";
        case "text":
        case "message":
            return "text";
    }
}
