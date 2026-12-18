import { principal, through } from "@destack/access";
import { Random } from "@destack/environment";
import type { ObjectTypeReference } from "@destack/sync";
import { argument, plural, t } from "@destack/locale";
import {
    type JsonObject,
    JsonValue,
    MergePatch,
    present,
    schema,
    toJsonSchema,
    Url,
} from "@destack/schema";
import type { SchemaIssue } from "@orpc/contract";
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
]);

/** The letters a key draws after its leading letter: `p` for a property, `o` for an option. */
const KEY_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** The random letters of a key: 62^8 keys, so 500 properties collide at odds near 6e-10. */
const KEY_LETTERS = 8;

/** The prefix of a property's name in queries, as `properties.priority`. */
const NAME_PREFIX = "properties.";

/** The most properties a space defines for a type, archived ones too, as 500-field tables allow. */
const MAX_PROPERTIES = 500;

/** The arguments of a select's enum call: its option keys, then each option's title by key. */
const SELECT_ARGUMENTS = schema.tuple([
    schema.array(schema.string()),
    schema.record(schema.string(), schema.json()),
]);

/** The field modifiers a property calls: the value new objects start with. */
const PROPERTY_MODIFIERS: ReadonlySet<string> = new Set(["default"]);

/** A property's field as builder calls. */
const PropertyFieldSchema = schema
    .array(schema.object({ builder: schema.string(), arguments: schema.array(schema.json()) }))
    .min(1)
    .max(1 + PROPERTY_MODIFIERS.size);

/** A property's field as builder calls, such as `[{ builder: "boolean", arguments: [] }]`. */
export const PropertyField = Object.assign(PropertyFieldSchema, {
    /** Build the field of a property type, a select's option under a random key. */
    of(type: PropertyType, random: Random): PropertyField {
        // take a web address by its named schema, so its values draw as links
        if (type.kind === "url") {
            const described = JsonValue.object(toJsonSchema(Url, OBJECT_SCHEMAS));

            return [{ builder: "string", arguments: [{ $schema: described }] }];
        }
        // key the first option apart from its title, so renaming it keeps its values
        else if (type.kind === "select") {
            const key = `o${letters(random)}`;

            return [{ builder: "enum", arguments: [[key], { [key]: { title: type.option } }] }];
        }
        // take a scalar by its builder
        else {
            return [{ builder: type.kind, arguments: [] }];
        }
    },

    /** Add an option to a select's field under a random key, keeping its other calls. */
    addOption(calls: PropertyField, title: string, random: Random): PropertyField {
        // read the select's keys and choices
        const [first, ...rest] = calls;
        const select = present(
            first?.builder === "enum" ? first : undefined,
            "a select's enum call",
        );
        const [keys, choices] = SELECT_ARGUMENTS.parse(select.arguments);

        // append the option, keyed apart from its title
        const key = `o${letters(random)}`;
        const added = {
            builder: "enum",
            arguments: [[...keys, key], { ...choices, [key]: { title } }],
        };

        return [added, ...rest];
    },
});
/** A property's field as builder calls, such as `[{ builder: "boolean", arguments: [] }]`. */
export type PropertyField = schema.Infer<typeof PropertyFieldSchema>;

/** The types of property people add, a select with its first option. */
const PROPERTY_TYPES = {
    string: { title: t.context("option")`Text`, members: {} },
    number: { title: t.context("option")`Number`, members: {} },
    boolean: { title: t.context("option")`Checkbox`, members: {} },
    date: { title: t.context("option")`Date`, members: {} },
    url: { title: t.context("option")`URL`, members: {} },
    select: {
        title: t.context("option")`Select`,
        members: {
            option: field.string(schema.string().min(1)).labeled(t.context("label")`first option`),
        },
    },
} as const;

/** The type of property people add, a select with its first option. */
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

/** A property as its type's objects read it: its key, name, builder calls and archive time. */
export type Property = {
    readonly key: string;
    readonly name: string;
    readonly field: PropertyField;
    readonly archivedAt: number | null;
};

/** The properties of a type's objects: their fields, defaults and checks. */
export const Property = {
    /** Draw the key of a property people add: a letter, then random letters, as `pK3x9aQ2`. */
    key(random: Random): string {
        return `p${letters(random)}`;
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
