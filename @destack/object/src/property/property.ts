import { principal, through } from "@destack/access";
import { Random } from "@destack/environment";
import { IconName } from "@destack/icon/name";
import { Hue, SwatchName } from "@destack/style";
import type { ObjectTypeReference } from "@destack/sync";
import { argument, type Localization, NumberFormat, plural, t } from "@destack/locale";
import {
    Email,
    type JsonObject,
    JsonValue,
    MergePatch,
    Phone,
    present,
    schema,
    toJsonSchema,
    Url,
} from "@destack/schema";
import type { SchemaIssue } from "@orpc/contract";
import { defineAction } from "../declare/action.ts";
import { refuseInput } from "../error/error.ts";
import { Field, field, type VariantValue } from "../field/field.ts";
import { OBJECT_SCHEMAS } from "../trait/presentable.ts";
import type { MethodCall } from "../method/call.ts";
import { ObjectTypePool } from "../object/description.ts";
import { defineObject, type ObjectType } from "../object/object.ts";
import { archivable } from "../trait/archivable.ts";
import { orderable } from "../trait/orderable.ts";
import { PropertyKey, PropertyValues, customizable } from "../trait/customizable.ts";

/** The longest property name, as long as a short label such as Customer success owner. */
const NAME_LENGTH = 100;

/** The field builders a property calls: the scalar kinds queries compare alike everywhere. */
const PROPERTY_BUILDERS: ReadonlySet<string> = new Set([
    "string",
    "integer",
    "number",
    "boolean",
    "time",
    "date",
    "enum",
    "subject",
]);

/** The letters a key draws after its leading letter: `p` for a property, `o` for an option. */
const KEY_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** The random letters of a key: 62^8 keys, so 500 properties collide at odds near 6e-10. */
const KEY_LETTERS = 8;

/** The prefix of a property's name in queries, as `properties.priority`. */
const NAME_PREFIX = "properties.";

/** The most properties a space defines for a type, archived ones too, as 500-field tables allow. */
const MAX_PROPERTIES = 500;

/** The arguments of a select's enum call: its option keys, then each option's look by key. */
const SELECT_ARGUMENTS = schema.tuple([
    schema.array(schema.string()),
    schema.record(schema.string(), schema.jsonObject()),
]);

/** An option's key, as a select stores it, such as `oK3x9aQ2`. */
const OptionKey = schema.string().regex(new RegExp(`^o[a-zA-Z0-9]{${KEY_LETTERS}}$`, "u"));

/** The longest option title, as long as a property's name. */
const OPTION_LENGTH = NAME_LENGTH;

/** An option's title, as people read it. */
const OptionTitle = schema.string().min(1).max(OPTION_LENGTH);

/** How an option looks: its title, color and icon, an absent one left as it is. */
export const OptionLook = schema.object({
    /** The option as people read it. */
    title: OptionTitle.exactOptional(),
    /** The option's color. */
    color: SwatchName.exactOptional(),
    /** The option's icon, by its name in the icon set. */
    icon: IconName.exactOptional(),
});
/** How an option looks. */
export type OptionLook = schema.Infer<typeof OptionLook>;

/** The field modifiers a property calls: the value new objects start with. */
const PROPERTY_MODIFIERS: ReadonlySet<string> = new Set(["formatted", "default"]);

/** A property's field as builder calls. */
const PropertyFieldSchema = schema
    .array(schema.object({ builder: schema.string(), arguments: schema.array(schema.json()) }))
    .min(1)
    .max(1 + PROPERTY_MODIFIERS.size);

