import { IconName } from "@destack/icon";
import { NumberInput } from "./number.ts";
import { Condition, type JsonCondition } from "@destack/db";
import { LocaleTag, type Localization, Message, t } from "@destack/locale";
import {
    Email,
    fromJsonSchema,
    Identifier,
    type JsonObject,
    JsonSchema,
    JsonValue,
    Phone,
    PlainDate,
    present,
    schema,
    SchemaReference,
    TimeZone,
    toJsonSchema,
    Url,
} from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { ChoiceValue, FieldChoice } from "../field/choice.ts";
import { TimeUnit } from "../field/unit.ts";
import { TextSpan } from "../sequence/mark.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { TextSchema } from "../sequence/schema.ts";
import { ValueType } from "../presentation/value.ts";
import { Choice } from "../presentation/choice.ts";
import { Place } from "./place.ts";
import { OBJECT_SCHEMAS } from "../trait/presentable.ts";
import {
    type ActionInputDefinition,
    type ActionSource,
    AnyObject,
    PlaceKey,
    ObjectInput,
} from "./variable.ts";
import { Transfer, TransferInput } from "./transfer.ts";

/** The title of no value, for an input without its own. */
const NONE = t.context("option")`None`;

/** The kinds of input a person picks from a list, however short. */
const PICKED_KINDS: ReadonlySet<ActionType["kind"]> = new Set(["object", "choice", "person"]);

/** The kinds of value an input takes. */
const VALUE_KINDS = [
    "text",
    "boolean",
    "time",
    "duration",
    "date",
    "person",
    "message",
    "language",
    "zone",
    "url",
    "email",
    "phone",
    "number",
    "json",
    "choice",
    "object",
    "struct",
    "variant",
    "fields",
] as const satisfies readonly ValueType["kind"][];

/** The type of the JSON value of each kind its JSON type alone checks. */
const VALUE_TYPES = {
    text: "string",
    boolean: "boolean",
    time: "number",
    duration: "number",
} as const;

/** What an input of each plain kind takes, as a refusal reads. */
const EXPECTED = {
    text: "text",
    boolean: "true or false",
    time: "a time in milliseconds",
    duration: "a duration",
    date: "a date",
    person: "a person",
    message: "a message",
    language: "a language tag",
    zone: "a time zone",
    url: "a web address",
    email: "an email address",
    phone: "a phone number",
    number: "a number within its limits",
    fields: "a list of field names",
    json: "a value its schema takes",
} as const;

/** What a schema that wraps another says of a value's presence, by its type. */
const PRESENCES: Readonly<Partial<Record<string, InputPresence>>> = {
    optional: "optional",
    default: "default",
    prefault: "default",
};

/** The named schema of a subject, from the `sync.subject` id of `Subject`. */
const SUBJECT_SCHEMA = "sync.subject";

/** The kinds of text people read by name, by the id of the string's schema. */
export const NAMED_TEXT: Readonly<Record<string, "language" | "zone" | "url" | "email" | "phone">> =
    {
        "locale.tag": "language",
        "schema.timeZone": "zone",
        "schema.url": "url",
        "schema.email": "email",
        "schema.phone": "phone",
    };

/** The kinds of value people give for a schema, by its type. */
const SCHEMA_KINDS: Readonly<Partial<Record<string, "text" | "boolean">>> = {
    string: "text",
    boolean: "boolean",
};

/** A schema by its type, with the options of an enum and the schema it wraps. */
const SCHEMA = schema.looseObject({
    type: schema.string(),
    options: schema.array(schema.unknown()).exactOptional(),
    def: schema.looseObject({
        innerType: schema.unknown().exactOptional(),
        defaultValue: schema.unknown().exactOptional(),
    }),
});

/** A property of a method's input as JSON Schema: its type, its choices and its label. */
const PROPERTY = schema.looseObject({
    type: schema.union([schema.string(), schema.array(schema.string())]).exactOptional(),
    anyOf: schema.array(schema.jsonObject()).exactOptional(),
    enum: schema.array(schema.union([schema.string(), schema.number()])).exactOptional(),
    default: schema.json().exactOptional(),
    label: Message.exactOptional(),
});

/** An object's JSON Schema: its properties, the ones it requires, and the union it is one of. */
const OBJECT = schema.looseObject({
    properties: schema.record(schema.string(), schema.jsonObject()).exactOptional(),
    required: schema.array(schema.string()).exactOptional(),
    oneOf: schema.array(schema.jsonObject()).exactOptional(),
});

/** The branches of a union schema. */
const BRANCHES = schema.array(schema.jsonObject());

/** Whether a person must give an input, may, or leaves it to its default. */
export type InputPresence = "required" | "optional" | "default";

/** What an input takes: a value of a type, or objects with where they come from. */
export type ActionType =
    | Exclude<ValueType, { readonly kind: "object" }>
    | (Extract<ValueType, { readonly kind: "object" }> & ActionObjects);

/** The field picked objects share with the objects an action is on, by its name on each. */
export interface ActionWithin {
    /** The field on the objects the action is on, such as a task's project. */
    readonly field: string;
    /** The same value's field on the picked objects, such as a milestone's parent. */
    readonly as: string;
}

