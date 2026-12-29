import { principal } from "@destack/access";
import {
    Comparable,
    Condition,
    Filter,
    type FilterOptions,
    type JsonCondition,
    Now,
    Placeholder,
    TABLE,
} from "@destack/db";
import type { Localization, Message } from "@destack/locale";
import {
    Duration,
    type JsonObject,
    JsonValue,
    nth,
    PlainDate,
    present,
    schema,
    SchemaReference,
    TimeZone,
    toJsonSchema,
    WEEK_DAYS,
} from "@destack/schema";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { ActionInput } from "../declare/input.ts";
import { me } from "../declare/variable.ts";
import { ObjectError } from "../error/error.ts";
import { FieldChoice } from "../field/choice.ts";
import type { Field } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import { Markdown } from "../markdown/markdown.ts";
import { Casing } from "../object/name.ts";
import { ObjectType } from "../object/object.ts";
import { ValueType } from "../presentation/value.ts";
import type { RelationGraph } from "../query/query.ts";
import { TextSpan } from "../sequence/mark.ts";
import type { Undo } from "../text/chunk.ts";
import { OBJECT_SCHEMAS, Presentation } from "../trait/presentable.ts";

/** The characters a POSIX shell reads as one word without quotes. */
const PLAIN_WORD = /^[\w@%+=:,./-]+$/u;

/** The operator matching what another does not, objects without a value included. */
const NEGATIONS: Readonly<Record<string, string>> = {
    eq: "ne",
    in: "notIn",
    ne: "eq",
    notIn: "in",
    isNull: "isNotNull",
    isNotNull: "isNull",
    like: "notLike",
    ilike: "notIlike",
};

/** The operators comparing with a lower or higher value. */
const ORDERED: ReadonlySet<string> = new Set(["lt", "lte", "gt", "gte"]);

/** The shape of a named value, such as `@me` or `@friday`. */
const NAMED_VALUE = /^@[a-z]+$/u;

/** The shape of a calendar date, which a date the calendar lacks also has. */
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

/** The flag of a passage to replace, beside the flag of its text. */
const FIND = "find";

/** The replacements of a splice as words. */
const REPLACEMENTS = schema.array(
    schema.object({ find: schema.json().exactOptional(), text: schema.json() }),
);

/** The word a filter takes for no value, beside null. */
const NONE = "none";

/** The days of `@name`, by their offset from today. */
const RELATIVE_DAYS: Readonly<Record<string, number>> = { yesterday: -1, today: 0, tomorrow: 1 };

/** The weekdays of `@name`, Monday first as ISO 8601 numbers them from 1. */
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** The named schema of a stored file, from the `object.file` id of `ObjectFile`. */
const FILE_SCHEMA = "object.file";

/** The milliseconds of a day. */
const DAY_MILLISECONDS = 86_400_000;

/** The units a duration flag writes, largest first, as `Duration.read` reads them. */
const DURATION_UNITS = [
    ["w", 604_800_000],
    ["d", 86_400_000],
    ["h", 3_600_000],
    ["m", 60_000],
    ["s", 1000],
    ["ms", 1],
] as const;

/** What reading and writing flags needs from where they run. */
export interface FlagContext {
    /** Whether a condition's `@name` reads as its value now, or as a variable each reader fills. */
    readonly names: "value" | "variable";
    /** The person's identifier, which `@me` reads as, absent when no one is signed in. */
    readonly me: string | undefined;
    /** The time now in milliseconds, which `@today` and the weekdays count from. */
    readonly now: number;
    /** The person's time zone, where days start. */
    readonly timeZone: string;
    /** Find the object or person a word names: a key, a @handle, an email or an identifier. */
    readonly find: (word: string, type: FlagObjects) => Promise<Subject>;
    /** Read the identifier of the object of an identity a word names: its key or identifier. */
    readonly identify: (word: string, identity: string) => Promise<string>;
    /** Write an object, a person or a mention as the word a flag takes, such as its key. */
    readonly word: (subject: Subject, type: FlagObjects) => string;
    /** Send the file at a path as the value its flag's field stores. */
    readonly send: (path: string, flag: Flag) => Promise<JsonValue>;
    /** Write a flag's name as the caller does, such as `--due` or `due`. */
    readonly option: (flag: Flag) => string;
    /** The language labels and choice titles render in. */
    readonly localization: Localization;
}

/** The objects or people a word names: an input's type, or anything for a mention. */
export type FlagObjects = Extract<ValueType, { readonly kind: "object" | "person" }> | "mention";

/** What a flag takes: a field's value, or an input's objects, which may be several. */
export type FlagType =
    | Exclude<ValueType, { readonly kind: "object" }>
    | (Extract<ValueType, { readonly kind: "object" }> & { readonly isSeveral?: boolean });

/** A day as the times a filter compares, the next day's start left out. */
export interface FlagDay {
    /** The day's start, or the variable of it. */
    readonly start: JsonValue;
    /** The next day's start, or the variable of it. */
    readonly end: JsonValue;
}

/** How a flag reads in help: its line, and the value it takes. */
export interface FlagUsage {
    /** The flag's line, such as `Status: todo (To do), done`. */
    readonly description: string;
    /** The value's name, such as `date|@day` or `low|normal|high`, absent for a yes or no. */
    readonly argument: string | undefined;
}

/** One field or input as a command-line option. */
export class Flag {
    /** The flag's name: its path in kebab case, or a property's option and name. */
    readonly name: string;
    /** The path of the input property it sets, nested for a struct's member. */
    readonly path: readonly string[];
    /** The path of its value in an object as people read it, such as `tags` for `taggings`. */
    readonly key: readonly string[];
    /** What it takes. */
    readonly type: FlagType;
    /** Its field's or input's label, absent for none. */
    readonly label: Message | string | undefined;
    /** Whether it takes null, which clears the value. */
    readonly isNullable: boolean;
    /** Whether a call must give it. */
    readonly isRequired: boolean;

    /** Create a flag. */
    constructor(
        definition: Pick<Flag, "name" | "path" | "type" | "label" | "isNullable" | "isRequired"> &
            Partial<Pick<Flag, "key">>,
    ) {
        // copy the definition
        this.name = definition.name;
        this.path = definition.path;
        this.key = definition.key ?? definition.path;
        this.type = definition.type;
        this.label = definition.label;
        this.isNullable = definition.isNullable;
        this.isRequired = definition.isRequired;
    }

    /** Create the flag of a property people add, from its path in queries and its name. */
    static property(path: string, name: string, field: Field): Flag {
        return new Flag({
            name: `property ${name}`,
            path: path.split("."),
            key: ["properties", name],
            type: field.valueType,
            label: field.label,
            isNullable: true,
            isRequired: false,
        });
    }

    /** Copy the flag with some of its definition changed. */
    with(changes: Partial<Pick<Flag, "name" | "path" | "key">>): Flag {
        const { name, path, key, type, label, isNullable, isRequired } = this;

        return new Flag({ name, path, key, type, label, isNullable, isRequired, ...changes });
    }

    /** Read a flag's text as its value, `null` clearing it. */
    async parse(text: string, context: FlagContext): Promise<JsonValue> {
        return text === "null" ? this.#null(context) : await this.#word(text, context);
    }

