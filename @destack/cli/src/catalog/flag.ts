import {
    type ActionInput,
    type ActionType,
    Casing,
    type Field,
    type ObjectFileLimits,
    isAccepted,
    Method,
    type ObjectType,
    Presentation,
    type TextSchema,
    TimeUnit,
    type TextSpan,
} from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import { principal } from "@destack/access";
import {
    type Comparable,
    Filter,
    type FilterOptions,
    type JsonCondition,
    type OrderBy,
    TABLE,
} from "@destack/db";
import {
    Duration,
    type JsonObject,
    JsonValue,
    nth,
    PlainDate,
    present,
    schema,
    TimeZone,
    toJsonSchema,
    WEEK_DAYS,
} from "@destack/schema";
import { ObjectReference, type ObjectTypeReference, Scope, Subject } from "@destack/sync";
import {
    GLOBAL_OPTIONS,
    CommandOption,
    type CommandCall,
    type CommandOptionValue,
} from "../command/command.ts";

import { TERMINAL_SOURCE } from "../terminal/terminal.ts";
import { CliError } from "../error/index.ts";

/** A typed mention: an at sign and a key, handle or identifier, such as @TASK-1. */
const MENTION_WORD = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;

/** The blocks whose text reads as written, with no mentions in it. */
const LITERAL_BLOCKS: ReadonlySet<string> = new Set(["codeBlock", "mathBlock"]);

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

/** The options every noun's list reads itself, which no field's flag takes. */
const RESERVED: ReadonlySet<string> = new Set([
    ...Object.keys(LIST_OPTIONS),
    ...Object.keys(SEARCH_OPTION),
    ...Object.keys(INPUT_OPTION),
    ...Object.keys(GLOBAL_OPTIONS),
]);

/** The input property of a row's parent. */
const PARENT = "parent";

/** The JSON Schema reference of a stored file, from the `object.file` id of `ObjectFile`. */
const FILE_REFERENCE = "#/$defs/object.file";

/** The JSON Schema reference of a subject, from the `sync.subject` id of `Subject`. */
const SUBJECT_REFERENCE = "#/$defs/sync.subject";

/** The days of `@name`, by their offset from today. */
const RELATIVE_DAYS: Readonly<Record<string, number>> = { yesterday: -1, today: 0, tomorrow: 1 };

/** The weekdays of `@name`, Monday first as ISO 8601 numbers them from 1. */
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** The shape of a named value, such as `@me` or `@friday`. */
const NAMED_VALUE = /^@[a-z]+$/u;

/** The shape of a calendar date, which a date the calendar lacks also has. */
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

/** The pattern of an identifier's JSON Schema, with the identity before its UUID. */
const IDENTIFIER = /^\^([a-z][a-z0-9-]*?)-\[0-9a-f\]\{8\}-/u;

/** The JSON Schema of a value, as far as flags read it. */
const ValueSchema = schema.looseObject({
    type: schema.union([schema.string(), schema.array(schema.string())]).exactOptional(),
    enum: schema.array(schema.json()).exactOptional(),
    const: schema.json().exactOptional(),
    pattern: schema.string().exactOptional(),
    anyOf: schema.array(schema.json()).exactOptional(),
    oneOf: schema.array(schema.json()).exactOptional(),
    properties: schema.jsonObject().exactOptional(),
    items: schema.json().exactOptional(),
});

/** The JSON Schema of a value, as far as flags read it. */
type ValueSchema = schema.Infer<typeof ValueSchema>;

/** The value type a flag reads, from its property's JSON Schema. */
type FlagType = "string" | "integer" | "number" | "boolean";

/** A flag's value type, enumeration and identity, as its property's JSON Schema gives them. */
type FlagShape = Pick<Flag, "type" | "values" | "titles" | "identity" | "isKeyed" | "label"> &
    Partial<Pick<Flag, "isNullable">>;

/** One field a flag refers to. */
export class Flag {
    /** The flag's name in kebab case: its path joined by dashes, a reference's without Id. */
    readonly name: string;
    /** The path of the row or input property, nested for a structured field. */
    readonly path: readonly string[];
    /** The value type the flag reads. */
    readonly type: FlagType;
    /** The values an enumeration allows, absent for any. */
    readonly values?: readonly string[];
    /** The titles people read the values by, by value, absent for values read as stored. */
    readonly titles?: ReadonlyMap<string, string>;
    /** The identity of the objects whose identifiers the flag takes. */
    readonly identity?: string;
    /** Whether the flag also takes the objects' keys. */
    readonly isKeyed: boolean;
    /** Whether the flag takes null, which clears its value. */
    readonly isNullable: boolean;
    /** The field's label, absent for a field without one. */
    readonly label?: string;

    /** Refer to a field by its name and path, with its shape. */
    constructor(name: string, path: readonly string[], shape: FlagShape) {
        // set the name and path, and the shape's enumeration and identity when it has them
        this.name = name;
        this.path = path;
        this.type = shape.type;
        this.isKeyed = shape.isKeyed;
        this.isNullable = shape.isNullable ?? false;
        if (shape.values !== undefined) {
            this.values = shape.values;
        }
        if (shape.titles !== undefined) {
            this.titles = shape.titles;
        }
        if (shape.identity !== undefined) {
            this.identity = shape.identity;
        }
        if (shape.label !== undefined) {
            this.label = shape.label;
        }
    }