/** The types an input takes by the choice of another input, such as only contacts as a manager. */
export interface ActionTypes {
    /** The other input. */
    readonly input: string;
    /** The types for each of its values that narrows them. */
    readonly types: Readonly<Record<string, readonly ObjectTypeReference[]>>;
}

/** Where an input's objects come from, and which of them it takes. */
export interface ActionObjects {
    /** Where they come from. */
    readonly source: ActionSource;
    /** The condition they meet for the action to apply, absent for any. */
    readonly where: JsonCondition | undefined;
    /** The field they share with the objects the action is on, absent for none. */
    readonly within: ActionWithin | undefined;
    /** Whether a person picks several, a list as the value. */
    readonly isSeveral: boolean;
    /** The types they have by the choice of another input, absent for the same types always. */
    readonly typesByChoice: ActionTypes | undefined;
    /** The field referring to the objects the action is on, absent for none. */
    readonly under: string | undefined;
    /** The condition of the object a form starts at, absent for none. */
    readonly initial: JsonCondition | undefined;
    /** The permission the person also has on them, absent for reading them alone. */
    readonly permission: string | undefined;
}

/** One input of an action, as people and programs give it: its name, its label, what it takes. */
export class ActionInput {
    /** The input's name. */
    readonly name: string;
    /** The input's name as people read it, translated or in a person's words, else its name. */
    readonly label: Message | string | undefined;
    /** Whether the person must give it, may, or leaves it to its default. */
    readonly presence: InputPresence;
    /** What it takes. */
    readonly type: ActionType;
    /** The key places give it by, absent for any other input. */
    readonly placeKey: string | undefined;
    /** The types of the transfer it takes, such as `image/png`, absent for other values. */
    readonly accept: readonly string[] | undefined;
    /** The icon beside its name, absent for none. */
    readonly icon: IconName | undefined;
    /** One sentence on what it takes and when to change it, absent for none. */
    readonly description: Message | undefined;
    /** The value in force while none is given, absent where none is declared. */
    readonly default: JsonValue | undefined;
    /** Whether no form asks for it. */
    readonly isHidden: boolean;
    /** Whether it takes null to clear a value. */
    readonly isNullable: boolean;
    /** What no value reads as, such as No project, absent for None. */
    readonly none: Message | undefined;

    /** Create an input. */
    constructor(
        definition: Pick<ActionInput, "name" | "label" | "presence" | "type"> &
            Partial<
                Pick<
                    ActionInput,
                    "icon" | "description" | "default" | "isHidden" | "isNullable" | "none"
                >
            > &
            Partial<Pick<ActionInput, "placeKey" | "accept">>,
    ) {
        // take the name, the label, the presence and the value
        this.name = definition.name;
        this.label = definition.label;
        this.presence = definition.presence;
        this.type = definition.type;
        this.placeKey = definition.placeKey;
        this.accept = definition.accept;
        this.icon = definition.icon;
        this.description = definition.description;
        this.default = definition.default;
        this.isHidden = definition.isHidden ?? false;
        this.isNullable = definition.isNullable ?? false;
        this.none = definition.none;
    }

    /** Whether a person picks its value from a list. */
    get isPicked(): boolean {
        return PICKED_KINDS.has(this.type.kind);
    }

    /** Copy the input with a default. */
    withDefault(value: JsonValue): ActionInput {
        return this.#with({ default: value });
    }

    /** Copy the input without its default. */
    withoutDefault(): ActionInput {
        return this.#with({ default: undefined });
    }

    /** Copy the input as one a person must give. */
    required(): ActionInput {
        return this.#with({ presence: "required" });
    }

    /** Copy the input under another name. */
    as(name: string): ActionInput {
        return this.#with({ name });
    }

    /** Copy the input under a label, beside an icon where one is given. */
    labeled(label: Message | string, icon: IconName | undefined = this.icon): ActionInput {
        return this.#with({ label, icon });
    }

    /** Narrow the objects the input takes, such as to some types or by a permission. */
    narrow(
        objects: Partial<Pick<ActionObjects, "typesByChoice" | "permission">> & {
            /** The types they have, the input's own by default. */
            readonly types?: readonly ObjectTypeReference[] | undefined;
        },
    ): ActionInput {
        const { type } = this;

        return type.kind === "object"
            ? this.#with({ type: { ...type, ...objects, types: objects.types ?? type.types } })
            : this;
    }

    /** Read the types of the objects the input takes beside the values other inputs have. */
    objectTypes(values: JsonObject): readonly ObjectTypeReference[] | "any" {
        // refuse an input of values
        const { type } = this;
        if (type.kind !== "object") {
            throw new TypeError(`input '${this.name}' takes no objects`);
        }
        const given =
            type.typesByChoice === undefined ? undefined : values[type.typesByChoice.input];

        return (
            (typeof given === "string" ? type.typesByChoice?.types[given] : undefined) ?? type.types
        );
    }

    /** Take one of some choices. */
    choosing(choices: readonly FieldChoice[]): ActionInput {
        return this.#with({ type: { kind: "choice", choices, machine: undefined } });
    }