/** A property's field as builder calls, such as `[{ builder: "boolean", arguments: [] }]`. */
export const PropertyField = Object.assign(PropertyFieldSchema, {
    /** Build the field of a property type, a select without options until people add them. */
    of(type: PropertyType): PropertyField {
        // take a web address, an email address or a phone number by its named schema,
        //  so its values draw as links
        if (type.kind === "url" || type.kind === "email" || type.kind === "phone") {
            const named = NAMED_SCHEMAS[type.kind];
            const described = JsonValue.object(toJsonSchema(named, OBJECT_SCHEMAS));

            return [{ builder: "string", arguments: [{ $schema: described }] }];
        }
        // start a select without options
        else if (type.kind === "select") {
            return [{ builder: "enum", arguments: [[], {}] }];
        }
        // take a scalar by its builder
        else {
            return [{ builder: type.kind, arguments: [] }];
        }
    },

    /** Add an option to a select's field under a key, in its key's hue, keeping its other calls. */
    addOption(calls: PropertyField, key: string, title: string): PropertyField {
        const select = Select.of(calls);

        return select.calls([...select.keys, key], {
            ...select.choices,
            [key]: { title, color: Hue.of(key) },
        });
    },

    /** Change an option's title, color or icon, keeping its key and place. */
    setOption(calls: PropertyField, key: string, look: OptionLook): PropertyField {
        const select = Select.of(calls);

        return select.calls(select.keys, {
            ...select.choices,
            [key]: { ...select.require(key), ...look },
        });
    },

    /** Move an option before another, or to the end. */
    moveOption(calls: PropertyField, key: string, before: string | null): PropertyField {
        // take the option out, refusing a place before no option
        const select = Select.of(calls);
        select.require(key);
        const others = select.keys.filter((each) => each !== key);
        const at = before === null ? others.length : others.indexOf(before);
        if (at === -1) {
            throw refuseInput({ before }, [
                { path: ["before"], message: "an option of the select" },
            ]);
        }

        return select.calls([...others.slice(0, at), key, ...others.slice(at)], select.choices);
    },

    /** Write a number property's values in a format, plainly for none, keeping its other calls. */
    format(calls: PropertyField, format: NumberFormat | null): PropertyField {
        // refuse a property that is not a number
        const [first, ...rest] = calls;
        if (first?.builder !== "number") {
            throw refuseInput(calls, [{ path: ["field"], message: "a number property" }]);
        }

        // replace its format, keeping the calls after it
        const others = rest.filter((call) => call.builder !== "formatted");
        const formatted =
            format === null
                ? []
                : [{ builder: "formatted", arguments: [JsonValue.object(format)] }];

        return [first, ...formatted, ...others];
    },

    /** Stop offering an option at a time, keeping the values that hold it. */
    archiveOption(calls: PropertyField, key: string, at: number): PropertyField {
        const select = Select.of(calls);

        return select.calls(select.keys, {
            ...select.choices,
            [key]: { ...select.require(key), archivedAt: at },
        });
    },
});
/** A property's field as builder calls, such as `[{ builder: "boolean", arguments: [] }]`. */
export type PropertyField = schema.Infer<typeof PropertyFieldSchema>;

/** The named text schemas a property takes by type, so its values draw as links. */
const NAMED_SCHEMAS = { url: Url, email: Email, phone: Phone } as const;

/** The types of property people add, each with its title and icon. */
const PROPERTY_TYPES = {
    string: { title: t.context("option")`Text`, icon: "case-sensitive", members: {} },
    number: { title: t.context("option")`Number`, icon: "hash", members: {} },
    boolean: { title: t.context("option")`Checkbox`, icon: "square-check", members: {} },
    date: { title: t.context("option")`Date`, icon: "calendar", members: {} },
    time: { title: t.context("option")`Date and time`, icon: "calendar-clock", members: {} },
    subject: { title: t.context("option")`Person`, icon: "user", members: {} },
    url: { title: t.context("option")`URL`, icon: "link", members: {} },
    email: { title: t.context("option")`Email`, icon: "at-sign", members: {} },
    phone: { title: t.context("option")`Phone`, icon: "phone", members: {} },
    select: {
        title: t.context("option")`Select`,
        icon: "circle-chevron-down",
        members: {},
    },
} as const;

/** The type of property people add. */
export const PropertyType = field.variant(PROPERTY_TYPES).labeled(t.context("label")`type`);
/** The type of property people add. */
export type PropertyType = VariantValue<typeof PROPERTY_TYPES>;