    /** Read the path a value sets: a reference's own for null, which clears it. */
    place(value: JsonValue): readonly string[] {
        const isReference = this.identity !== undefined && this.path.at(-1) === "id";

        return value === null && isReference ? this.path.slice(0, -1) : this.path;
    }

    /** Read the flag's title: its field's label, else its name. */
    title(): string {
        return this.label ?? `The ${this.name.replaceAll("-", " ")}`;
    }

    /** Read a field's label in the source language, absent for a field without one. */
    static labelOf(field: Field | undefined): string | undefined {
        const label = field?.label;

        return label === undefined
            ? label
            : TERMINAL_SOURCE.capitalize(TERMINAL_SOURCE.render(label));
    }

    /** Read the titles of a field's choices that differ from their values, absent without any. */
    static titlesOf(field: Field | undefined): ReadonlyMap<string, string> | undefined {
        // render each titled choice, leaving out a title that reads as its value
        const titles = new Map(
            (field?.choices ?? []).flatMap(({ value, title }) => {
                const read =
                    title === undefined || typeof title === "string"
                        ? title
                        : TERMINAL_SOURCE.render(title);

                return read === undefined || read.toLowerCase() === String(value).toLowerCase()
                    ? []
                    : [[String(value), read] as const];
            }),
        );

        return titles.size === 0 ? undefined : titles;
    }

    /** Describe the flag's command-line option: its words, its choices and the value it takes. */
    option(): CommandOption {
        // describe the flag's words, its choices, and the value it takes
        const words = this.name.replaceAll("-", " ");
        const titled = this.values?.map((value) => {
            const title = this.titles?.get(value);

            return title === undefined ? value : `${value} (${title})`;
        });
        const choices = titled === undefined ? "" : `: ${titled.join(", ")}`;
        const values =
            this.identity === undefined
                ? (this.values?.join("|") ?? this.type)
                : this.isKeyed
                  ? "key|id"
                  : "id";
        const argument = this.isNullable ? `${values}|null` : values;

        return this.type === "boolean"
            ? { type: "boolean", description: `Set ${words}` }
            : { type: "string", description: `${this.title()}${choices}`, argument };
    }

    /** Read the flag's text as its property's value. */
    value(text: string, filter: FilterOptions): JsonValue {
        // read a named value
        let value: Comparable | null;
        const choice = this.#choice(text);
        if (NAMED_VALUE.test(text)) {
            const named = filter.values?.[text.slice(1)];
            if (named === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '--${this.name}' value '${text}' is invalid: unknown`,
                );
            }
            value = named;
        }
        // read null
        else if (text === "null") {
            value = null;
        }
        // read a choice by its title
        else if (choice !== undefined) {
            value = this.type === "integer" || this.type === "number" ? Number(choice) : choice;
        }
        // read a number, leaving other text such as a date or nothing for its field to convert
        else if (this.type === "integer" || this.type === "number") {
            const number = text.trim() === "" ? Number.NaN : Number(text);
            value = Number.isNaN(number) ? text : number;
        }
        // read text, refusing a value outside an enumeration
        else {
            if (this.values !== undefined && !this.values.includes(text)) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `option '--${this.name}' is invalid: takes '${this.values.join("', '")}'`,
                );
            }
            value = text;
        }

        return value === null || filter.convert === undefined
            ? value
            : filter.convert(this.path, value);
    }

    /** Read the value of a choice by its title, absent for a value or an unknown title. */
    #choice(text: string): string | undefined {
        // take a value as itself
        if (this.titles === undefined || this.values?.includes(text) === true) {
            return undefined;
        }

        // match titles, ignoring case and separators
        const found = [...this.titles].find(([, title]) => wordsOf(title) === wordsOf(text));

        return found?.[0];
    }

    /** Write a value of the flag in the filter syntax. */
    quote(value: string): string {
        if (NAMED_VALUE.test(value) || value === "null" || this.type !== "string") {
            return value;
        }

        return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
    }

    /** Report whether a value of the flag is an object's key, not an identifier or an @ value. */
    isKey(value: string): boolean {
        const isIdentifier =
            this.identity !== undefined &&
            schema.identifier(this.identity).safeParse(value).success;

        return !isIdentifier && !NAMED_VALUE.test(value) && value !== "null";
    }
}

/** A flag of a file field, which takes the path of the file to send. */
export class FileFlag extends Flag {
    /** The media types and sizes the field takes. */
    readonly limits: ObjectFileLimits;

    /** Refer to a file field within limits. */
    constructor(
        name: string,
        path: readonly string[],
        limits: ObjectFileLimits,
        label: string | undefined,
    ) {
        super(name, path, {
            type: "string",
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
        this.limits = limits;
    }

    /** Describe the flag's command-line option. */
    override option(): CommandOption {
        return {
            type: "string",
            description: `${this.title()}, from a file, null for none`,
            argument: "path",
        };
    }

    /** Refuse a file outside the field's limits before it is sent. */
    require(path: string, type: string, size: number): void {
        const most = this.limits.size;
        if (!isAccepted(type, this.limits)) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${this.name}' file '${path}' is invalid: wrong file type ${type}`,
            );
        } else if (most !== undefined && size > most) {
            throw CliError.of(
                "USAGE_INVALID",
                `option '--${this.name}' file '${path}' is invalid: takes at most ${most} bytes`,
            );
        }
    }
}