    /** Copy the input with some of its parts replaced. */
    #with(changes: Partial<ConstructorParameters<typeof ActionInput>[0]>): ActionInput {
        const { name, label, presence, type, placeKey, icon, description, isHidden, isNullable } =
            this;

        return new ActionInput({
            name,
            label,
            presence,
            type,
            placeKey,
            accept: this.accept,
            icon,
            description,
            default: this.default,
            isHidden,
            isNullable,
            none: this.none,
            ...changes,
        });
    }

    /** Read what people call the input: its label, else its name. */
    title(localization: Localization): string {
        return localization.capitalize(
            this.label === undefined ? this.name : localization.render(this.label),
        );
    }

    /** Read the choice of no value, absent where the input requires one or takes several. */
    noneChoice(localization: Localization): Choice | undefined {
        // leave an input without null, and one whose choices have a value for none
        const { type, icon, none = NONE } = this;
        const isListed =
            type.kind === "choice" && type.choices.some(({ value }) => FieldChoice.isNone(value));
        const isSeveral = type.kind === "object" && type.isSeveral;
        if (!this.isNullable || isListed || isSeveral) {
            return undefined;
        }

        return Choice.none(localization, { none, icon, valueType: type });
    }

    /** Read a non-object value the input takes as a choice, titled in a locale. */
    choice(value: JsonValue, localization: Localization): Choice {
        // take a listed choice as listed
        const { type: taken } = this;
        if (taken.kind === "choice") {
            return ValueType.choice(taken, value, localization);
        }
        // refuse an object, which its row titles
        else if (taken.kind === "object" || taken.kind === "person") {
            throw new TypeError(`input '${this.name}' titles its objects by their rows`);
        }
        // title any other value beside the input's icon
        else {
            const title = this.#title(value, localization);
            const icon = this.icon === undefined ? undefined : { icon: this.icon };

            return { value, title, icon };
        }
    }

    /** Read the title of a typed value in the reader's format. */
    #title(value: JsonValue, localization: Localization): string {
        // title a date, a time, a number or a duration in the reader's format
        const { type: taken } = this;
        if (taken.kind === "date") {
            const date = PlainDate.parse(value);

            return localization.plainDate(date, { month: "short", day: "numeric" });
        } else if (taken.kind === "time") {
            const time = ValueType.milliseconds(taken, value);

            return localization.date(time, { month: "short", day: "numeric" });
        } else if (taken.kind === "number") {
            const number = schema.number().parse(value);

            return localization.number(number, taken.format);
        } else if (taken.kind === "duration") {
            const duration = ValueType.milliseconds(taken, value);

            return localization.duration(duration);
        }
        // write any other value as plain text
        else {
            return ValueType.plain(taken, value, localization);
        }
    }

    /** Read an input as its definition declares it. */
    static of(name: string, definition: ActionInputDefinition): ActionInput {
        // take objects from where the person is, what a field takes, or what a schema does
        if (definition instanceof ObjectInput) {
            const { object: type, source, where, isOptional } = definition;

            return new ActionInput({
                name,
                label: type.title,
                presence: isOptional ? "default" : "required",
                type: {
                    kind: "object",
                    types: [type.typeReference],
                    source,
                    where: where === undefined ? undefined : type.condition(where),
                    within: undefined,
                    isSeveral: false,
                    typesByChoice: undefined,
                    under: undefined,
                    initial: undefined,
                    permission: undefined,
                },
            });
        } else if (definition instanceof AnyObject) {
            return new ActionInput({
                name,
                label: undefined,
                presence: "required",
                type: {
                    kind: "object",
                    types: "any",
                    source: definition.source,
                    where: undefined,
                    within: undefined,
                    isSeveral: false,
                    typesByChoice: undefined,
                    under: undefined,
                    initial: undefined,
                    permission: undefined,
                },
            });
        } else if (definition instanceof TransferInput) {
            return new ActionInput({
                name,
                label: undefined,
                presence: "required",
                type: { kind: "json", schema: JsonValue.object(toJsonSchema(Transfer)) },
                accept: definition.types,
            });
        } else if (definition instanceof PlaceKey) {
            const { label, key: placeKey, isOptional } = definition;
            const inner = ActionInput.of(name, definition.schema);

            return new ActionInput({
                name,
                label,
                presence: isOptional ? "default" : inner.presence,
                type: inner.type,
                placeKey,
                default: inner.default,
                isNullable: inner.isNullable,
            });
        } else if ("actionInput" in definition) {
            return definition.actionInput(name);
        }

        // read an optional or defaulted schema as what it wraps
        const outer = SCHEMA.parse(definition);
        const presence = PRESENCES[outer.type] ?? "required";
        const given = presence === "required" ? outer : SCHEMA.parse(outer.def.innerType);

        // read a schema that also takes null as the one it wraps
        const isNullable = given.type === "nullable";
        const inner = isNullable ? SCHEMA.parse(given.def.innerType) : given;
        const type: ActionType =
            inner.type === "enum"
                ? {
                      kind: "choice",
                      choices: schema
                          .array(schema.string())
                          .parse(inner.options)
                          .map((each) => ({ value: each })),
                      machine: undefined,
                  }
                : inner.type === "number"
                  ? { kind: "number", ...NumberInput.of(definition) }
                  : plainOr(
                        JsonValue.object(toJsonSchema(schema.unwrap(definition))),
                        SCHEMA_KINDS[inner.type],
                    );

        // take the value a defaulted schema gives in place of none
        const { defaultValue } = outer.def;

        return new ActionInput({
            name,
            label: undefined,
            presence,
            type,
            default: defaultValue === undefined ? undefined : JsonValue.of(defaultValue),
            isNullable,
        });
    }

    /** The objects the input takes, absent for a value or a choice. */
    get objects(): Extract<ActionType, { readonly kind: "object" }> | undefined {
        return this.type.kind === "object" ? this.type : undefined;
    }

    /** Read what places give for the input, the nearest first. */
    shown(places: readonly Place[]): JsonValue | undefined {
        // take a key's nearest value, and leave what a person gives and picks to them
        const { objects, placeKey } = this;
        if (objects === undefined) {
            return placeKey === undefined ? undefined : Place.nearest(places, [placeKey]);
        }

        // take the one object the person is on for an input of any type, the selected ones first
        if (objects.types === "any" && objects.source !== "picked") {
            const one = Place.one(places);
            const selected = objects.source === "selected" ? Place.selection(places) : [];

            return selected.length > 0 ? [...selected] : one;
        }

        // take the nearest objects of each type, for objects places give rather than people pick
        const found = this.#nearest(objects.source, places);

        return objects.source === "selected" && found.length > 0 ? found : found[0];
    }

    /** Read the nearest object of the input's types that places show as current. */
    current(places: readonly Place[]): JsonValue | undefined {
        return this.#nearest("current", places)[0];
    }

    /** Read the nearest objects of the input's types that places give from a source. */
    #nearest(source: ActionSource, places: readonly Place[]): JsonValue[] {
        const types = this.objects?.types ?? "any";

        return (types === "any" ? [] : types).flatMap((type) =>
            ObjectInput.nearest(places, source, type),
        );
    }

    /** Fill an absent value, or a null the input refuses, with the default. */
    filled(value: JsonValue | undefined): JsonValue | undefined {
        const isGiven = value !== undefined && (value !== null || this.isNullable);

        return isGiven ? value : this.presence === "default" ? this.default : undefined;
    }

    /** List the inputs of some a person still gives: those needed, and those they may give. */
    static asked(inputs: readonly ActionInput[], values: JsonObject): ActionInput[] {
        return inputs.filter(({ name, type, isAsked }) => {
            // ask for fields once the object they come from is given
            const isOpen = type.kind !== "fields" || values[type.from] !== undefined;

            return values[name] === undefined && isAsked && isOpen;
        });
    }

    /** Whether a person gives the input: shown, and required or optional with a plain value. */
    get isAsked(): boolean {
        // leave out an optional value people cannot enter or pick, such as an object of any type
        const { type } = this;
        const isPlain = type.kind !== "json" && !(type.kind === "object" && type.types === "any");

        return (
            !this.isHidden &&
            (this.presence === "required" || (this.presence === "optional" && isPlain))
        );
    }

    /** Report whether the input accepts a value: objects of its type, a choice, or its kind. */
    accepts(value: JsonValue): boolean {
        // take null where the input clears a value
        const taken = this.type;
        if (value === null) {
            return this.isNullable;
        }
        // take objects of the type, several only where several are selected
        else if (taken.kind === "object") {
            const isSeveral =
                Array.isArray(value) && (taken.source === "selected" || taken.isSeveral);
            const references = schema
                .array(ObjectReference)
                .safeParse(isSeveral ? value : [value]).data;

            return (
                references?.every(
                    (each) =>
                        taken.types === "any" ||
                        taken.types.some(
                            (type) =>
                                ObjectTypeReference.key(type) === ObjectTypeReference.key(each),
                        ),
                ) === true
            );
        } else if (taken.kind === "choice") {
            return taken.choices.some((each) => each.value === value);
        }
        // take a principal, or everyone in a group
        else if (taken.kind === "person") {
            return Subject.safeParse(value).success;
        } else if (taken.kind === "date") {
            return PlainDate.safeParse(value).success;
        }

        // take the names of fields
        else if (taken.kind === "fields") {
            return schema.array(schema.string()).safeParse(value).success;
        }
        // take a number within its limits
        else if (taken.kind === "number") {
            return typeof value === "number" && NumberInput.accepts(taken, value);
        }
        // take a rich text's spans
        else if (taken.kind === "text" && taken.form === "spans") {
            return TextSpan.array().safeParse(value).success;
        }
        // take JSON its schema takes, and a message
        else if (taken.kind === "json") {
            return fromJsonSchema(taken.schema, OBJECT_SCHEMAS).safeParse(value).success;
        } else if (taken.kind === "message") {
            return (typeof value === "string" && value !== "") || Message.safeParse(value).success;
        }
        // take a language tag, a time zone name and a web address
        else if (taken.kind === "language") {
            return LocaleTag.safeParse(value).success;
        } else if (taken.kind === "zone") {
            return TimeZone.safeParse(value).success;
        } else if (taken.kind === "url") {
            return Url.safeParse(value).success;
        } else if (taken.kind === "email") {
            return Email.safeParse(value).success;
        } else if (taken.kind === "phone") {
            return Phone.safeParse(value).success;
        }
        // take an object of its members, a variant's of the kind it names
        else if (taken.kind === "struct" || taken.kind === "variant") {
            const object = JsonValue.isObject(value) ? value : undefined;
            const members =
                taken.kind === "struct"
                    ? taken.members
                    : taken.kinds.find((each) => each.value === object?.[taken.tag])?.members;

            return (
                object !== undefined &&
                members !== undefined &&
                ActionInput.#takesMembers(members, object)
            );
        }

        return typeof value === VALUE_TYPES[taken.kind];
    }

    /** Tell what the input takes, as a refusal of another value reads. */
    expected(): string {
        // list its objects' types, its choices, its members or its kinds, else the kind of value
        const taken = this.type;
        if (taken.kind === "object") {
            return taken.types === "any"
                ? "any object"
                : taken.types.map((type) => type.type).join(" or ");
        } else if (taken.kind === "choice") {
            return `one of ${taken.choices.map((each) => JSON.stringify(each.value)).join(", ")}`;
        } else if (taken.kind === "struct") {
            return `an object with ${taken.members.map((each) => JSON.stringify(each.name)).join(", ")}`;
        } else if (taken.kind === "variant") {
            const kinds = taken.kinds.map((each) => JSON.stringify(each.value)).join(", ");

            return `an object whose ${JSON.stringify(taken.tag)} is one of ${kinds}`;
        }

        return EXPECTED[taken.kind];
    }

    /** Describe a refused value: a reference's type, a list's length, or an object's keys. */
    static kindOf(value: JsonValue): string {
        // describe a reference, a list or an object
        const reference = ObjectReference.safeParse(value).data;
        if (reference !== undefined) {
            return reference.type;
        } else if (Array.isArray(value)) {
            return `a list of ${value.length}`;
        } else if (value !== null && typeof value === "object") {
            const keys = Object.keys(value).map((key) => JSON.stringify(key));

            return keys.length === 0 ? "an empty object" : `an object with ${keys.join(", ")}`;
        }

        return value === null ? "null" : typeof value;
    }

    /** Describe the input by its name, its label, its presence and what it takes. */
    describe(): ActionInputDescription {
        // describe what each kind needs: choices, numbers, a schema, objects, a form or a unit
        const { name, label, presence, type, placeKey, icon, description, isHidden, isNullable } =
            this;
        const { default: given, accept } = this;
        const shared = {
            name,
            ...(label === undefined ? {} : { label }),
            presence,
            kind: type.kind,
            ...(placeKey === undefined ? {} : { placeKey }),
            ...(accept === undefined ? {} : { accept: [...accept] }),
            ...(icon === undefined ? {} : { icon }),
            ...(description === undefined ? {} : { description }),
            ...(given === undefined ? {} : { default: given }),
            ...(isHidden ? { isHidden } : {}),
            ...(isNullable ? { isNullable } : {}),
            ...(this.none === undefined ? {} : { none: this.none }),
        };
        if (type.kind === "choice") {
            return { ...shared, choices: [...type.choices] };
        } else if (type.kind === "number") {
            const { kind: _kind, ...numbers } = type;

            return Object.keys(numbers).length === 0 ? shared : { ...shared, numbers };
        } else if (type.kind === "fields") {
            return { ...shared, from: type.from };
        } else if (type.kind === "json") {
            return { ...shared, schema: type.schema };
        } else if (type.kind === "struct") {
            return { ...shared, members: type.members.map((member) => member.describe()) };
        } else if (type.kind === "variant") {
            const kinds = type.kinds.map(({ members, ...choice }) => ({
                ...choice,
                members: members.map((member) => member.describe()),
            }));

            return { ...shared, tag: type.tag, kinds };
        } else if (type.kind === "object") {
            const by = Object.entries(type.typesByChoice?.types ?? {}).map(
                ([value, types]): [string, ObjectTypeReference[]] => [value, [...types]],
            );

            return {
                ...shared,
                types: type.types === "any" ? "any" : [...type.types],
                source: type.source,
                ...(type.where === undefined ? {} : { where: type.where }),
                ...(type.within === undefined ? {} : { within: type.within }),
                ...(type.isSeveral ? { isSeveral: true } : {}),
                ...(type.typesByChoice === undefined
                    ? {}
                    : {
                          typesByChoice: {
                              input: type.typesByChoice.input,
                              types: Object.fromEntries(by),
                          },
                      }),
                ...(type.under === undefined ? {} : { under: type.under }),
                ...(type.initial === undefined ? {} : { initial: type.initial }),
                ...(type.permission === undefined ? {} : { permission: type.permission }),
            };
        }
        // describe the marks and nodes of a text's spans
        else if (type.kind === "text" && type.form === "spans") {
            const { marks, nodes } = type.schema;

            return { ...shared, form: type.form, textTypes: [...marks.keys(), ...nodes.keys()] };
        }
        // describe another text's form, and a time's or a duration's unit
        else if (type.kind === "text") {
            return type.form === "identifier"
                ? { ...shared, form: type.form, identity: type.identity }
                : { ...shared, form: type.form };
        } else if (type.kind === "time") {
            return { ...shared, unit: type.unit, precision: type.precision };
        } else if (type.kind === "duration") {
            return { ...shared, unit: type.unit };
        }

        return shared;
    }

    /** Read an input from its description, finding the type of its objects. */
    static from(description: ActionInputDescription): ActionInput {
        const { name, label, presence, icon } = description;

        return new ActionInput({
            name,
            label,
            presence,
            type: ActionInput.#type(description),
            placeKey: description.placeKey,
            accept: description.accept,
            icon,
            description: description.description,
            default: description.default,
            isHidden: description.isHidden ?? false,
            isNullable: description.isNullable ?? false,
            none: description.none,
        });
    }

    /** Read what a described input takes, finding the type of its objects. */
    static #type(description: ActionInputDescription): ActionType {
        // read choices, objects, numbers and a schema
        const { name, kind } = description;
        if (kind === "choice") {
            return { kind, choices: description.choices ?? [], machine: undefined };
        } else if (kind === "object") {
            return {
                kind,
                types: present(description.types, `the types of input '${name}'`),
                source: present(description.source, `the source of input '${name}'`),
                where: description.where,
                within: description.within,
                isSeveral: description.isSeveral ?? false,
                typesByChoice: description.typesByChoice,
                under: description.under,
                initial: description.initial,
                permission: description.permission,
            };
        } else if (kind === "number") {
            return { kind, ...description.numbers };
        } else if (kind === "fields") {
            return { kind, from: present(description.from, `the object of input '${name}'`) };
        } else if (kind === "json") {
            return { kind, schema: present(description.schema, `the schema of input '${name}'`) };
        }
        // read a struct's members, and a variant's kinds with theirs
        else if (kind === "struct") {
            const members = present(description.members, `the members of input '${name}'`);

            return { kind, members: ActionInput.#members(members) };
        } else if (kind === "variant") {
            const kinds = present(description.kinds, `the kinds of input '${name}'`);

            return {
                kind,
                tag: present(description.tag, `the tag of input '${name}'`),
                kinds: kinds.map(({ members, ...choice }) => ({
                    ...choice,
                    members: ActionInput.#members(members),
                })),
                times: undefined,
            };
        }
        // read a text's form, its spans by the core text schema, and a time's or duration's unit
        else if (kind === "text") {
            const form = present(description.form, `the form of input '${name}'`);

            // read the spans by their marks and nodes, and an identifier by its prefix
            if (form === "spans") {
                const textTypes = present(
                    description.textTypes,
                    `the text types of input '${name}'`,
                );
                const types = textTypes.map((text) =>
                    present(
                        RICH_TEXT.find((each) => each.name === text),
                        `text type '${text}'`,
                    ),
                );

                return { kind, form, schema: TextSchema.of(...types) };
            } else if (form === "identifier") {
                const identity = present(description.identity, `the identity of input '${name}'`);

                return { kind, form, identity };
            }

            return { kind, form };
        } else if (kind === "time") {
            return {
                kind,
                unit: present(description.unit, `the unit of input '${name}'`),
                precision: present(description.precision, `the precision of input '${name}'`),
            };
        } else if (kind === "duration") {
            return { kind, unit: present(description.unit, `the unit of input '${name}'`) };
        }

        return { kind };
    }

    /** Read the inputs of a struct's or a kind's described members. */
    static #members(members: readonly JsonObject[]): ActionInput[] {
        return members.map((member) => ActionInput.from(ActionInputDescription.parse(member)));
    }

    /** Report whether each member takes its value in an object, an absent one where optional. */
    static #takesMembers(members: readonly ActionInput[], value: JsonObject): boolean {
        return members.every((member) => {
            const given = value[member.name];

            return given === undefined || given === null
                ? member.presence !== "required"
                : member.accepts(given);
        });
    }

    /** Read an unnamed JSON schema as a struct of its properties, or a variant of its union. */
    static structure(
        type: ValueType,
    ): Extract<ActionType, { kind: "struct" | "variant" }> | undefined {
        // leave a named schema to its own input
        if (type.kind !== "json" || typeof type.schema["$ref"] === "string") {
            return undefined;
        }

        // read an object's properties as members, a union of objects as kinds, and others as JSON
        const { properties, oneOf } = OBJECT.safeParse(type.schema).data ?? {};
        if (properties !== undefined && Object.keys(properties).length > 0) {
            return { kind: "struct", members: membersOf(type.schema, type.schema) };
        } else if (oneOf !== undefined) {
            return variantOf(oneOf, type.schema);
        }

        return undefined;
    }

    /** Read the input of each item of a list value. */
    static item(type: ValueType): ActionType | undefined {
        // read the items of an array schema, named, registered or not
        if (type.kind !== "json") {
            return undefined;
        }
        const list = SchemaReference.resolve(type.schema, OBJECT_SCHEMAS);
        const items: JsonValue | undefined = list["items"];
        if (list["type"] !== "array" || items === undefined || !JsonValue.isObject(items)) {
            return undefined;
        }

        return ActionInput.ofSchema("item", withDefinitions(items, type.schema), "required").type;
    }

    /** Read the input of each value of a record, an object of open keys. */
    static entry(type: ValueType): ActionType | undefined {
        // read the values of an object schema's open keys, named, registered or not
        if (type.kind !== "json") {
            return undefined;
        }
        const record = SchemaReference.resolve(type.schema, OBJECT_SCHEMAS);
        const values: JsonValue | undefined = record["additionalProperties"];
        if (record["type"] !== "object" || values === undefined || !JsonValue.isObject(values)) {
            return undefined;
        }

        return ActionInput.ofSchema("entry", withDefinitions(values, type.schema), "required").type;
    }

    /** Read the branches of a union, named, registered or not, none outside one or for any JSON. */
    static branches(type: ValueType): readonly ActionInput[] {
        // read the union's schema
        if (type.kind !== "json") {
            return [];
        }
        const union = SchemaReference.resolve(type.schema, OBJECT_SCHEMAS);
        const branches = BRANCHES.safeParse(union["anyOf"] ?? union["oneOf"]).data;
        if (branches === undefined || JsonSchema.isValue(union)) {
            return [];
        }

        return branches.map((branch) =>
            ActionInput.ofSchema("branch", withDefinitions(branch, type.schema), "required"),
        );
    }

    /** Read the first branch of a union that takes a value, none outside a union or without one. */
    static branch(type: ValueType, value: JsonValue): ActionType | undefined {
        return ActionInput.branches(type).find((input) => input.accepts(value))?.type;
    }

    /** Read a schema's property as an input, with that schema's definitions. */
    static ofProperty(
        name: string,
        property: JsonObject,
        around: JsonObject,
        presence: InputPresence,
    ): ActionInput {
        return ActionInput.ofSchema(name, withDefinitions(property, around), presence);
    }

    /** Read an input a JSON Schema takes. */
    static ofSchema(name: string, value: JsonValue, presence: InputPresence): ActionInput {
        // unwrap a schema that also allows null
        const property = PROPERTY.parse(value);
        const { type, anyOf, enum: choices, default: given, label } = property;
        const rest = Object.fromEntries(
            Object.entries(JsonValue.object(value)).filter(([key]) => key !== "anyOf"),
        );
        const others = anyOf?.filter((each) => each["type"] !== "null");
        const types = Array.isArray(type) ? type.filter((each) => each !== "null") : undefined;

        // take one constant, or a union of constants, as their choices
        const alternatives = anyOf ?? [JsonValue.object(value)];
        const constants = alternatives.flatMap((each) => {
            const read = ChoiceValue.safeParse(each["const"]);

            return read.success ? [read.data] : [];
        });
        if (constants.length > 0 && constants.length === alternatives.length) {
            return new ActionInput({
                name,
                label,
                presence,
                type: {
                    kind: "choice",
                    choices: constants.map((each) => ({ value: each })),
                    machine: undefined,
                },
                default: given,
            });
        }
        // take a union of one type and null
        else if (others?.length === 1 && anyOf?.length === 2) {
            const inner = ActionInput.ofSchema(name, { ...rest, ...others[0] }, presence);

            return inner.#with({ isNullable: true });
        }
        // take a list of one type and null
        else if (types?.length === 1 && type?.length === 2) {
            const inner = ActionInput.ofSchema(name, { ...rest, type: types[0] }, presence);

            return inner.#with({ isNullable: true });
        }

        // take one of its choices, or a value of its type
        const taken: ActionType =
            choices !== undefined
                ? {
                      kind: "choice",
                      choices: choices.map((each) => ({ value: each })),
                      machine: undefined,
                  }
                : type === "number" || type === "integer"
                  ? { kind: "number", ...NumberInput.ofJson(value) }
                  : plainOr(
                        JsonValue.object(value),
                        typeof type === "string" ? SCHEMA_KINDS[type] : undefined,
                    );

        return new ActionInput({
            name,
            label,
            presence,
            type: taken,
            default: given,
        });
    }
}