/** A value people give a type's objects in a space, beside the type's own fields. */
export const property = defineObject(
    {
        name: "property",
        plural: "properties",
        title: t`${plural(argument("count"), { one: "property", other: "properties" })}`,
        scope: [principal.space],
        fields: {
            /** The type whose objects hold the property. */
            of: field.type().immutable(),
            /** The key its values are stored under. */
            key: field.string(PropertyKey).immutable(),
            /** The property's name. */
            name: field
                .string(schema.string().min(1).max(NAME_LENGTH))
                .labeled(t.context("label")`name`),
            /** The field its values meet, as builder calls whose builder stays fixed. */
            field: field.json(PropertyField),
        },
        constraints: {
            key: { kind: "index", on: ["scope", "of", "key"], unique: true },
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "manage") },
        },
        traits: [orderable({ within: "of", move: "write" }), archivable({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["name", "field"] }),
        delete: method.delete(),

        /** Add an option to a select, in its key's hue. */
        addOption: method.mutation({
            title: t.context("action")`Add option`,
            permission: "write",
            input: OptionLook.extend({ title: OptionTitle }),
            output: schema.object({ key: OptionKey }),
        }),
        /** Change an option's title, color or icon. */
        setOption: method.mutation({
            title: t.context("action")`Edit option`,
            permission: "write",
            input: OptionLook.extend({ key: OptionKey }),
        }),
        /** Move an option before another, or to the end. */
        moveOption: method.mutation({
            title: t.context("action")`Move option`,
            permission: "write",
            input: schema.object({
                /** The option to move. */
                key: OptionKey,
                /** The option it goes before, or none for the end. */
                before: OptionKey.nullable(),
            }),
        }),
        /** Stop offering an option, keeping the values that hold it. */
        archiveOption: method.mutation({
            title: t.context("action")`Archive option`,
            permission: "write",
            input: schema.object({
                /** The option to archive. */
                key: OptionKey,
            }),
        }),
    }),
).implement({
    methods: {
        create: {
            handle: async (call, next) => {
                // refuse a type holding no properties or no more, at the home that knows the space's types
                if (!call.isPredicted) {
                    Property.requireCustomizable(call.type(call.input.of), call.input);
                    Property.requireRoom(await Property.count(call.input.of, call), call.input);
                }

                // refuse a field that does not replay
                Property.require(call.input.field, undefined);

                return next(call);
            },
        },
        addOption: {
            handle: async (call) => {
                // add the option under a key the call draws, the same in its prediction
                const { title, ...look } = call.input;
                const key = `o${await drawLetters(call)}`;
                const added = PropertyField.addOption(call.target.field, key, title);
                await call.update({ field: PropertyField.setOption(added, key, look) });

                return { key };
            },
        },
        setOption: {
            handle: (call) => {
                const { key, ...look } = call.input;

                return call.update({
                    field: PropertyField.setOption(call.target.field, key, look),
                });
            },
        },
        moveOption: {
            handle: (call) => {
                const { key, before } = call.input;

                return call.update({
                    field: PropertyField.moveOption(call.target.field, key, before),
                });
            },
        },
        archiveOption: {
            handle: (call) => {
                const { key } = call.input;

                return call.update({
                    field: PropertyField.archiveOption(call.target.field, key, call.now),
                });
            },
        },
        update: {
            handle: (call, next) => {
                // refuse a field that does not replay, and a changed builder
                if (call.input.field !== undefined) {
                    Property.require(call.input.field, call.target.field);
                }

                return next(call);
            },
        },
    },
});

/** Add a property to a type's objects in the space, named after its type. */
export const addProperty = defineAction({
    name: "property.add",
    title: t.context("action")`Add property`,
    icon: "plus",
    category: t.context("title")`Properties`,
    input: { type: PropertyType },
});

/** A property as its type's objects read it: its key, name, builder calls and archive time. */
export type Property = {
    readonly key: string;
    readonly name: string;
    readonly field: PropertyField;
    readonly archivedAt: number | null;
};

/** A property as a list returns it. */
const PropertyRow = schema.looseObject({
    key: PropertyKey,
    name: schema.string(),
    field: PropertyField,
    archivedAt: schema.number().nullable(),
});