/** A flag of a time or date field, taking a date or a day such as @tomorrow. */
export class DayFlag extends Flag {
    /** Refer to a time or date field by its name and path. */
    constructor(
        name: string,
        path: readonly string[],
        label: string | undefined,
        type: "integer" | "string",
    ) {
        super(name, path, {
            type,
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
    }

    /** Describe the flag's command-line option: the dates and days it takes. */
    override option(): CommandOption {
        return {
            type: "string",
            description: `${this.title()}: a date such as 2026-10-09, or a day such as @tomorrow`,
            argument: "date|@day",
        };
    }
}

/** A flag of a duration field, taking a duration such as 1h 30m or PT1H30M. */
export class DurationFlag extends Flag {
    /** Refer to a duration field by its name and path. */
    constructor(name: string, path: readonly string[], label: string | undefined) {
        super(name, path, {
            type: "integer",
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
    }

    /** Describe the flag's command-line option: the durations it takes. */
    override option(): CommandOption {
        return {
            type: "string",
            description: `${this.title()}: a duration such as 1h 30m, 2d or PT1H30M`,
            argument: "duration",
        };
    }
}

/** A flag of a subject field, taking a person by handle, email or identifier. */
export class SubjectFlag extends Flag {
    /** The subject field the flag writes. */
    readonly property: string;

    /** Refer to a subject field by its flag's name and its property. */
    constructor(name: string, property: string, label: string | undefined) {
        super(name, [property], {
            type: "string",
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
        this.property = property;
    }

    /** Write a subject's reference, or null, as the field's one value. */
    write(reference: ObjectReference | null): JsonObject {
        return { [this.property]: reference };
    }

    /** Describe the flag's command-line option: the person or agent it takes. */
    override option(): CommandOption {
        return {
            type: "string",
            description: `${this.title()}: a person's @handle or email, or a user or agent identifier`,
            argument: "@handle|email|id",
        };
    }
}

/** A flag of an input of one type's objects, such as a template, taking an object's identifier. */
export class ReferenceFlag extends Flag {
    /** The input the flag writes. */
    readonly property: string;
    /** The type of the objects it takes, any for an attachment's parent. */
    readonly object: ObjectTypeReference | "any";

    /** Refer to an input of objects by its flag's name, its property and its objects' type. */
    constructor(
        name: string,
        property: string,
        label: string | undefined,
        object: ObjectTypeReference | "any",
    ) {
        super(name, [property], {
            type: "string",
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
        this.property = property;
        this.object = object;
    }

    /** Write an object's reference in a scope as the input's value, typed by its identifier. */
    write(id: string, scope: string, typeOf: (id: string) => ObjectTypeReference): JsonObject {
        const object = this.object === "any" ? typeOf(id) : this.object;

        return { [this.property]: { ...object, scope, id } };
    }

    /** Describe the flag's command-line option: the identifier it takes. */
    override option(): CommandOption {
        return { type: "string", description: this.title(), argument: "id" };
    }
}

/** A flag of a text field, taking Markdown with mentions such as `@TASK-1`. */
export class TextFlag extends Flag {
    /** The marks and nodes the field allows, which the Markdown's text keeps. */
    readonly schema: TextSchema;

    /** Refer to a text field by its flag's name, its property and its schema. */
    constructor(name: string, property: string, label: string | undefined, textSchema: TextSchema) {
        super(name, [property], {
            type: "string",
            isKeyed: false,
            ...(label === undefined ? {} : { label }),
        });
        this.schema = textSchema;
    }

    /** Read Markdown as the field's spans, each typed mention as the subject found for its word. */
    async read(text: string, find: (word: string) => Promise<Subject>): Promise<TextSpan[]> {
        // read the Markdown as the field allows it, and keep it whole without mentions
        const spans = this.schema.flatten(Markdown.parse(text));
        if (!this.schema.nodes.has("mention")) {
            return spans;
        }

        // find each word typed outside code once
        let block = "paragraph";
        const typed = spans.map((span) => {
            // keep a node, and split text at its words unless code or a link
            if ("node" in span) {
                block = this.schema.block(span.node.type) === undefined ? block : span.node.type;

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
            await Promise.all([...words].map(async (word) => [word, await find(word)] as const)),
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

    /** Describe the flag's command-line option: the Markdown it takes. */
    override option(): CommandOption {
        return {
            type: "string",
            description: `${this.title()}: Markdown, mentions as @TASK-1, @handle or an identifier`,
            argument: "markdown",
        };
    }
}

/** The flags of a type's fields: a list's restrictions or a method's input. */
export class FlagSet {
    /** The object type whose fields the flags refer to. */
    readonly type: ObjectType;
    /** The flags. */
    readonly flags: readonly Flag[];

    /** Keep a type's flags. */
    constructor(type: ObjectType, flags: readonly Flag[]) {
        this.type = type;
        this.flags = flags;
    }

    /** Read a method's flags, one per scalar input path, leaving out the fields the call routes. */
    static input(type: ObjectType, method: string): FlagSet {
        // require the method and an object input
        const declared = type.methods[method];
        if (declared === undefined || !Method.isRouted(declared)) {
            throw CliError.of(
                "USAGE_INVALID",
                `method '${method}' is invalid: unknown to '${Casing.kebab(type.plural)}'`,
            );
        }
        // take a replacement's text fields as one flag of Markdown each
        if (declared.kind === "replace") {
            return new FlagSet(type, FlagSet.#texts(type));
        }

        // read the input's properties, refusing a method without an object input
        const input = JsonValue.object(toJsonSchema(type.input(method)));
        const properties = FlagSet.#properties([input]);
        if (properties === undefined) {
            throw CliError.of(
                "METHOD_NOT_FOUND",
                `object input of '${Casing.kebab(type.plural)}.${method}' not found`,
            );
        }

        // take each subject field the input has as one flag of a person
        const subjects = Object.entries(type.fields)
            .filter(([property, field]) => field.type === "subject" && property in properties)
            .map(
                ([property, field]) =>
                    new SubjectFlag(Casing.kebab(property), property, Flag.labelOf(field)),
            );
        const subjectFields = new Set(subjects.map((flag) => flag.property));

        // take text fields as Markdown flags, all of them for an update with a replace
        const isReplaceable =
            declared.kind === "update" &&
            Object.values(type.methods).some((each) => each.kind === "replace");
        const texts = FlagSet.#texts(type).filter(
            (flag) => isReplaceable || nth(flag.path, 0) in properties,
        );
        const textFields = new Set(texts.map((flag) => nth(flag.path, 0)));

        // label each input as its action does, and take an input of one type's objects by identifier
        const inputs = type.inputs(method);
        const labels = FlagSet.#labels(inputs);
        const references: ReferenceFlag[] = inputs.flatMap((each) => {
            const types = each.type.kind === "object" ? each.type.types : undefined;
            const object = types === "any" ? undefined : types;

            return object?.length === 1 && each.name !== PARENT && !(each.name in type.fields)
                ? [
                      new ReferenceFlag(
                          Casing.kebab(each.name),
                          each.name,
                          labels[each.name],
                          nth(object, 0),
                      ),
                  ]
                : [];
        });

        // take an attachment's parent of any type by its identifier
        if (type.parent?.object === "any") {
            references.push(new ReferenceFlag(PARENT, PARENT, labels[PARENT], "any"));
        }
        const referenced = new Set(references.map((flag) => flag.property));

        // leave hidden optional fields to --input
        const fields = FlagSet.#fields(type);
        const shape = schema
            .looseObject({ required: schema.array(schema.string()).exactOptional() })
            .parse(input);
        const required = new Set(shape.required ?? []);
        const rest = Object.fromEntries(
            Object.entries(properties).filter(
                ([property]) =>
                    !subjectFields.has(property) &&
                    !textFields.has(property) &&
                    !referenced.has(property) &&
                    (type.fields[property] === undefined ||
                        fields.has(property) ||
                        required.has(property)),
            ),
        );

        // collect a flag per other path, structured fields included
        const routed = [type.route.field, "id"].filter((field) => field !== undefined);

        return new FlagSet(type, [
            ...FlagSet.#collect(type, rest, routed, [], true, labels),
            ...references,
            ...subjects,
            ...texts,
        ]);
    }

    /** Read the fields flags set: the properties, and those the presentation draws. */
    static #fields(type: ObjectType): ReadonlySet<string> {
        return new Set([...type.properties, ...Presentation.fields(type.presentation)]);
    }

    /** Read an action's flags, one per input given beside its object, and the object's revision. */
    static action(
        type: ObjectType,
        inputs: readonly ActionInput[],
        target: string | undefined,
    ): FlagSet {
        const given = inputs.filter(({ name }) => name !== target);
        const properties = {
            ...Object.fromEntries(given.map((input) => [input.name, [jsonOf(input.type)]])),
            ...(target === undefined ? {} : { revision: [{ type: "number" }] }),
        };

        return new FlagSet(
            type,
            FlagSet.#collect(type, properties, [], [], true, FlagSet.#labels(given)),
        );
    }

    /** Read the labels of inputs in the source language, by name. */
    static #labels(inputs: readonly ActionInput[]): Readonly<Record<string, string>> {
        return Object.fromEntries(
            inputs.flatMap(({ name, label }) =>
                label === undefined
                    ? []
                    : [
                          [
                              name,
                              TERMINAL_SOURCE.capitalize(
                                  typeof label === "string" ? label : TERMINAL_SOURCE.render(label),
                              ),
                          ],
                      ],
            ),
        );
    }

    /** Read a list's flags, one per scalar field of the rows its list method answers. */
    static rows(type: ObjectType): FlagSet {
        // require a list method answering a page of object rows
        const plural = Casing.kebab(type.plural);
        const [list] =
            Object.entries(type.methods).find(
                ([, each]) => Method.isRouted(each) && each.kind === "list",
            ) ?? [];
        const output =
            list === undefined ? undefined : JsonValue.object(toJsonSchema(type.output(list)));
        const items = output === undefined ? undefined : FlagSet.#properties([output])?.["items"];
        const rows = items?.map((each) => ValueSchema.parse(each).items);
        const properties =
            rows === undefined || rows.includes(undefined)
                ? undefined
                : FlagSet.#properties(rows.filter((row) => row !== undefined));
        if (properties === undefined) {
            throw CliError.of(
                "METHOD_NOT_FOUND",
                `list of '${plural}' answering object rows not found`,
            );
        }

        // offer flags of the fields a person sees, leaving the others to --where
        const fields = FlagSet.#fields(type);
        const offered = Object.fromEntries(
            Object.entries(properties).filter(([property]) => fields.has(property)),
        );

        return new FlagSet(type, FlagSet.#collect(type, offered, [], [], false));
    }

    /** Leave out the flags of some input fields, such as those a command sets. */
    without(fields: readonly string[]): FlagSet {
        const set = new Set(fields);

        return new FlagSet(
            this.type,
            this.flags.filter((flag) => !set.has(nth(flag.path, 0))),
        );
    }

    /** Refuse a method's input that lacks a required one, naming the flag that gives it. */
    require(method: string, input: JsonObject): void {
        // require one flag for a replacement
        if (this.type.method(method).kind === "replace") {
            if (this.flags.some(({ path }) => input[nth(path, 0)] !== undefined)) {
                return;
            }
            const named = this.flags.map((flag) => `--${flag.name}`);
            throw CliError.of(
                "USAGE_INVALID",
                `usage is invalid: missing one of '${named.join("', '")}'`,
            );
        }

        // find the missing required inputs, except the route field
        const routeField = this.type.route.field;
        const missing = this.type
            .inputs(method)
            .filter(
                ({ name, presence }) =>
                    presence === "required" && name !== routeField && input[name] === undefined,
            );
        if (missing.length === 0) {
            return;
        }

        // write each as its flag, else as its --input path
        const named = missing.map(({ name }) => {
            const flag = this.flags.find(({ path }) => nth(path, 0) === name);

            return flag === undefined ? `--input ${name}` : `--${flag.name}`;
        });
        throw CliError.of("USAGE_INVALID", `usage is invalid: missing '${named.join("', '")}'`);
    }

    /** Describe the flags' command-line options, by flag name. */
    options(): Record<string, CommandOption> {
        return Object.fromEntries(this.flags.map((flag) => [flag.name, flag.option()]));
    }

    /**
     * Read how filters and flags read the type's fields.
     *
     * `@me` is the person, days are their local midnight, and dates apply to time and date fields.
     */
    filter(userId: string | undefined, now: number, timeZone: string): FilterOptions {
        // read now and today in the person's time zone
        const today = TimeZone.date(timeZone, now);
        const day = (offset: number) =>
            TimeZone.instant(timeZone, PlainDate.add(today, { days: offset }), "00:00");
        const weekday = PlainDate.dayOfWeek(today);

        // name the days around today and the coming weekdays
        const values: Record<string, Comparable> = {
            ...(userId === undefined ? {} : { me: userId }),
            now,
        };
        for (const [name, offset] of Object.entries(RELATIVE_DAYS)) {
            values[name] = day(offset);
        }
        for (const [index, name] of WEEKDAYS.entries()) {
            values[name] = day((index + 1 - weekday + WEEK_DAYS) % WEEK_DAYS);
        }

        return {
            fields: new Set(this.type.table[TABLE].fields),
            maps: new Set(
                Object.entries(this.type.fields).flatMap(([name, field]) =>
                    field.type === "json" ? [name] : [],
                ),
            ),
            references: new Set(
                Object.entries(this.type.fields).flatMap(([name, field]) =>
                    field.reference === "object" ? [name] : [],
                ),
            ),
            values,
            convert: (path, literal) => this.#convert(path, literal, timeZone),
        };
    }

    /** Read the keys given to flags of identifiers as the identifiers of their objects. */
    async identify(
        options: CommandCall["options"],
        find: (identity: string, name: string) => Promise<string>,
    ): Promise<CommandCall["options"]> {
        const identified: Record<string, CommandOptionValue> = { ...options };
        for (const flag of this.flags) {
            // find each key of a given flag of identifiers, passing identifiers and @ values through
            const { identity } = flag;
            const given = options[flag.name];
            if (identity !== undefined && typeof given === "string") {
                const values = given
                    .split(",")
                    .map(async (value) => (flag.isKey(value) ? find(identity, value) : value));
                identified[flag.name] = (await Promise.all(values)).join(",");
            }
        }

        return identified;
    }

    /** Read the objects the reference flags give, each in a scope, as their inputs' values. */
    refer(
        options: CommandCall["options"],
        scope: string,
        typeOf: (id: string) => ObjectTypeReference,
    ): JsonObject {
        return Object.fromEntries(
            this.flags.flatMap((flag) => {
                const given = options[flag.name];

                return flag instanceof ReferenceFlag && typeof given === "string"
                    ? Object.entries(flag.write(given, scope, typeOf))
                    : [];
            }),
        );
    }

    /** Read the people the subject flags give, each as one value, cleared by null. */
    async address(
        options: CommandCall["options"],
        subject: (named: string) => Promise<ObjectReference>,
    ): Promise<JsonObject> {
        // address each given subject flag's person, else clear it
        const written = await Promise.all(
            this.flags.map(async (flag) => {
                const given = options[flag.name];
                if (!(flag instanceof SubjectFlag) || typeof given !== "string") {
                    return {};
                }

                return flag.write(given === "null" ? null : await subject(given));
            }),
        );

        return Object.fromEntries(written.flatMap((values) => Object.entries(values)));
    }

    /** Read the people the subject flags give in a filter, each as an identifier. */
    async addressFilter(
        options: CommandCall["options"],
        filter: FilterOptions,
        subject: (named: string) => Promise<ObjectReference>,
    ): Promise<CommandCall["options"]> {
        const output: Record<string, CommandOptionValue> = { ...options };
        for (const flag of this.flags) {
            // find the person of each handle or email
            const given = options[flag.name];
            const isPerson = this.type.fields[nth(flag.path, 0)]?.type === "subject";
            if (isPerson && typeof given === "string") {
                const values = given.split(",").map(async (value) => {
                    // pass a filter value such as @me through
                    const isFilterValue = Object.hasOwn(filter.values ?? {}, value.slice(1));

                    return value.includes("@") && !isFilterValue
                        ? (await subject(value)).id
                        : value;
                });
                output[flag.name] = (await Promise.all(values)).join(",");
            }
        }

        return output;
    }

    /** Read the texts the text flags give, each typed mention as the subject found for its word. */
    async mention(
        options: CommandCall["options"],
        find: (word: string) => Promise<Subject>,
    ): Promise<JsonObject> {
        // read each given text flag's Markdown
        const written = await Promise.all(
            this.flags.map(async (flag) => {
                const given = options[flag.name];
                if (!(flag instanceof TextFlag) || typeof given !== "string") {
                    return {};
                }

                return { [nth(flag.path, 0)]: JsonValue.of(await flag.read(given, find)) };
            }),
        );

        return Object.fromEntries(written.flatMap((values) => Object.entries(values)));
    }

    /** Read the columns --fields names, refusing a field the rows lack, absent without it. */
    columns(options: CommandCall["options"]): string[] | undefined {
        // take the named columns, refusing a property the rows lack
        const fields = CommandOption.string(options["fields"], "fields");
        if (fields === undefined) {
            return undefined;
        }
        const named = fields.split(",").filter((field) => field !== "");
        const unknown = named.find((field) => !this.type.table[TABLE].fields.includes(field));
        if (unknown !== undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `field '${unknown}' is invalid: unknown to '${this.type.plural}'`,
            );
        }

        return named;
    }

    /** Read the order --sort gives, fields separated by commas, a minus first for descending. */
    order(options: CommandCall["options"]): OrderBy | undefined {
        const sort = CommandOption.string(options["sort"], "sort");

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

    /** Build the condition the flags, --where and --search give, absent for none. */
    condition(options: CommandCall["options"], filter: FilterOptions): JsonCondition | undefined {
        // read --where through the filter syntax, and --search as a search
        const written = CommandOption.string(options["where"], "where");
        const searched = CommandOption.string(options["search"], "search");
        const conditions: JsonCondition[] = [
            ...(written === undefined ? [] : [Filter.parse(written, filter)]),
            ...(searched === undefined ? [] : [{ SEARCH: searched }]),
        ];

        // read each given flag's values as any of them, through the filter syntax
        for (const flag of this.flags) {
            const given = options[flag.name];
            if (given !== undefined) {
                const field = flag.path.join(".");
                const restrictions = String(given)
                    .split(",")
                    .map((value) => `${field} = ${flag.quote(value)}`);
                conditions.push(Filter.parse(restrictions.join(" OR "), filter));
            }
        }

        // join the restrictions
        const [only] = conditions;

        return conditions.length <= 1 ? only : { AND: conditions };
    }

    /** Build the input the given flags set, over a JSON input. */
    input(options: CommandCall["options"], base: JsonObject, filter: FilterOptions): JsonObject {
        let input: JsonObject = base;
        for (const flag of this.flags) {
            // read each given flag as its path's value, files and people read apart
            const given = options[flag.name];
            const isApart =
                flag instanceof FileFlag ||
                flag instanceof SubjectFlag ||
                flag instanceof TextFlag ||
                flag instanceof ReferenceFlag;
            if (given !== undefined && !isApart) {
                const value =
                    typeof given === "boolean"
                        ? given
                        : flag.value(
                              present(CommandOption.string(given, flag.name), flag.name),
                              filter,
                          );
                input = FlagSet.#assign(input, flag.place(value), value);
            }
        }

        return input;
    }

    /** Write sent files into an input, each at its flag's path. */
    write(input: JsonObject, files: ReadonlyMap<FileFlag, JsonValue>): JsonObject {
        return [...files].reduce(
            (written, [flag, file]) => FlagSet.#assign(written, flag.path, file),
            input,
        );
    }

    /** List the file flags given, each with the path of the file to send, absent for null. */
    files(
        options: CommandCall["options"],
    ): { readonly flag: FileFlag; readonly path: string | undefined }[] {
        return this.flags.flatMap((flag) => {
            const path = options[flag.name];

            return flag instanceof FileFlag && typeof path === "string"
                ? [{ flag, path: path === "null" ? undefined : path }]
                : [];
        });
    }

    /** Convert a literal for its field: an instant, a date, or a person's key. */
    #convert(path: readonly string[], literal: Comparable, timeZone: string): Comparable {
        const field = path.length === 1 ? this.type.fields[nth(path, 0)] : undefined;

        // read a date as its midnight in the time zone, else an instant, refusing a day the calendar lacks
        if (field?.type === "time" && typeof literal === "string") {
            const date = PlainDate.safeParse(literal);
            const instant = date.success
                ? TimeZone.instant(timeZone, date.data, "00:00")
                : DATE_SHAPE.test(literal)
                  ? Number.NaN
                  : Date.parse(literal);
            if (Number.isNaN(instant)) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `'${path.join(".")}' is invalid: takes a date, such as 2026-10-09 or @friday`,
                );
            }

            return instant;
        }
        // read a day as its date in the time zone, and refuse an invalid date
        else if (field?.type === "date" && typeof literal !== "boolean") {
            const date =
                typeof literal === "number"
                    ? TimeZone.date(timeZone, literal)
                    : PlainDate.safeParse(literal).data;
            if (date === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `'${path.join(".")}' is invalid: takes a date, such as 2026-10-09 or @friday`,
                );
            }

            return date;
        }
        // read a duration as a count of its field's unit, refusing other text
        else if (field?.type === "duration" && typeof literal === "string") {
            const duration = Duration.read(literal);
            const type = this.type.valueType(nth(path, 0));
            if (type.kind !== "duration") {
                throw new TypeError(`field '${path.join(".")}' is invalid: not a duration`);
            } else if (duration === undefined) {
                throw CliError.of(
                    "USAGE_INVALID",
                    `'${path.join(".")}' is invalid: takes a duration, such as 1h 30m or PT1H30M`,
                );
            }

            return TimeUnit.count(Duration.milliseconds(duration), type.unit);
        }
        // key a person for a subject field of people
        else if (
            field?.type === "subject" &&
            field.principals?.some((kind) => kind === principal.user) === true &&
            typeof literal === "string" &&
            !literal.startsWith("[")
        ) {
            return Subject.key(principal.user.reference(Scope.universe.id, literal));
        }
        // pass any other literal through
        else {
            return literal;
        }
    }

    /** Build the flags of some properties' scalar paths, leaving out routed and reserved ones. */
    static #collect(
        type: ObjectType,
        properties: Readonly<Record<string, readonly JsonValue[]>>,
        routed: readonly string[],
        prefix: readonly string[],
        isNested: boolean,
        labels: Readonly<Record<string, string>> = {},
    ): Flag[] {
        return Object.entries(properties).flatMap(([property, alternatives]): Flag[] => {
            // leave out a routed or reserved property
            const path = [...prefix, property];
            const name = [
                Casing.kebab(nth(path, 0)),
                ...path.slice(1).map((segment) => Casing.kebab(segment)),
            ].join("-");
            if (routed.includes(property) || RESERVED.has(name)) {
                return [];
            }

            // read the label of a top field, else of its input
            const label =
                prefix.length === 0
                    ? (Flag.labelOf(type.fields[property]) ?? labels[property])
                    : undefined;
            const labeled = label === undefined ? {} : { label };

            // take a file at any depth, and a time or date as a day
            const limits = isNested ? type.fields[nth(path, 0)]?.limits : undefined;
            if (limits !== undefined && FlagSet.#isFile(alternatives)) {
                return [new FileFlag(name, path, limits, label)];
            } else if (prefix.length === 0 && FlagSet.#isSubject(alternatives)) {
                return [new SubjectFlag(name, property, label)];
            } else if (prefix.length === 0 && type.fields[property]?.type === "time") {
                return [new DayFlag(name, path, label, "integer")];
            } else if (prefix.length === 0 && type.fields[property]?.type === "date") {
                return [new DayFlag(name, path, label, "string")];
            } else if (prefix.length === 0 && type.fields[property]?.type === "duration") {
                return [new DurationFlag(name, path, label)];
            }

            // take a scalar, a reference by its identifier, and the scalars of a structured value where nested
            const scalar = FlagSet.#scalar(alternatives);
            const isReference =
                prefix.length === 0 &&
                (property === PARENT || (type.fields[property]?.reference ?? "none") !== "none");
            const parts = isReference ? FlagSet.#properties(alternatives) : undefined;
            const identifier =
                parts?.["id"] === undefined ? undefined : FlagSet.#scalar(parts["id"]);
            const nested = isNested ? FlagSet.#properties(alternatives) : undefined;
            // take a scalar, with the titles of its field's choices
            if (scalar !== undefined) {
                const titles =
                    prefix.length === 0 ? Flag.titlesOf(type.fields[property]) : undefined;
                const titled = titles === undefined ? {} : { titles };

                return [new Flag(name, path, { ...scalar, ...labeled, ...titled })];
            }
            // take a reference as one flag of its identifier
            else if (identifier !== undefined) {
                const isNullable = FlagSet.#isNullable(alternatives);

                return [new Flag(name, [...path, "id"], { ...identifier, ...labeled, isNullable })];
            }
            // take the scalars of a nested structured value
            else if (nested !== undefined) {
                return FlagSet.#collect(type, nested, [], path, true);
            }
            // take nothing of another value
            else {
                return [];
            }
        });
    }

    /** List a value's alternatives: its schema, or each of a union's, without null. */
    static #alternatives(values: readonly JsonValue[]): ValueSchema[] {
        return values.flatMap((value): ValueSchema[] => {
            // read each alternative of a union
            const parsed = ValueSchema.safeParse(value);
            if (!parsed.success) {
                return [];
            }
            const union = parsed.data.anyOf ?? parsed.data.oneOf;
            if (union !== undefined) {
                return FlagSet.#alternatives(union);
            }

            return parsed.data.type === "null" ? [] : [parsed.data];
        });
    }

    /** Report whether a value takes null, as one of its alternatives. */
    static #isNullable(values: readonly JsonValue[]): boolean {
        return values.some((value) => {
            // match null, or a union with null
            const parsed = ValueSchema.safeParse(value);
            const union = parsed.success ? (parsed.data.anyOf ?? parsed.data.oneOf) : undefined;

            return (
                parsed.success &&
                (parsed.data.type === "null" || (union !== undefined && FlagSet.#isNullable(union)))
            );
        });
    }

    /** Report whether a value is a stored file, by its schema's reference. */
    static #isFile(values: readonly JsonValue[]): boolean {
        return FlagSet.#alternatives(values).some((value) => value["$ref"] === FILE_REFERENCE);
    }

    /** Report whether a value is a subject, by its schema's reference. */
    static #isSubject(values: readonly JsonValue[]): boolean {
        return FlagSet.#alternatives(values).some((value) => value["$ref"] === SUBJECT_REFERENCE);
    }

    /** Read a type's text fields as one flag of Markdown each. */
    static #texts(type: ObjectType): TextFlag[] {
        return Object.entries(type.fields).flatMap(([property, field]) => {
            const textSchema = field.textSchema;

            return textSchema === undefined
                ? []
                : [new TextFlag(Casing.kebab(property), property, Flag.labelOf(field), textSchema)];
        });
    }

    /** Read a scalar value's type, enumeration and identity, absent for structured values. */
    static #scalar(values: readonly JsonValue[]): FlagShape | undefined {
        // take one scalar type
        const alternatives = FlagSet.#alternatives(values);
        const types = alternatives.flatMap((entry) =>
            Array.isArray(entry.type) ? entry.type : [entry.type],
        );
        const [type, ...others] = new Set(types.filter((entry) => entry !== "null"));
        if (others.length > 0 || !FlagSet.#isType(type)) {
            return undefined;
        }

        // take an enumeration every alternative makes, and the identity of identifiers
        const isEnumerated = alternatives.every(
            (entry) => entry.enum !== undefined || "const" in entry,
        );
        const enumerated = alternatives.flatMap(
            (entry) => entry.enum ?? ("const" in entry ? [entry.const] : []),
        );
        const read = alternatives.map((entry) => IDENTIFIER.exec(entry.pattern ?? "")?.[1]);
        const [identity, ...otherIdentities] = new Set(read.filter((each) => each !== undefined));
        const isIdentified = identity !== undefined && otherIdentities.length === 0;

        return {
            type,
            ...(isEnumerated && enumerated.length > 0
                ? { values: [...new Set(enumerated.map(String))] }
                : {}),
            ...(isIdentified ? { identity } : {}),
            isKeyed: isIdentified && read.includes(undefined),
        };
    }

    /** Merge the properties of a value's object alternatives, absent unless each is an object. */
    static #properties(values: readonly JsonValue[]): Record<string, JsonValue[]> | undefined {
        // require objects
        const alternatives = FlagSet.#alternatives(values);
        if (
            alternatives.length === 0 ||
            alternatives.some((entry) => entry.properties === undefined)
        ) {
            return undefined;
        }

        // collect each property's schemas across the alternatives
        const merged: Record<string, JsonValue[]> = {};
        for (const entry of alternatives) {
            for (const [property, value] of Object.entries(entry.properties ?? {})) {
                merged[property] = [...(merged[property] ?? []), present(value, property)];
            }
        }

        return merged;
    }

    /** Report whether a JSON Schema type is a flag's. */
    static #isType(type: string | undefined): type is FlagType {
        return type === "string" || type === "integer" || type === "number" || type === "boolean";
    }

