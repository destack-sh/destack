import { principal } from "@destack/access";
import {
    Comparable,
    Condition,
    type FilterOptions,
    type JsonCondition,
    Now,
    type OpenCondition,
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
import type { FieldChoice } from "../field/choice.ts";
import type { Field } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import { Markdown } from "../markdown/markdown.ts";
import { Casing } from "../object/name.ts";
import { ObjectType } from "../object/object.ts";
import { ValueType } from "../presentation/value.ts";
import type { RelationGraph } from "../query/query.ts";
import { TextSpan } from "../sequence/mark.ts";
import { OBJECT_SCHEMAS, Presentation } from "../trait/presentable.ts";

/** The characters a POSIX shell reads as one word without quotes. */
const PLAIN_WORD = /^[\w@%+=:,./-]+$/u;

/** A typed mention: an at sign and a key, handle or identifier, such as @TASK-1. */
const MENTION_WORD = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;

/** The blocks whose text reads as written, with no mentions in it. */
const LITERAL_BLOCKS: ReadonlySet<string> = new Set(["codeBlock", "mathBlock"]);

/** The shape of a named value, such as `@me` or `@friday`. */
const NAMED_VALUE = /^@[a-z]+$/u;

/** The shape of a calendar date, which a date the calendar lacks also has. */
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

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
    /** The language labels and choice titles render in. */
    readonly localization: Localization;
}

/** The objects or people a word names: an input's type, or anything for a mention. */
export type FlagObjects = Extract<ValueType, { readonly kind: "object" | "person" }> | "mention";

/** What a flag takes: a field's value, or an input's objects, which may be several. */
export type FlagType =
    | Exclude<ValueType, { readonly kind: "object" }>
    | (Extract<ValueType, { readonly kind: "object" }> & { readonly isSeveral?: boolean });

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
        definition: Pick<Flag, "name" | "path" | "type" | "label" | "isNullable" | "isRequired">,
    ) {
        // copy the definition
        this.name = definition.name;
        this.path = definition.path;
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
            type: field.valueType,
            label: field.label,
            isNullable: true,
            isRequired: false,
        });
    }

    /** Read a flag's text as its value. */
    async parse(text: string, context: FlagContext): Promise<JsonValue> {
        const { type } = this;

        // read null, which clears the value
        if (text === "null") {
            return this.#null();
        }
        // read a person, the signed-in one for @me
        else if (type.kind === "person") {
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
    usage(localization: Localization): FlagUsage {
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
            return { description: `${title}, separated by commas`, argument: "title|id,title|id" };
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
    #null(): null {
        if (!this.isNullable) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '--${this.name}' is invalid: takes no null`,
            );
        }

        return null;
    }

    /** Read the signed-in person's identifier, refusing @me without one. */
    #me(context: FlagContext): string {
        if (context.me === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '--${this.name}' is invalid: @me needs a signed-in person`,
            );
        }

        return context.me;
    }

    /** Read a scalar's text: a choice, a number, a yes or no, a day, a duration or text. */
    #scalar(text: string, context: FlagContext): JsonValue {
        // read a choice by its value or its title
        const { type } = this;
        if (type.kind === "choice") {
            const found = type.choices.find(
                ({ value, title }) =>
                    String(value) === text ||
                    (title !== undefined &&
                        wordsOf(context.localization.render(title)) === wordsOf(text)),
            );
            if (found === undefined) {
                const titles = choiceTitles(type.choices, context.localization);
                throw ObjectError.of(
                    "FLAG_INVALID",
                    `option '--${this.name}' is invalid: takes '${titles.join("', '")}'`,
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
                    `option '--${this.name}' is invalid: takes a number`,
                );
            }

            return number;
        } else if (type.kind === "boolean") {
            if (text !== "true" && text !== "false") {
                throw ObjectError.of(
                    "FLAG_INVALID",
                    `option '--${this.name}' is invalid: takes true or false`,
                );
            }

            return text === "true";
        }

        // read a time, a date and a duration, a named day included
        const named = NAMED_VALUE.test(text) ? namedValues(context)[text.slice(1)] : undefined;
        if (NAMED_VALUE.test(text) && named === undefined) {
            throw ObjectError.of(
                "FLAG_INVALID",
                `option '--${this.name}' value '${text}' is invalid: unknown`,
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
        // read the Markdown as the field allows it, and keep it whole without mentions
        const spans = textSchema.flatten(Markdown.parse(text));
        if (!textSchema.nodes.has("mention")) {
            return spans;
        }

        // find each word typed outside code once
        let block = "paragraph";
        const typed = spans.map((span) => {
            // keep a node, and split text at its words unless code or a link
            if ("node" in span) {
                block = textSchema.block(span.node.type) === undefined ? block : span.node.type;

                return { span, parts: undefined };
            }
            const { marks } = span;
            const isLiteral =
                LITERAL_BLOCKS.has(block) ||
                marks?.["code"] !== undefined ||
                marks?.["link"] !== undefined;

            return { span, parts: isLiteral ? undefined : span.text.split(MENTION_WORD) };
        });
        const words = new Set(
            typed.flatMap(({ parts }) => parts?.filter((_, index) => index % 2 === 1) ?? []),
        );
        const found = new Map(
            await Promise.all(
                [...words].map(
                    async (word) => [word, await context.find(word, "mention")] as const,
                ),
            ),
        );

        // split each typed text at its mentions, keeping its marks on the text between
        return typed.flatMap(({ span, parts }) =>
            parts === undefined
                ? [span]
                : parts.flatMap((part, index): TextSpan[] => {
                      // write a word as its mention, and other text with the span's marks
                      const subject = index % 2 === 1 ? present(found.get(part), part) : undefined;
                      if (subject !== undefined) {
                          return [{ node: { type: "mention", value: subject } }];
                      }

                      return part === "" ? [] : [{ ...span, text: part }];
                  }),
        );
    }
}