    /** Read a JSON value, with each word in it as its flag's text. */
    async read(value: JsonValue, context: FlagContext): Promise<JsonValue> {
        // read each word of a list of objects, where a title may have a comma
        const { type } = this;
        if (type.kind === "object" && type.isSeveral === true) {
            return await Promise.all(
                [value]
                    .flat()
                    .map(async (each) =>
                        typeof each === "string" ? await context.find(each, type) : each,
                    ),
            );
        }

        // keep plain text and exact values as given
        const isPlain = type.kind === "text" && type.form === "plain";

        return typeof value === "string" && !isPlain ? await this.#word(value, context) : value;
    }

    /** Read the name of a named value: `me` for a person, `friday` or `@friday` for a time. */
    named(value: JsonValue): string | undefined {
        // read a person's only name
        const { kind } = this.type;
        if (typeof value !== "string") {
            return undefined;
        } else if (kind === "person") {
            return value === "@me" ? "me" : undefined;
        }

        // read a day with or without its sign
        const name = value.toLowerCase().replace(/^@/u, "");
        const isDay = Object.hasOwn(RELATIVE_DAYS, name) || WEEKDAYS.includes(name);
        const isTime = kind === "time" || kind === "date";

        return isTime && (isDay || NAMED_VALUE.test(value)) ? name : undefined;
    }

    /** The value the field stores for none: its choice for it, else null. */
    get none(): JsonValue {
        const choices = this.type.kind === "choice" ? this.type.choices : [];

        return choices.find(({ value }) => FieldChoice.isNone(value))?.value ?? null;
    }

    /** Report whether a filter asks for no value: null, or `none` outside text and choices. */
    isNone(value: JsonValue): boolean {
        // read `none` as a word, except in text and where a choice has the name
        const { type } = this;
        const isWord = typeof value === "string" && value.toLowerCase() === NONE;
        const isTaken =
            type.kind === "text" ||
            (type.kind === "choice" &&
                type.choices.some((each) => String(each.value).toLowerCase() === NONE));

        return value === null || (isWord && !isTaken);
    }

    /** Read the day a time's word is, absent for an exact time. */
    day(value: JsonValue, context: FlagContext): FlagDay | undefined {
        // skip other values, and a moment
        const { type } = this;
        const name = this.named(value);
        if (type.kind !== "time" || typeof value !== "string" || name === "now") {
            return undefined;
        }

        // keep a named day as a variable where conditions are stored
        if (name !== undefined && context.names === "variable") {
            const start = variableFor(this, name, context);
            const next = present(Now.parse(start.placeholder), name).plus({ days: 1 });

            return { start, end: { placeholder: next.placeholder } };
        }

        // read a date, or a named day's
        const named = name === undefined ? undefined : namedValues(context)[name];
        const date =
            typeof named === "number"
                ? TimeZone.date(context.timeZone, named)
                : PlainDate.safeParse(value).data;
        if (date === undefined) {
            return undefined;
        }
        const at = (each: PlainDate) =>
            TimeUnit.count(TimeZone.instant(context.timeZone, each, "00:00"), type.unit);

        return { start: at(date), end: at(PlainDate.add(date, { days: 1 })) };
    }

    /** Read a word as the flag's value. */
    async #word(text: string, context: FlagContext): Promise<JsonValue> {
        // read a person, the signed-in one for @me
        const { type } = this;
        if (type.kind === "person") {
            return text === "@me"
                ? principal.user.reference(Scope.universe.id, this.#me(context))
                : await context.find(text, type);
        }
        // read each object of a list by its key, title or identifier
        else if (type.kind === "object" && type.isSeveral === true) {
            const words = text.split(",").map((word) => word.trim());

            return await Promise.all(words.map((word) => context.find(word, type)));
        }
        // read an object by its key or identifier, and an identifier from a key
        else if (type.kind === "object") {
            return await context.find(text, type);
        } else if (type.kind === "text" && type.form === "identifier") {
            return await context.identify(text, type.identity);
        }
        // read Markdown, finding each typed mention
        else if (type.kind === "text" && type.form === "spans") {
            return JsonValue.of(await this.#spans(text, type.schema, context));
        }
        // read the names of fields as options write them, such as job-title
        else if (type.kind === "fields") {
            return text.split(",").map((name) => Casing.camel(name.trim()));
        }
        // send a file from its path
        else if (this.isFile) {
            return await context.send(text, this);
        }

        return this.#scalar(text, context);
    }

    /** Write a value as the flag's text, the inverse of parse. */
    format(value: JsonValue, context: Pick<FlagContext, "me" | "timeZone" | "word">): string {
        const { type } = this;

        // write null, and a file, whose path a stored file lacks
        if (value === null) {
            return "null";
        } else if (this.isFile) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '--${this.name}' is invalid: takes the path of a file to send`,
            );
        }
        // write a person, the signed-in one as @me
        else if (type.kind === "person") {
            const subject = Subject.parse(value);

            return subject.id === context.me ? "@me" : context.word(subject, type);
        }
        // write an object by its key or identifier, several separated by commas
        else if (type.kind === "object") {
            const subjects = schema.array(Subject).parse([value].flat());

            return subjects.map((subject) => context.word(subject, type)).join(",");
        }
        // write spans as Markdown, each mention as the word that finds it
        else if (type.kind === "text" && type.form === "spans") {
            const spans = schema.array(TextSpan).parse(value);
            const blocks = type.schema.nest(spans);

            return Markdown.stringify(
                blocks,
                (subject) => context.word(subject, "mention"),
                "word",
            );
        }
        // write a time as its date at midnight, else as an instant
        else if (type.kind === "time") {
            const milliseconds = ValueType.milliseconds(type, value);
            const date = TimeZone.date(context.timeZone, milliseconds);
            const midnight = TimeZone.instant(context.timeZone, date, "00:00");

            return midnight === milliseconds ? date : new Date(milliseconds).toISOString();
        }
        // write the names of fields as options write them
        else if (type.kind === "fields") {
            return schema
                .array(schema.string())
                .parse(value)
                .map((name) => Casing.kebab(name))
                .join(",");
        }
        // write a duration in its short form, such as 1h 30m
        else if (type.kind === "duration") {
            return shortDuration(ValueType.milliseconds(type, value));
        }

        return String(
            schema.union([schema.string(), schema.number(), schema.boolean()]).parse(value),
        );
    }

    /** Read how the flag reads in help: its line, and the value it takes. */
    usage(localization: Localization, form: "words" | "json" = "words"): FlagUsage {
        // read the title, and whether null clears the value
        const { type } = this;
        const title = this.#title(localization);
        const nullable = this.isNullable ? "|null" : "";

        // take a yes or no, a choice by its values and titles, and an object
        if (type.kind === "boolean") {
            return { description: `Set ${this.name.replaceAll("-", " ")}`, argument: undefined };
        } else if (type.kind === "choice") {
            const titles = choiceTitles(type.choices, localization);
            const values = type.choices.map(({ value }) => String(value)).join("|");

            return {
                description: `${title}: ${titles.join(", ")}`,
                argument: `${values}${nullable}`,
            };
        } else if (type.kind === "object" && type.isSeveral === true) {
            return form === "json"
                ? { description: `${title}, a list`, argument: "title|id" }
                : { description: `${title}, separated by commas`, argument: "title|id,title|id" };
        } else if (type.kind === "object" || (type.kind === "text" && type.form === "identifier")) {
            return { description: title, argument: `key|id${nullable}` };
        }
        // take a day, a duration, a person, Markdown and a file, each with how to write it
        else if (type.kind === "time" || type.kind === "date") {
            return {
                description: `${title}: a date such as 2026-10-09, or a day such as @tomorrow`,
                argument: `date|@day${nullable}`,
            };
        } else if (type.kind === "duration") {
            return {
                description: `${title}: a duration such as 1h 30m, 2d or PT1H30M`,
                argument: `duration${nullable}`,
            };
        } else if (type.kind === "person") {
            return {
                description: `${title}: a person's @handle or email, or a user or agent identifier`,
                argument: `@handle|email|id${nullable}`,
            };
        } else if (type.kind === "text" && type.form === "spans") {
            return {
                description: `${title}: Markdown, mentions as @TASK-1, @handle or an identifier`,
                argument: "markdown",
            };
        } else if (type.kind === "fields") {
            return { description: `${title}, separated by commas`, argument: "field,field" };
        } else if (this.isFile) {
            return { description: `${title}, from a file, null for none`, argument: "path" };
        }