    /** Set a value at a path of an input, leaving the fields beside it. */
    static #assign(input: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
        // set a top-level field
        const head = nth(path, 0);
        const rest = path.slice(1);
        const given = input[head];
        if (rest.length === 0) {
            return { ...input, [head]: value };
        }
        // refuse a field --input gives as anything but the object the flag sets a field of
        else if (given !== undefined && !schema.jsonObject().safeParse(given).success) {
            throw CliError.of("USAGE_INVALID", `--input field '${head}' is invalid: not an object`);
        }
        // set a field of the object at the head, starting one where none is given
        else {
            const inner = given === undefined ? {} : schema.jsonObject().parse(given);

            return { ...input, [head]: FlagSet.#assign(inner, rest, value) };
        }
    }
}

/** Write the JSON Schema a flag reads an action's input by, an object's its identifier's. */
function jsonOf(type: ActionType): JsonObject {
    // read a number within its limits, a yes or no, a choice, or text
    if (type.kind === "number") {
        const { minimum, maximum } = type;

        return {
            type: "number",
            ...(minimum === undefined ? {} : { minimum }),
            ...(maximum === undefined ? {} : { maximum }),
        };
    } else if (type.kind === "time" || type.kind === "duration") {
        return { type: "number" };
    } else if (type.kind === "date") {
        return { type: "string", format: "date" };
    } else if (type.kind === "boolean") {
        return { type: "boolean" };
    } else if (type.kind === "choice") {
        return { type: "string", enum: type.choices.map((each) => each.value) };
    }

    // read a struct's members, and each kind of a variant as an object of its tag and members
    else if (type.kind === "struct") {
        return { type: "object", properties: membersOf(type.members) };
    } else if (type.kind === "variant") {
        const kinds = type.kinds.map(({ value, members }) => ({
            type: "object",
            properties: { [type.tag]: { type: "string", const: value }, ...membersOf(members) },
        }));

        return { oneOf: kinds };
    }

    // read JSON and a message as an object, else text
    const isObject = type.kind === "json" || type.kind === "message";

    return { type: isObject ? "object" : "string" };
}

/** Write the JSON Schema of each member of a struct or a kind, by its name. */
function membersOf(members: readonly ActionInput[]): JsonObject {
    return Object.fromEntries(members.map((member) => [member.name, jsonOf(member.type)]));
}

/** Read a text as lowercase words with single spaces between them. */
function wordsOf(text: string): string {
    return text.toLowerCase().replaceAll(/[-_\s]+/gu, " ");
}