/** An input of an action, as its declaration describes it. */
export const ActionInputDescription = schema.object({
    /** The input's name. */
    name: schema.string().min(1),
    /** The input's name as people read it, absent to read it from its name. */
    label: Message.or(schema.string().min(1)).exactOptional(),
    /** Whether the person must give it, may, or leaves it to its default. */
    presence: schema.enum(["required", "optional", "default"]),
    /** What it takes. */
    kind: schema.enum(VALUE_KINDS),
    /** The key places give it by. */
    placeKey: schema.string().min(1).exactOptional(),
    /** The types of the transfer it takes. */
    accept: schema.array(schema.string().min(1)).exactOptional(),
    /** Whether no form asks for it. */
    isHidden: schema.literal(true).exactOptional(),
    /** Whether it takes null to clear a value. */
    isNullable: schema.literal(true).exactOptional(),
    /** What no value reads as. */
    none: Message.exactOptional(),
    /** How a text is stored: plain, as a text's spans, or as an identifier. */
    form: schema.enum(["plain", "spans", "identifier"]).exactOptional(),
    /** The names of the text types a text's spans may have: its marks and nodes. */
    textTypes: schema.array(schema.string().min(1)).exactOptional(),
    /** The prefix of the identifiers an identifier text takes. */
    identity: schema.string().exactOptional(),
    /** The unit a time or a duration counts in. */
    unit: TimeUnit.exactOptional(),
    /** How precise a time is. */
    precision: schema.enum(["minute", "millisecond"]).exactOptional(),
    /** The numbers of a number, any when absent. */
    numbers: NumberInput.exactOptional(),
    /** The JSON Schema of a JSON value. */
    schema: schema.jsonObject().exactOptional(),
    /** The members of a struct, each described as an input. */
    members: schema.array(schema.jsonObject()).exactOptional(),
    /** The member a variant stores its kind under. */
    tag: schema.string().min(1).exactOptional(),
    /** The kinds of a variant, each a choice with its members described as inputs. */
    kinds: schema
        .array(FieldChoice.extend({ members: schema.array(schema.jsonObject()) }))
        .exactOptional(),
    /** The choices of a choice. */
    choices: schema.array(FieldChoice).exactOptional(),
    /** The types of an input's objects, any type for a reference that names none. */
    types: schema.union([schema.literal("any"), schema.array(ObjectTypeReference)]).exactOptional(),
    /** Where an object comes from. */
    source: schema.enum(["selected", "current", "picked"]).exactOptional(),
    /** The condition an object meets. */
    where: Condition.schema.exactOptional(),
    /** The field an object shares with the objects the action is on. */
    within: schema.object({ field: schema.string(), as: schema.string() }).exactOptional(),
    /** Whether a person picks several objects. */
    isSeveral: schema.literal(true).exactOptional(),
    /** The types an object has by the choice of another input. */
    typesByChoice: schema
        .object({
            input: schema.string(),
            types: schema.record(schema.string(), schema.array(ObjectTypeReference)),
        })
        .exactOptional(),
    /** The input picking the object that fields are taken from. */
    from: schema.string().min(1).exactOptional(),
    /** The field of an object referring to the objects the action is on. */
    under: schema.string().exactOptional(),
    /** The condition of the object a form starts at. */
    initial: Condition.schema.exactOptional(),
    /** The permission the person also has on the objects. */
    permission: schema.string().exactOptional(),
    /** The icon beside its name. */
    icon: IconName.exactOptional(),
    /** One sentence on what it takes and when to change it. */
    description: Message.exactOptional(),
    /** The value in force while none is given, as JSON Schema's `default` says it. */
    default: schema.json().exactOptional(),
});
/** An input of an action, as its declaration describes it. */
export type ActionInputDescription = schema.Infer<typeof ActionInputDescription>;