        // take a whole or any number, or text
        const argument =
            type.kind === "number" ? (type.step === 1 ? "integer" : "number") : "string";

        return { description: title, argument: `${argument}${nullable}` };
    }

    /** Quote a word for a POSIX shell, as is where no character needs quoting. */
    static quote(word: string): string {
        return PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
    }

    /** Whether the flag takes a stored file. */
    get isFile(): boolean {
        return isFile(this.type);
    }

    /** Read the flag's label in a language, else its words. */
    #title(localization: Localization): string {
        return this.label === undefined
            ? `The ${this.name.replaceAll("-", " ")}`
            : localization.capitalize(
                  typeof this.label === "string" ? this.label : localization.render(this.label),
              );
    }

    /** Read null, refusing it for a flag that takes none. */
    #null(context: FlagContext): null {
        if (!this.isNullable) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '${context.option(this)}' is invalid: takes no null`,
            );
        }

        return null;
    }

    /** Read the signed-in person's identifier, refusing @me without one. */
    #me(context: FlagContext): string {
        if (context.me === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '${context.option(this)}' is invalid: @me needs a signed-in person`,
            );
        }

        return context.me;
    }

    /** Write each choice as a person types it: its value where that is a word, else its title. */
    static words(choices: readonly FieldChoice[], localization: Localization): string[] {
        return choices.map(({ value, title }) => {
            const word = String(value);
            const read = title === undefined ? word : localization.render(title);

            return wordsOf(read) === wordsOf(word)
                ? word
                : read.toLowerCase().replaceAll(/\s+/gu, "-");
        });
    }

    /** Read a scalar's text: a choice, a number, a yes or no, a day, a duration or text. */
    #scalar(text: string, context: FlagContext): JsonValue {
        // read a choice by its value or its title
        const { type } = this;
        if (type.kind === "choice") {
            const found = type.choices.find(
                ({ value, title }) =>
                    wordsOf(String(value)) === wordsOf(text) ||
                    (title !== undefined &&
                        wordsOf(context.localization.render(title)) === wordsOf(text)),
            );
            if (found === undefined) {
                const { localization } = context;
                const words = Flag.words(type.choices, localization);
                const label = localization.render(this.label ?? this.name);
                throw ObjectError.of(
                    "CHOICE_INVALID",
                    `option '${context.option(this)}' is invalid: takes '${words.join("', '")}'`,
                    {
                        data: {
                            label: localization.capitalize(label),
                            choices: localization.list(words, { type: "disjunction" }),
                        },
                    },
                );
            }

            return found.value;
        }
        // read a number and a yes or no
        else if (type.kind === "number") {
            const number = text.trim() === "" ? Number.NaN : Number(text);
            if (Number.isNaN(number)) {
                throw ObjectError.of(
                    "FLAG_INVALID",
                    `option '${context.option(this)}' is invalid: takes a number`,
                );
            }

            return number;
        } else if (type.kind === "boolean") {
            if (text !== "true" && text !== "false") {
                throw ObjectError.of(
                    "FLAG_INVALID",
                    `option '${context.option(this)}' is invalid: takes true or false`,
                );
            }

            return text === "true";
        }

        // read a time, a date and a duration, a named day included
        const name = this.named(text);
        const named = name === undefined ? undefined : namedValues(context)[name];
        if (name !== undefined && named === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '${context.option(this)}' value '${text}' is invalid: unknown`,
            );
        }

        return literalOf(type, this.path, named ?? text, context);
    }

    /** Read Markdown as a text field's spans, each typed mention as the subject its word finds. */
    async #spans(
        text: string,
        textSchema: Extract<ValueType, { readonly form: "spans" }>["schema"],
        context: FlagContext,
    ): Promise<TextSpan[]> {
        // read the Markdown as the field allows it, noting each typed word where the field has mentions
        const words = new Set<string>();
        const note = (word: string) => void words.add(word);
        const hasMentions = textSchema.nodes.has("mention");
        const spans = textSchema.flatten(
            Markdown.parse(text, hasMentions ? { mention: note } : {}),
        );
        if (words.size === 0) {
            return spans;
        }

        // find the subject of each word once, and read the Markdown with them
        const found = new Map(
            await Promise.all(
                [...words].map(
                    async (word) => [word, await context.find(word, "mention")] as const,
                ),
            ),
        );

        return textSchema.flatten(Markdown.parse(text, { mention: (word) => found.get(word) }));
    }
}

/** What a call needs of its flags: each required one, one text, or replacements in one. */
export type FlagRequirement = "each" | "text" | "replacements";

/** The flags of one call, or of a list's filters. */
export class FlagSet {
    /** The object type whose fields and inputs the flags set. */
    readonly type: ObjectType;
    /** The flags. */
    readonly flags: readonly Flag[];
    /** What a call needs of its flags. */
    readonly requirement: FlagRequirement;

    /** Keep a type's flags. */
    constructor(type: ObjectType, flags: readonly Flag[], requirement: FlagRequirement) {
        this.type = type;
        this.flags = flags;
        this.requirement = requirement;
    }

    /** Read the flags of a call's inputs: one per scalar, a struct's and a variant's per member. */
    static of(
        type: ObjectType,
        inputs: readonly ActionInput[],
        requirement: FlagRequirement,
    ): FlagSet {
        // read an attachment by the type it points to, as objects are written
        const attached = new Map(
            type.attachedReferences.map(({ attachment, target }) => [
                attachment.object.plural,
                target,
            ]),
        );
        const flags = inputs
            .flatMap((input) => flagsOf(input, [input.name], input.presence === "required"))
            .map((flag) => {
                const target = attached.get(flag.path.join("."));

                return target === undefined
                    ? flag
                    : flag.with({ name: target.name, key: [target.plural] });
            });

        return new FlagSet(type, flags, requirement);
    }

    /** Read a method's flags, leaving out its route and the fields people do not set. */
    static method(type: ObjectType, method: string): FlagSet {
        // take a replacement's text fields as one flag of Markdown each
        const declared = type.method(method);
        if (declared.kind === "replace") {
            return FlagSet.of(type, textInputs(type), "text");
        }
        // take a splice's passage, as the text that allows most reads it, and texts
        else if (declared.kind === "splice") {
            const texts = textInputs(type);
            const nodes = ({ name }: ActionInput) => type.fields[name]?.textSchema?.nodes.size ?? 0;
            const [widest] = texts.toSorted((one, other) => nodes(other) - nodes(one));
            const find = present(widest, "a text of a type that splices")
                .as(FIND)
                .labeled("Passage to replace");

            return FlagSet.of(type, [find, ...texts], "replacements");
        }

        // take the inputs of fields people see, a creation's parent, the required ones, and the others
        const shown = visibleFields(type);
        const inputs = type
            .inputs(method)
            .filter(
                ({ name, presence }) =>
                    type.fields[name] === undefined ||
                    type.fields[name].textSchema !== undefined ||
                    shown.has(name) ||
                    (declared.kind === "create" && name === "parent") ||
                    presence === "required",
            );

        // take all text fields for an update beside a replace
        const isReplaceable =
            declared.kind === "update" &&
            Object.values(type.methods).some((each) => each.kind === "replace");
        const given = new Set(inputs.map(({ name }) => name));
        const texts = isReplaceable ? textInputs(type).filter(({ name }) => !given.has(name)) : [];

        return FlagSet.of(type, [...inputs, ...texts], "each");
    }

    /** Read a list's flags, one per scalar field people see and per attached type, such as tags. */
    static filter(type: ObjectType, relations: RelationGraph): FlagSet {
        // take each field people see, and each reference, such as the canvas of a shape
        const shown = visibleFields(type);
        const inputs = Object.entries(type.fields)
            .filter(([name, { textSchema, isHidden, target }]) => {
                const isReference = target !== undefined && !isHidden;

                return textSchema === undefined && (shown.has(name) || isReference);
            })
            .map(([name, field]) =>
                field
                    .actionInput(
                        field.relationAt(name),
                        "optional",
                        relations.valueType(type, name),
                    )
                    .as(name),
            );

        // take each attached type
        const attached = type
            .filters({}, relations)
            .flatMap(({ input }) =>
                type.attachedReferences.some(
                    ({ attachment }) => attachment.object.plural === input.name,
                )
                    ? [input]
                    : [],
            );

        return FlagSet.of(type, [...inputs, ...attached], "each");
    }

    /** Read a filter's flags, one per field it compares, those people do not see included. */
    static fields(type: ObjectType, relations: RelationGraph): FlagSet {
        // add each other field a word gives
        const { flags, requirement } = FlagSet.filter(type, relations);
        const known = new Set(flags.map(({ key }) => key.join(".")));
        const others = fieldNames(type).flatMap((name) => {
            // read what its words give
            const value = relations.valueType(type, name);
            const label = type.fields[name]?.label;
            const isKnown = known.has(name) || value.kind === "json";

            return isKnown
                ? []
                : [
                      new Flag({
                          name: Casing.kebab(name),
                          path: [name],
                          type: value,
                          label,
                          isNullable: true,
                          isRequired: false,
                      }),
                  ];
        });

        return new FlagSet(type, [...flags, ...others], requirement);
    }

    /** Add a flag for each property people added to the type, under its name. */
    adding(properties: Readonly<Record<string, Field>>, localization: Localization): FlagSet {
        // read each by its path in queries
        const added = Object.entries(properties).map(([path, field]) => {
            // name it as people did
            const label = present(field.label, "a property's name");

            return Flag.property(path, localization.render(label), field);
        });

        return new FlagSet(this.type, [...this.flags, ...added], this.requirement);
    }

    /** Read the given flags' texts as the call's input, refusing a missing required one. */
    async parse(
        options: Readonly<Record<string, string | boolean>>,
        context: FlagContext,
    ): Promise<JsonObject> {
        // read each given flag at its path, a yes or no as given
        let input: JsonObject = {};
        for (const flag of this.flags) {
            const given = options[flag.name];
            if (given !== undefined) {
                const value = typeof given === "boolean" ? given : await flag.parse(given, context);
                input = assign(input, flag.path, value);
            }
        }

        return input;
    }

    /** Read the flags of a splice, each passage beside the text given in the same place. */
    async replacements(
        options: Readonly<Record<string, readonly string[]>>,
        context: FlagContext,
    ): Promise<JsonObject> {
        // take the one text given, none where the JSON input has the replacements
        const given = this.#texts().filter(({ name }) => options[name] !== undefined);
        const [flag, other] = given;
        const finds = options[FIND] ?? [];
        if (flag === undefined) {
            return {};
        }

        // refuse a second text, and a passage without its text
        const texts = options[flag.name] ?? [];
        const isAppending = finds.length === 0 && texts.length === 1;
        if (other !== undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '${context.option(other)}' is invalid: '${context.option(flag)}' is given too`,
            );
        } else if (!isAppending && finds.length !== texts.length) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '--${FIND}' is invalid: must be given once for each '${context.option(flag)}'`,
            );
        }

        // read each passage as the text it is in
        const replacements = texts.map((text, index) => {
            const find = finds[index];

            return find === undefined ? { text } : { find, text };
        });

        return await this.read({ field: nth(flag.path, 0), replacements }, context);
    }

    /** Read a splice's JSON input, each passage as its text field's Markdown. */
    async #replacements(input: JsonObject, context: FlagContext): Promise<JsonObject> {
        // leave an input of another shape to the method, which refuses it
        const flag = this.#texts().find(({ path }) => path[0] === input["field"]);
        const written = REPLACEMENTS.safeParse(input["replacements"]).data;
        if (flag === undefined || written === undefined) {
            return input;
        }

        // read the words of each passage
        const replacements = await Promise.all(
            written.map(async ({ find, text }) => ({
                ...(find === undefined ? {} : { find: await flag.read(find, context) }),
                text: await flag.read(text, context),
            })),
        );

        return { ...input, replacements };
    }

    /** Write the blocks without text of their own that a splice removed, absent for none. */
    removals(field: string, undo: Undo, context: Pick<FlagContext, "word">): string | undefined {
        // read the blocks its undo restores
        const flag = present(
            this.#texts().find(({ path }) => path[0] === field),
            `the flag of text field '${field}'`,
        );
        const blocks = this.type.fields[field]?.textSchema?.nodes;
        const spans = undo.inverse
            .flatMap((edit) => ("restore" in edit ? edit.restore : []))
            .flatMap((piece) => ("node" in piece ? [{ node: piece.node }] : []))
            .filter(({ node }) => {
                const block = blocks?.get(node.type);

                return block?.kind === "block" && block.content === "none";
            });

        return spans.length === 0
            ? undefined
            : flag.format(JsonValue.of(spans), { ...context, me: undefined, timeZone: "UTC" });
    }

    /** List the flags of text fields. */
    #texts(): readonly Flag[] {
        return this.flags.filter(({ path }) => this.#isText(nth(path, 0)));
    }

    /** Read a call's JSON input by the names people give fields, each word as its flag's text. */
    async read(input: JsonObject, context: FlagContext): Promise<JsonObject> {
        // read the replacements of a splice
        if (this.requirement === "replacements") {
            return await this.#replacements(input, context);
        }

        // name each field as its flag does
        const keyed = this.#keyed(input, context);
        let read = keyed;

        // read each flag's words
        for (const flag of this.flags) {
            // move each given value from where people read it to its input
            const given = valueAt(keyed, flag.key);
            if (given !== undefined) {
                const value = given === null ? null : await flag.read(given, context);
                read = assign(omit(read, flag.key), flag.path, value);
            }
        }

        return read;
    }

    /** Move each value of a name people give a field to the field's key. */
    #keyed(input: JsonObject, { localization }: FlagContext): JsonObject {
        let keyed = input;
        for (const name of Object.keys(input)) {
            // leave a value under its key or a field's own name, and a name no flag has
            const isKey =
                Object.hasOwn(this.type.fields, name) ||
                this.flags.some(({ key }) => key[0] === name);
            const flag = isKey ? undefined : this.find(name, localization);

            // refuse a field given under two names
            if (flag !== undefined && valueAt(keyed, flag.key) !== undefined) {
                throw ObjectError.of(
                    "FLAG_INVALID",
                    `'${name}' is invalid: '${flag.key.join(".")}' is given too`,
                );
            }
            // move the value to the key
            else if (flag !== undefined) {
                keyed = assign(omit(keyed, [name]), flag.key, present(input[name], name));
            }
        }

        return keyed;
    }

    /**
     * Read a filter as its conditions, written or as JSON, with each word as its flag's text.
     *
     * A value matches itself, a list any of its values, and an object of operators each of them.
     * An object without a value differs from any value.
     */
    async where(input: string | JsonObject, context: FlagContext): Promise<JsonCondition[]> {
        // read a written filter as JSON first, and an empty one as none
        if (typeof input === "string" && input.trim() === "") {
            return [];
        } else if (typeof input === "string") {
            const written = Filter.parse(input, this.#grammar(context));

            return await this.where(JsonValue.object(written), context);
        }

        // read each flag's value
        let rest = input;
        const conditions: JsonCondition[] = [];
        for (const flag of this.flags) {
            const given = valueAt(input, flag.key);
            if (given !== undefined) {
                rest = omit(rest, flag.key);
                conditions.push(...(await this.#compared(flag, given, context)));
            }
        }

        // read the filters in each combination, and keep the rest as a condition
        const { AND: all, OR: any, NOT: not, ...others } = rest;
        for (const each of all === undefined ? [] : filtersOf(all)) {
            conditions.push(...(await this.where(each, context)));
        }
        if (any !== undefined) {
            const read = filtersOf(any).map(async (each) => both(await this.where(each, context)));
            conditions.push({ OR: await Promise.all(read) });
        }
        if (not !== undefined) {
            conditions.push(await this.#not(JsonValue.object(not), context));
        }

        return Object.keys(others).length === 0
            ? conditions
            : [...conditions, Condition.json(Condition.schema.parse(others))];
    }

    /** Read a filter's negation, which an object without the value it compares meets too. */
    async #not(input: JsonObject, context: FlagContext): Promise<JsonCondition> {
        // negate each entry, any of which may fail
        const { AND: all, OR: any, NOT: not, ...others } = input;
        let rest: JsonObject = others;
        const negated: Promise<JsonCondition>[] = [];
        for (const flag of this.flags) {
            const given = valueAt(input, flag.key);
            if (given !== undefined) {
                rest = omit(rest, flag.key);
                const operators = Object.entries(objectOf(given) ?? { eq: given });
                negated.push(
                    ...operators.map(([operator, value = null]) =>
                        this.#compare(flag, NEGATIONS[operator] ?? operator, value, context).then(
                            (read) =>
                                NEGATIONS[operator] === undefined
                                    ? { OR: [{ NOT: read }, this.#match(flag, [null])] }
                                    : read,
                        ),
                    ),
                );
            }
        }

        // negate the filters in each combination
        const inverse = (each: JsonObject) => this.#not(each, context);
        negated.push(...(all === undefined ? [] : filtersOf(all).map(inverse)));
        if (any !== undefined) {
            negated.push(Promise.all(filtersOf(any).map(inverse)).then(both));
        }
        if (not !== undefined) {
            negated.push(this.where(JsonValue.object(not), context).then(both));
        }

        // negate the rest as a condition
        if (Object.keys(rest).length > 0) {
            const condition = Condition.json(Condition.schema.parse(rest));
            negated.push(Promise.resolve({ NOT: condition }));
        }
        const read = await Promise.all(negated);
        const [only] = read;

        return read.length === 1 && only !== undefined ? only : { OR: read };
    }

    /** Compare a flag's field by each operator given, else match any of the values. */
    async #compared(flag: Flag, given: JsonValue, context: FlagContext): Promise<JsonCondition[]> {
        // match any of the values
        const operators = objectOf(given);
        if (operators === undefined) {
            return [await this.#any(flag, given, context)];
        }

        // meet every operator
        return await Promise.all(
            Object.entries(operators).map(([operator, value = null]) =>
                this.#compare(flag, operator, value, context),
            ),
        );
    }

    /** Write a call's input as the flags' words, each flag of a given value once. */
    format(values: JsonObject, context: Pick<FlagContext, "me" | "timeZone" | "word">): string[] {
        return this.flags.flatMap((flag) => {
            // write a yes or no as the flag alone or negated, and others with their text
            const value = valueAt(values, flag.path);
            if (value === undefined) {
                return [];
            } else if (flag.type.kind === "boolean" && typeof value === "boolean") {
                return [value ? `--${flag.name}` : `--no-${flag.name}`];
            }

            return [`--${flag.name}`, flag.format(value, context)];
        });
    }

    /** Refuse an input that lacks a required one, naming the flag that gives it. */
    require(input: JsonObject): void {
        // require one text flag, or the replacements it gives
        const texts = this.#texts();
        const isGiven =
            this.requirement === "replacements"
                ? input["replacements"] !== undefined
                : texts.some(({ path }) => input[nth(path, 0)] !== undefined);
        if (this.requirement !== "each" && !isGiven) {
            const named = texts.map((flag) => `--${flag.name}`);
            throw ObjectError.of("FLAG_REQUIRED", `one of '${named.join("', '")}' is required`);
        }

        // require each required flag's value
        const missing =
            this.requirement === "each"
                ? this.flags.filter(
                      (flag) => flag.isRequired && valueAt(input, flag.path) === undefined,
                  )
                : [];
        if (missing.length > 0) {
            const named = missing.map((flag) => `--${flag.name}`);
            throw ObjectError.of("FLAG_REQUIRED", `'${named.join("', '")}' is required`);
        }
    }

    /** Read the given flags as a list's condition, each comma-separated value as one choice. */
    async condition(
        options: Readonly<Record<string, string | boolean>>,
        context: FlagContext,
    ): Promise<JsonCondition[]> {
        const conditions: JsonCondition[] = [];
        for (const flag of this.flags) {
            // read each value, joining several as any of them
            const given = options[flag.name];
            if (given === undefined) {
                continue;
            }
            const texts = typeof given === "boolean" ? [String(given)] : given.split(",");
            const values = texts.map((text) => (text === "null" ? null : text));
            conditions.push(await this.#any(flag, values, context));
        }

        return conditions;
    }

    /** Read how filters read and write the type's fields. */
    static options(type: ObjectType, relations: RelationGraph): FilterOptions {
        return {
            ...FlagSet.#columns(type),
            references: new Set(
                Object.entries(type.fields).flatMap(([name, field]) =>
                    field.reference === "object" ||
                    relations.valueType(type, name).kind === "person"
                        ? [name]
                        : [],
                ),
            ),
            texts: new Set(
                Object.keys(type.fields).filter((name) => {
                    const valueType = relations.valueType(type, name);

                    return valueType.kind === "text" && valueType.form !== "identifier";
                }),
            ),
        };
    }

    /** Read the fields a type's filters compare, and whether they search. */
    static #columns(type: ObjectType): FilterOptions {
        return {
            fields: new Set(fieldNames(type)),
            maps: new Set(
                Object.keys(type.fields).filter((name) => type.fields[name]?.type === "json"),
            ),
            isSearched: type.declared.searchable !== undefined,
        };
    }

    /** Read the aliases a written filter takes for each flag, in lower case with hyphens. */
    aliases(localization: Localization): ReadonlyMap<string, readonly string[]> {
        return new Map([...this.#named(localization)].map(([name, { key }]) => [name, key]));
    }

    /** Find the flag of a name people give it: its field, its option or its label. */
    find(name: string, localization: Localization): Flag | undefined {
        return this.#named(localization).get(FlagSet.#alias(name));
    }

    /** Read each flag by its aliases. */
    #named(localization: Localization): ReadonlyMap<string, Flag> {
        // read each field by its own name first, then as an option and by its label
        const { flags } = this;
        const named = [
            ...flags.map((flag) => [flag.key.join("."), flag] as const),
            ...flags.map((flag) => [flag.name, flag] as const),
            ...flags.flatMap((flag) =>
                flag.label === undefined ? [] : [[localization.render(flag.label), flag] as const],
            ),
        ].map(([name, flag]) => [FlagSet.#alias(name), flag] as const);

        return new Map(named.toReversed());
    }

    /** Write a name as an alias, in lower case with hyphens. */
    static #alias(name: string): string {
        return name.trim().toLowerCase().replaceAll(/\s+/gu, "-");
    }

    /** Read how a written filter reads these flags' fields, leaving each word to its flag. */
    #grammar({ localization }: FlagContext): FilterOptions {
        return {
            ...FlagSet.#columns(this.type),
            aliases: this.aliases(localization),
            texts: new Set(
                this.flags.flatMap(({ type: value, key }) =>
                    value.kind === "text" && value.form !== "identifier" ? [key.join(".")] : [],
                ),
            ),
            isNamed: true,
        };
    }

    /**
     * Read a method's input as the calls that write it, each a method and its input.
     *
     * Each text takes a call of its own with a run, after the call that writes the other fields.
     */
    calls(
        method: string,
        input: JsonObject,
        run: () => string,
    ): { readonly method: string; readonly input: JsonObject }[] {
        // give a splice a run for all its replacements
        const { kind } = this.type.method(method);
        if (kind === "splice") {
            return [{ method, input: { ...input, run: run() } }];
        }

        // keep the call of a method that writes no text by itself
        const texts = Object.entries(input).filter(([name]) => this.#isText(name));
        const isWriting = kind === "replace" || kind === "update";
        if (!isWriting || texts.length === 0) {
            return [{ method, input }];
        }

        // write each text by the type's replace
        const rest = Object.fromEntries(
            Object.entries(input).filter(([name]) => !this.#isText(name)),
        );
        const { methods } = this.type;
        const replace = Object.keys(methods).find((name) => methods[name]?.kind === "replace");
        const writer = kind === "update" ? present(replace, "the replace method") : method;
        const shared = kind === "update" ? {} : rest;
        const written = texts.map(([field, text]) => ({
            method: writer,
            input: { ...shared, field, text, run: run() },
        }));

        // write an update's other fields first
        const isUpdating = kind === "update" && Object.keys(rest).length > 0;

        return isUpdating ? [{ method, input: rest }, ...written] : written;
    }

    /** Match a flag's field with any or none of some values, each word read as the flag's text. */
    async #any(
        flag: Flag,
        given: JsonValue,
        context: FlagContext,
        isNot = false,
    ): Promise<JsonCondition> {
        // read each value, a list of objects taking one
        const values: readonly JsonValue[] = [given].flat();
        const read = await Promise.all(
            values.map(async (each) => {
                // match any time of a day
                const value = flag.isNone(each) ? flag.none : each;
                const day = flag.day(value, context);
                if (day !== undefined) {
                    return { gte: day.start, lt: day.end };
                }

                // keep a named value as a variable where conditions are stored
                const name = context.names === "variable" ? flag.named(value) : undefined;
                if (name !== undefined) {
                    return variableFor(flag, name, context);
                }
                const word = value === null ? null : await flag.read(value, context);
                const objects: readonly JsonValue[] = [word].flat();

                return objects[0] ?? null;
            }),
        );

        return this.#match(flag, read, isNot);
    }

    /** Compare a flag's field by an operator, where an object without a value differs from any. */
    async #compare(
        flag: Flag,
        operator: string,
        value: JsonValue,
        context: FlagContext,
    ): Promise<JsonCondition> {
        // match any value, none, or an object with or without one
        if (operator === "eq" || operator === "in") {
            return await this.#any(flag, value, context);
        } else if (operator === "ne" || operator === "notIn") {
            return await this.#any(flag, value, context, true);
        } else if (operator === "isNull" || operator === "isNotNull") {
            return this.#match(flag, [flag.none], operator === "isNotNull");
        }
        // find text a field does not have, a missing one included
        else if (operator === "notIlike" || operator === "notLike") {
            return conditionOf(flag, { OR: [{ [operator]: value }, { isNull: true }] });
        }

        // compare with a day from its start or its end
        const field = flag.path.join(".");
        const isOrdered = ORDERED.has(operator);
        const day = isOrdered ? flag.day(value, context) : undefined;
        if (day !== undefined) {
            const isFromStart = operator === "lt" || operator === "gte";
            const bound = isFromStart ? day.start : day.end;
            const side = operator === "lt" || operator === "lte" ? "lt" : "gte";

            return Condition.json(Condition.schema.parse({ [field]: { [side]: bound } }));
        }

        // compare with another ordered value's word, and keep any other operator as given
        const name = isOrdered && context.names === "variable" ? flag.named(value) : undefined;
        const word = isOrdered ? await flag.read(value, context) : value;
        const operand = name === undefined ? word : variableFor(flag, name, context);

        return Condition.json(Condition.schema.parse({ [field]: { [operator]: operand } }));
    }

    /** Match a flag's field with any or none of some values, an attached object by reference. */
    #match(flag: Flag, values: readonly JsonValue[], isNot = false): JsonCondition {
        // match a field's own value
        const field = flag.path.join(".");
        const attached = this.type.attachedReferences.find(
            ({ attachment }) => attachment.object.plural === field,
        );
        if (attached === undefined) {
            return conditionOf(flag, comparisonOf(flag, values, isNot));
        }

        // match any attached object, or an object without one for null
        const reference = flag.with({ path: [attached.field] });
        const matches = values.map((value) =>
            value === null
                ? { NOT: { [field]: true } }
                : { [field]: conditionOf(reference, comparisonOf(reference, [value], false)) },
        );
        const [only] = matches;
        const matched = matches.length === 1 && only !== undefined ? only : { OR: matches };

        return isNot ? { NOT: matched } : matched;
    }

    /** Report whether an input is one of the type's text fields. */
    #isText(name: string): boolean {
        return this.type.fields[name]?.textSchema !== undefined;
    }

    /** Leave out the flags of some inputs, such as those a command sets. */
    without(names: readonly string[]): FlagSet {
        const left = new Set(names);

        return new FlagSet(
            this.type,
            this.flags.filter(({ path }) => !left.has(nth(path, 0))),
            this.requirement,
        );
    }
}

/** List the fields a filter compares: the columns and the rollups. */
function fieldNames(type: ObjectType): readonly string[] {
    return [...type.table[TABLE].fields, ...Object.keys(type.rollups)];
}

/** Read the filters a combination joins. */
function filtersOf(value: JsonValue): readonly JsonObject[] {
    return [value].flat().map((each: JsonValue) => JsonValue.object(each));
}

/** Join conditions that must all match, one as it is. */
function both(conditions: readonly JsonCondition[]): JsonCondition {
    const [only] = conditions;

    return conditions.length === 1 && only !== undefined ? only : { AND: [...conditions] };
}

/** Read the fields people see: the properties, the presentation's fields and the key. */
function visibleFields(type: ObjectType): ReadonlySet<string> {
    const { keyed } = type;

    return new Set([
        ...type.properties,
        ...Presentation.fields(type.presentation),
        ...(keyed === undefined ? [] : [keyed]),
    ]);
}

/** Report whether a value is an identifier, or a union with one. */
function isIdentified(type: ValueType): boolean {
    return type.kind === "text"
        ? type.form === "identifier"
        : ActionInput.branches(type).some((branch) => isIdentified(branch.type));
}

/** Read the flags of an input's value at a path: a scalar's, or each member's. */
function flagsOf(input: ActionInput, path: readonly string[], isRequired: boolean): Flag[] {
    // take each member of a struct, and a variant's kind beside its kinds' members
    const { type, label, isNullable } = input;
    if (type.kind === "struct") {
        return type.members.flatMap((member) =>
            flagsOf(member, [...path, member.name], isRequired && member.presence === "required"),
        );
    } else if (type.kind === "variant") {
        const tag = [...path, type.tag];
        const kind = new Flag({
            name: flagName(tag),
            path: tag,
            type: { kind: "choice", choices: type.kinds, machine: undefined },
            label: undefined,
            isNullable: false,
            isRequired,
        });
        const members = new Map(
            type.kinds.flatMap(({ members: each }) =>
                each.map((member) => [member.name, member] as const),
            ),
        );

        return [
            kind,
            ...[...members.values()].flatMap((member) =>
                flagsOf(member, [...path, member.name], false),
            ),
        ];
    }

    // read a union with an identifier as that identifier
    if (type.kind === "json" && isIdentified(type)) {
        const text = { kind: "text", form: "plain" } as const;

        return [
            new Flag({ name: flagName(path), path, type: text, label, isNullable, isRequired }),
        ];
    }

    // take the members of a JSON object, such as a cover's file and focus, a file as one flag
    const members = type.kind === "json" ? membersOf(type.schema) : undefined;
    if (members !== undefined && !isFile(type)) {
        return members.flatMap((member) => flagsOf(member, [...path, member.name], false));
    }
    // take a scalar, a person, an object, text and a file, leaving other JSON and messages to --input
    else if (type.kind === "json" && !isFile(type)) {
        return [];
    } else if (type.kind === "message") {
        return [];
    }

    // name a list of objects of one type after the type, such as --tag for a task's taggings
    const types =
        type.kind === "object" && type.isSeveral && type.types !== "any" ? type.types : [];
    const [single, ...others] = types;
    const named = single === undefined || others.length > 0 ? path : [single.type];

    return [new Flag({ name: flagName(named), path, type, label, isNullable, isRequired })];
}

/** Name the flag of an input's path in kebab case, joined by dashes. */
function flagName(path: readonly string[]): string {
    return path.map((segment) => Casing.kebab(segment)).join("-");
}

/** Write each choice as its value, with the title people read where it differs. */
function choiceTitles(choices: readonly FieldChoice[], localization: Localization): string[] {
    return choices.map(({ value, title }) => {
        const read = title === undefined ? undefined : localization.render(title);
        const isSame = read === undefined || read.toLowerCase() === String(value).toLowerCase();

        return isSame ? String(value) : `${String(value)} (${read})`;
    });
}

/** Report whether a value type takes a stored file, by its schema's name. */
function isFile(type: ValueType): boolean {
    return type.kind === "json" && SchemaReference.root(type.schema) === FILE_SCHEMA;
}

/** Read the inputs of a type's text fields, as a replacement writes them. */
function textInputs(type: ObjectType): ActionInput[] {
    return Object.entries(type.fields).flatMap(([name, field]) =>
        field.textSchema === undefined
            ? []
            : [field.actionInput(field.relationAt(name), "optional").as(name)],
    );
}

/** Read the members of a JSON object's schema, absent for other JSON. */
function membersOf(value: JsonObject): ActionInput[] | undefined {
    // describe a named schema, such as a cover, its own members inline and others by name
    const root = SchemaReference.root(value);
    const named = root === null ? undefined : OBJECT_SCHEMAS[root];
    const others = Object.fromEntries(Object.entries(OBJECT_SCHEMAS).filter(([id]) => id !== root));
    const described = named === undefined ? value : JsonValue.object(toJsonSchema(named, others));

    // follow the description into its root's definition
    const definitions = objectOf(described["$defs"]) ?? {};
    const resolved = (root === null ? undefined : objectOf(definitions[root])) ?? described;
    const properties = objectOf(resolved["properties"]);
    if (properties === undefined) {
        return undefined;
    }

    // read each property as an input, its references read through the description
    return Object.entries(properties).map(([name, property]) =>
        ActionInput.ofProperty(name, JsonValue.object(property), described, "optional"),
    );
}

/** Read a JSON value as an object, absent for anything else. */
function objectOf(value: JsonValue | undefined): JsonObject | undefined {
    return value !== undefined && JsonValue.isObject(value) ? value : undefined;
}

/** Read the condition of a flag's comparison, a person's and an object's on its identifier. */
function conditionOf(flag: Flag, comparison: JsonValue): JsonCondition {
    const isReference = flag.type.kind === "person" || flag.type.kind === "object";
    const compared = isReference ? { id: comparison } : comparison;

    return Condition.json(Condition.schema.parse({ [flag.path.join(".")]: compared }));
}

/** Read a value that is a day's range, absent for any other. */
function dayOf(value: JsonValue): { readonly gte: JsonValue; readonly lt: JsonValue } | undefined {
    const { gte, lt } = objectOf(value) ?? {};

    return gte === undefined || lt === undefined ? undefined : { gte, lt };
}

/** Write the comparison with any or none of some values, as the filters people edit write it. */
function comparisonOf(flag: Flag, values: readonly JsonValue[], isNot: boolean): JsonValue {
    // compare a person and an object by its identifier, and a variable or a day as it is
    const isReference = flag.type.kind === "person" || flag.type.kind === "object";
    const given = values
        .filter((value) => value !== null)
        .map((value) =>
            isReference && objectOf(value)?.["placeholder"] === undefined
                ? ObjectReference.parse(value).id
                : value,
        );
    const isMissing = given.length < values.length;
    const [first] = given;
    if (first === undefined) {
        return isNot ? { isNotNull: true } : { isNull: true };
    }

    // compare with one value or a list, each variable and day by itself
    const isList = given.length > 1 && given.every((value) => objectOf(value) === undefined);
    if (isNot) {
        const differing = given.map((value) => {
            const day = dayOf(value);

            return day === undefined ? { ne: value } : { OR: [{ lt: day.gte }, { gte: day.lt }] };
        });
        const [one] = differing;
        const each = differing.length === 1 && one !== undefined ? one : { AND: differing };
        const other = isList ? { notIn: given } : each;

        return isMissing ? other : { OR: [other, { isNull: true }] };
    }
    const matching = [
        ...(isList ? [{ in: given }] : given.map((value) => dayOf(value) ?? { eq: value })),
        ...(isMissing ? [{ isNull: true }] : []),
    ];
    const [only] = matching;

    return matching.length > 1 || only === undefined ? { OR: matching } : isList ? only : first;
}

/** Read the values `@name` stands for: the person, now and nearby days. */
function namedValues(context: FlagContext): Record<string, Comparable> {
    // read today in the person's time zone, each day by its local midnight
    const today = TimeZone.date(context.timeZone, context.now);
    const day = (offset: number) =>
        TimeZone.instant(context.timeZone, PlainDate.add(today, { days: offset }), "00:00");
    const weekday = PlainDate.dayOfWeek(today);

    // name the person, now, the days around today and the coming weekdays
    const values: Record<string, Comparable> = {
        ...(context.me === undefined ? {} : { me: context.me }),
        now: context.now,
    };
    for (const [name, offset] of Object.entries(RELATIVE_DAYS)) {
        values[name] = day(offset);
    }
    for (const [index, name] of WEEKDAYS.entries()) {
        values[name] = day((index + 1 - weekday + WEEK_DAYS) % WEEK_DAYS);
    }

    return values;
}

/** Read the variables `@name` stands for, a weekday as one no condition stores. */
function namedVariables(context: FlagContext): Record<string, Placeholder> {
    return {
        ...(context.me === undefined ? {} : { me: me.id }),
        now: new Now(),
        ...Object.fromEntries(
            Object.entries(RELATIVE_DAYS).map(([name, offset]) => [
                name,
                new Now(offset * DAY_MILLISECONDS, 1, "day"),
            ]),
        ),
        ...Object.fromEntries(WEEKDAYS.map((name) => [name, new Placeholder(name)])),
    };
}

/** Read a variable in a value's units, refusing a weekday, which no variable follows. */
function variableOf(type: ValueType, name: string, variable: Placeholder): Placeholder {
    // refuse a weekday, which would stay this week's
    const written = variable.placeholder;
    if (WEEKDAYS.includes(written)) {
        throw ObjectError.of(
            "FLAG_INVALID",
            `'${name}' value '@${written}' is invalid: save @today, @tomorrow or a date`,
        );
    }

    // count a time in the field's units, or as a date
    if (variable instanceof Now && type.kind === "time") {
        return new Now(variable.offset, TimeUnit.count(1, type.unit), variable.unit);
    } else if (variable instanceof Now && type.kind === "date") {
        return new Now(variable.offset, "date", variable.unit);
    }

    return variable;
}

/** Read the variable a flag's `@name` is, in the flag's units. */
function variableFor(
    flag: Flag,
    name: string,
    context: FlagContext,
): { readonly placeholder: string } {
    // find the variable
    const found = namedVariables(context)[name];
    if (found === undefined) {
        throw ObjectError.of(
            "FLAG_INVALID",
            `option '${context.option(flag)}' value '@${name}' is invalid: unknown`,
        );
    }
    const { placeholder } = variableOf(flag.type, flag.path.join("."), found);

    return { placeholder };
}

/** Convert a literal for a value's type: an instant, a date, a duration, or a person's key. */
function literalOf(
    type: ValueType,
    path: readonly string[],
    literal: Comparable,
    context: FlagContext,
): Comparable {
    const name = path.join(".");

    // read a date as its midnight in the time zone, else an instant, refusing a day the calendar lacks
    if (type.kind === "time" && typeof literal === "string") {
        const date = PlainDate.safeParse(literal);
        const instant = date.success
            ? TimeZone.instant(context.timeZone, date.data, "00:00")
            : DATE_SHAPE.test(literal)
              ? Number.NaN
              : Date.parse(literal);
        if (Number.isNaN(instant)) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `'${name}' is invalid: takes a date, such as 2026-10-09 or @friday`,
            );
        }

        return TimeUnit.count(instant, type.unit);
    }
    // read a day as its date in the time zone, and refuse an invalid date
    else if (type.kind === "date" && typeof literal !== "boolean") {
        const date =
            typeof literal === "number"
                ? TimeZone.date(context.timeZone, literal)
                : PlainDate.safeParse(literal).data;
        if (date === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `'${name}' is invalid: takes a date, such as 2026-10-09 or @friday`,
            );
        }

        return date;
    }
    // read a duration as a count of its unit, refusing other text
    else if (type.kind === "duration" && typeof literal === "string") {
        const duration = Duration.read(literal);
        if (duration === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `'${name}' is invalid: takes a duration, such as 1h 30m or PT1H30M`,
            );
        }

        return TimeUnit.count(Duration.milliseconds(duration), type.unit);
    }
    // key a person in a filter by the user identifier given
    else if (type.kind === "person" && typeof literal === "string" && !literal.startsWith("[")) {
        return Subject.key(principal.user.reference(Scope.universe.id, literal));
    }

    return literal;
}

/** Write milliseconds as a short duration, such as 1h 30m, which `Duration.read` reads back. */
function shortDuration(milliseconds: number): string {
    // take each unit's whole count, largest first
    let left = milliseconds;
    const parts: string[] = [];
    for (const [unit, size] of DURATION_UNITS) {
        const count = Math.floor(left / size);
        if (count > 0) {
            parts.push(`${String(count)}${unit}`);
            left -= count * size;
        }
    }

    return parts.length === 0 ? "0s" : parts.join(" ");
}

/** Read the value at a path of an input, absent where none is given. */
function valueAt(input: JsonObject, path: readonly string[]): JsonValue | undefined {
    let value: JsonValue | undefined = input;
    for (const segment of path) {
        value = objectOf(value)?.[segment];
    }

    return value;
}

/** Leave out the value at a path of an input. */
function omit(input: JsonObject, path: readonly string[]): JsonObject {
    // leave out a top-level field, else one of the object at the head
    const head = nth(path, 0);
    const inner = objectOf(input[head]);
    if (path.length > 1 && inner !== undefined) {
        const left = omit(inner, path.slice(1));

        return Object.keys(left).length === 0 ? omit(input, [head]) : { ...input, [head]: left };
    }

    return Object.fromEntries(Object.entries(input).filter(([name]) => name !== head));
}

/** Set a value at a path of an input, leaving the fields beside it. */
function assign(input: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
    // set a top-level field, else a field of the object at the head
    const head = nth(path, 0);
    const rest = path.slice(1);
    if (rest.length === 0) {
        return { ...input, [head]: value };
    }
    const inner = objectOf(input[head]) ?? {};

    return { ...input, [head]: assign(inner, rest, value) };
}

/** Read a text in lower case without the marks between its words, such as `offtrack`. */
function wordsOf(text: string): string {
    return text.toLowerCase().replaceAll(/[-_\s]+/gu, "");
}