/** What a call needs of its flags: each required one, or one text flag. */
export type FlagRequirement = "each" | "text";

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
        return new FlagSet(
            type,
            inputs.flatMap((input) => flagsOf(input, [input.name], input.presence === "required")),
            requirement,
        );
    }

    /** Read a method's flags, leaving out its route and the fields people do not set. */
    static method(type: ObjectType, method: string): FlagSet {
        // take a replacement's text fields as one flag of Markdown each
        const declared = type.method(method);
        if (declared.kind === "replace") {
            return FlagSet.of(type, textInputs(type), "text");
        }
        // take a splice's passage and texts
        else if (declared.kind === "splice") {
            const find = ActionInput.of("find", schema.string().min(1).exactOptional());

            return FlagSet.of(type, [find, ...textInputs(type)], "text");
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

    /** Read a list's flags, one per scalar field people see. */
    static filter(type: ObjectType, relations: RelationGraph): FlagSet {
        const shown = visibleFields(type);
        const inputs = Object.entries(type.fields)
            .filter(([name, field]) => shown.has(name) && field.textSchema === undefined)
            .map(([name, field]) =>
                field
                    .actionInput(
                        field.relationAt(name),
                        "optional",
                        relations.valueType(type, name),
                    )
                    .as(name),
            );

        return FlagSet.of(type, inputs, "each");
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
        // require one text flag
        const texts = this.flags.filter(
            ({ type }) => type.kind === "text" && type.form === "spans",
        );
        if (
            this.requirement === "text" &&
            !texts.some(({ path }) => input[nth(path, 0)] !== undefined)
        ) {
            const named = texts.map((flag) => `--${flag.name}`);
            throw ObjectError.of("FLAG_REQUIRED", `one of '${named.join("', '")}' is required`);
        }

        // require each required flag's value
        const missing =
            this.requirement === "text"
                ? []
                : this.flags.filter(
                      (flag) => flag.isRequired && valueAt(input, flag.path) === undefined,
                  );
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
            const read = await Promise.all(
                texts.map(async (text) =>
                    context.names === "variable" && NAMED_VALUE.test(text)
                        ? variableCondition(flag, text.slice(1), context)
                        : conditionOf(flag, await this.#value(flag, text, context)),
                ),
            );
            const [only] = read;
            conditions.push(read.length === 1 && only !== undefined ? only : { OR: read });
        }

        return conditions;
    }

    /**
     * Read how filters read the type's fields, and their values where a context reads them.
     *
     * `@me` is the person, days are their local midnight, and dates apply to time and date fields.
     */
    static options(
        type: ObjectType,
        relations: RelationGraph,
        context?: FlagContext,
    ): FilterOptions {
        // read the fields' kinds, which writing a filter takes alone
        const fields: FilterOptions = {
            fields: new Set([...type.table[TABLE].fields, ...Object.keys(type.rollups)]),
            maps: new Set(
                Object.entries(type.fields).flatMap(([name, field]) =>
                    field.type === "json" ? [name] : [],
                ),
            ),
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
            isSearched: type.definition.searchable !== undefined,
        };

        // read the named values and the literals where the command runs
        return context === undefined
            ? fields
            : {
                  ...fields,
                  values:
                      context.names === "variable" ? namedVariables(context) : namedValues(context),
                  convert: (path, literal) => {
                      // leave the value of a related object's field, a person's key by its identifier
                      const name = nth(path, 0);
                      const field = type.fields[name];
                      if (field === undefined || path.length > 1) {
                          const isKey =
                              field !== undefined &&
                              typeof literal === "string" &&
                              literal.startsWith("[");

                          return isKey && relations.valueType(type, name).kind === "person"
                              ? Subject.read(literal).id
                              : literal;
                      }

                      // read a variable in the field's units, and another value by its type
                      const valueType = relations.valueType(type, name);

                      return literal instanceof Placeholder
                          ? variableOf(valueType, name, literal)
                          : literalOf(valueType, path, literal, context);
                  },
              };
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

    /** Read a flag's text as a filter value, null as none for any flag. */
    async #value(flag: Flag, text: string, context: FlagContext): Promise<JsonValue> {
        return text === "null" ? null : await flag.parse(text, context);
    }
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

/** Read the condition of one flag value: a person's or an object's by its identifier. */
function conditionOf(flag: Flag, value: JsonValue): JsonCondition {
    // compare a person and an object by its identifier, null as none
    const field = flag.path.join(".");
    if (flag.type.kind === "person" || flag.type.kind === "object") {
        return {
            [field]: { id: value === null ? { isNull: true } : ObjectReference.parse(value).id },
        };
    }

    return { [field]: value === null ? { isNull: true } : Comparable.parse(value) };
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

/** Read the condition of a flag given `@name`, as a variable each reader fills. */
function variableCondition(flag: Flag, name: string, context: FlagContext): JsonCondition {
    // find the variable
    const field = flag.path.join(".");
    const found = namedVariables(context)[name];
    if (found === undefined) {
        throw ObjectError.of(
            "FLAG_INVALID",
            `option '--${flag.name}' value '@${name}' is invalid: unknown`,
        );
    }

    // compare a person by its identifier
    const variable = variableOf(flag.type, field, found);
    const condition: OpenCondition = {
        [field]: flag.type.kind === "person" ? { id: variable } : variable,
    };

    return Condition.json(condition);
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

/** Read a text as lowercase words with single spaces between them. */
function wordsOf(text: string): string {
    return text.toLowerCase().replaceAll(/[-_\s]+/gu, " ");
}