/** Read a union of objects as a variant, told apart by a constant text each gives. */
function variantOf(
    branches: readonly JsonObject[],
    around: JsonObject,
): Extract<ActionType, { kind: "variant" }> | undefined {
    // find the property each branch gives a constant text
    const shapes = branches.map((branch) => ({
        branch,
        properties: OBJECT.parse(branch).properties ?? {},
    }));
    const [first] = shapes;
    const tag =
        first === undefined
            ? undefined
            : Object.keys(first.properties).find((key) =>
                  shapes.every(({ properties }) => typeof properties[key]?.["const"] === "string"),
              );
    if (tag === undefined) {
        return undefined;
    }

    // read each branch as the kind of its constant, its other properties as members
    const kinds = shapes.map(({ branch, properties: { [tag]: kind, ...rest } }) => ({
        value: schema.string().parse(kind?.["const"]),
        members: membersOf({ ...branch, properties: rest }, around),
    }));

    return { kind: "variant", tag, kinds, times: undefined };
}

/** Read an object schema's properties as inputs, with the definitions of the schema around it. */
function membersOf(object: JsonObject, around: JsonObject): ActionInput[] {
    const { properties = {}, required = [] } = OBJECT.parse(object);

    return Object.entries(properties).map(([name, property]) =>
        ActionInput.ofProperty(
            name,
            property,
            around,
            required.includes(name) ? "required" : "optional",
        ),
    );
}