/** The properties of a type's objects: their fields, defaults and checks. */
export const Property = {
    /** Draw the key of a property people add: a letter, then random letters, as `pK3x9aQ2`. */
    key(random: Random): string {
        return `p${letters(random)}`;
    },

    /** Name a new property after its type, numbered past the names other properties take. */
    name(type: PropertyType, taken: readonly string[], locale: Localization): string {
        // take the type's title, then count up past each name in use
        const title = locale.render(PROPERTY_TYPES[type.kind].title);
        const names = new Set(taken);
        let count = 1;
        while (names.has(count === 1 ? title : `${title} ${count}`)) {
            count += 1;
        }

        return count === 1 ? title : `${title} ${count}`;
    },

    /** Read the properties of a type in the call's space, archived ones too, or some keys alone. */
    async list(
        object: ObjectType,
        context: MethodCall,
        keys?: readonly string[],
    ): Promise<readonly Property[]> {
        // skip reading when no custom properties exist in this database
        if (
            context.execution.transaction.changes.writes([property.table]) === 0 &&
            (await context.execution.store.isTableEmpty(property.table, context.transaction))
        ) {
            return [];
        }
        const where = keys === undefined ? {} : { key: { in: [...keys] } };

        return await context
            .read(property)
            .findMany({ where: { of: object.typeReference, ...where }, archived: "include" });
    },

    /** Replay a property's builder calls into its field. */
    field(calls: PropertyField): Field {
        const replayed = ObjectTypePool.of([]).decode({ $field: calls });
        if (!Field.is(replayed)) {
            throw new TypeError("a property's builder calls replay into no field");
        }

        return replayed;
    },

    /** Read the labeled fields of properties as queries name them, as `properties.priority`. */
    fields(properties: readonly Property[]): Readonly<Record<string, Field>> {
        return Object.fromEntries(
            properties.map((each) => [
                `${NAME_PREFIX}${each.key}`,
                Property.field([...each.field, { builder: "labeled", arguments: [each.name] }]),
            ]),
        );
    },

    /** Read the rows of a list of properties as their fields, by their name in queries. */
    read(rows: readonly JsonObject[]): Readonly<Record<string, Field>> {
        return Property.fields(rows.map((row) => PropertyRow.parse(row)));
    },

    /** Read a property's key from its name in queries, as `priority` from `properties.priority`. */
    keyOf(name: string): string {
        if (!name.startsWith(NAME_PREFIX)) {
            throw new TypeError(`name '${name}' is invalid: it must start with '${NAME_PREFIX}'`);
        }

        return name.slice(NAME_PREFIX.length);
    },

    /** Read the values an object starts with: each active property's default. */
    defaults(properties: readonly Property[]): PropertyValues {
        return Object.fromEntries(
            properties.flatMap((each) => {
                const initial = Property.field(each.field).initial;

                return initial === undefined || each.archivedAt !== null
                    ? []
                    : [[each.key, schema.json().parse(initial.value)]];
            }),
        );
    },

    /** Require each value a change sets to fit its property, archived or not, null removing it. */
    check(properties: readonly Property[], change: PropertyValues): void {
        const issues = Object.entries(change).flatMap(([key, value]): SchemaIssue[] => {
            const path = ["properties", key];
            const found = properties.find((each) => each.key === key);

            // refuse a key no property defines
            if (found === undefined) {
                return [{ path, message: "no property defines it" }];
            }
            // refuse a value the property's field does not take
            else {
                return value === null ? [] : Property.field(found.field).issues(value, path);
            }
        });
        if (issues.length > 0) {
            throw refuseInput(change, issues);
        }
    },

    /** Read a created object's property values: its properties' defaults beneath those it sets. */
    async created(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<{ readonly properties: PropertyValues }> {
        // require the values it sets, where the server decides
        const properties = await Property.list(object, context);
        const given = PropertyValues.parse(values["properties"] ?? {});
        if (!context.isPredicted) {
            Property.check(properties, given);
        }

        return {
            properties: PropertyValues.parse(
                MergePatch.apply(Property.defaults(properties), given),
            ),
        };
    },

    /** Require the values an update patches to fit their properties, reading those alone. */
    async updated(object: ObjectType, change: unknown, context: MethodCall): Promise<void> {
        const values = PropertyValues.parse(change);
        const properties = await Property.list(object, context, Object.keys(values));

        Property.check(properties, values);
    },

    /** Count the properties a space defines for a type, archived too, up to the most it takes. */
    async count(of: ObjectTypeReference, context: MethodCall): Promise<number> {
        const defined = await context
            .read(property)
            .findMany({ where: { of }, archived: "include", limit: MAX_PROPERTIES });

        return defined.length;
    },

    /** Refuse another property of a type that has the most properties it takes. */
    requireRoom(defined: number, input: JsonObject): void {
        if (defined >= MAX_PROPERTIES) {
            throw refuseInput(input, [
                { path: ["of"], message: `a type with fewer than ${MAX_PROPERTIES} properties` },
            ]);
        }
    },

    /** Refuse a property of a type the space does not run, or one holding no properties. */
    requireCustomizable(type: ObjectType | undefined, input: JsonObject): void {
        if (type?.has(customizable) !== true) {
            const message =
                type === undefined
                    ? "a type the space runs"
                    : `a customizable type, not '${type.name}'`;
            throw refuseInput(input, [{ path: ["of"], message }]);
        }
    },

    /** Require builder calls that replay into a field, keeping an earlier field's builder. */
    require(calls: PropertyField, earlier: PropertyField | undefined): void {
        // require a scalar builder, then modifiers
        const [first, ...rest] = calls;
        const isScalar =
            first !== undefined &&
            PROPERTY_BUILDERS.has(first.builder) &&
            rest.every((call) => PROPERTY_MODIFIERS.has(call.builder));
        if (!isScalar) {
            const builders = [...PROPERTY_BUILDERS].join(", ");
            throw refuseInput(calls, [
                { path: ["field"], message: `a builder of ${builders}, then a default` },
            ]);
        }

        // replay the calls, refusing what the builders refuse
        let replayed: Field;
        try {
            replayed = Property.field(calls);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw refuseInput(calls, [{ path: ["field"], message }]);
        }

        // refuse a default the field does not take
        const initial = replayed.initial;
        const issues =
            initial === undefined ? [] : replayed.issues(initial.value, ["field", "default"]);
        if (issues.length > 0) {
            throw refuseInput(calls, issues);
        }

        // keep the builder, as stored values and queries hold its kind
        const [kept] = earlier ?? [];
        if (kept !== undefined && first.builder !== kept.builder) {
            throw refuseInput(calls, [
                { path: ["field", "0", "builder"], message: `stays '${kept.builder}'` },
            ]);
        }
    },
};

/** Draw the random letters of a key. */
function letters(random: Random): string {
    return Array.from(
        { length: KEY_LETTERS },
        () => KEY_ALPHABET[Random.int(random, KEY_ALPHABET.length)],
    ).join("");
}

/** A select's enum call: its option keys in order, each option's look, and the calls after it. */
class Select {
    /** The option keys, in the order people see them. */
    readonly keys: readonly string[];
    /** Each option's look, by key. */
    readonly choices: Readonly<Record<string, JsonObject>>;
    /** The calls after the enum call, such as a default. */
    readonly #rest: PropertyField;

    /** Take a select's options and its other calls. */
    constructor(
        keys: readonly string[],
        choices: Readonly<Record<string, JsonObject>>,
        rest: PropertyField,
    ) {
        this.keys = keys;
        this.choices = choices;
        this.#rest = rest;
    }

    /** Read a select out of a property's calls, refusing calls without an enum call first. */
    static of(calls: PropertyField): Select {
        // read the enum call first, then its keys and looks
        const [first, ...rest] = calls;
        const call = present(first?.builder === "enum" ? first : undefined, "a select's enum call");
        const [keys, choices] = SELECT_ARGUMENTS.parse(call.arguments);

        return new Select(keys, choices, rest);
    }

    /** Read an option's look, refusing a key the select does not have. */
    require(key: string): JsonObject {
        const choice = this.choices[key];
        if (choice === undefined) {
            throw refuseInput({ key }, [{ path: ["key"], message: "an option of the select" }]);
        }

        return choice;
    }

    /** Write the select back as calls with other options, keeping its other calls. */
    calls(keys: readonly string[], choices: Readonly<Record<string, JsonObject>>): PropertyField {
        return [{ builder: "enum", arguments: [[...keys], { ...choices }] }, ...this.#rest];
    }
}

/** Draw the random letters of a key from a call, the same in its prediction and at its home. */
async function drawLetters(call: MethodCall): Promise<string> {
    const drawn: string[] = [];
    for (let index = 0; index < KEY_LETTERS; index++) {
        const draw = await call.random();
        drawn.push(KEY_ALPHABET.charAt(Math.floor(draw * KEY_ALPHABET.length)));
    }

    return drawn.join("");
}