/** Read what a schema takes: its plain kind, or JSON of it where it is named or of no kind. */
function plainOr(description: JsonObject, plain: "text" | "boolean" | undefined): ActionType {
    // take a subject as a person
    const root = SchemaReference.root(description);
    if (root === SUBJECT_SCHEMA) {
        return { kind: "person" };
    }

    // take a text people read by name, such as a web address
    const named = root === null ? undefined : NAMED_TEXT[root];
    if (named !== undefined) {
        return { kind: named };
    }

    // take an identifier by its prefix
    const pattern = description["pattern"];
    const identity = typeof pattern === "string" ? Identifier.identity(pattern) : undefined;
    if (plain === "text" && identity !== undefined) {
        return { kind: plain, form: "identifier", identity };
    }

    // keep a named schema, such as a color's, whatever JSON it is, so its own input shows
    const isReference = typeof description["$ref"] === "string";

    return plain === undefined || isReference
        ? { kind: "json", schema: description }
        : plain === "text"
          ? { kind: plain, form: "plain" }
          : { kind: plain };
}

/** Copy a document's definitions to a schema inside it, so its references resolve. */
function withDefinitions(inner: JsonObject, document: JsonObject): JsonObject {
    const definitions = document["$defs"];

    return definitions === undefined ? inner : { ...inner, $defs: definitions };
}
