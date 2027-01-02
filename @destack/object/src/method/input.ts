import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import type { Field, MemberValue } from "../field/field.ts";

/** An input's object of fields, each parsing to a JSON value. */
export type InputObject = schema.Object<{ readonly [Name in string]: schema.Schema<JsonValue> }>;

/** A method's complete input: an object of fields, or one for each variant it takes. */
export type InputSchema = InputObject | schema.Union<readonly InputObject[]>;

/** A method's input as fields, each labeled for the people giving it. */
export type InputFields = Readonly<Record<string, Field>>;

/** The schema of an input given as a schema or as fields. */
export type InputOf<Input> = Input extends InputSchema
    ? Input
    : schema.Object<{ readonly [Name in keyof Input]: FieldSchema<Input[Name]> }>;

/** The schema of a field's value as an input: null where nullable, and absent where optional. */
type FieldSchema<Member> =
    Member extends Field<infer Configuration>
        ? Configuration["required"] extends true
            ? schema.Schema<Exclude<MemberValue<Member, "insert">, undefined>>
            : Configuration["nullable"] extends true
              ? schema.Schema<NonNullable<MemberValue<Member, "insert">> | null>
              : schema.ExactOptional<
                    schema.Schema<NonNullable<MemberValue<Member, "insert">> | null>
                >
        : never;

/** What every method input answers. */
export const InputSchema = {
    /** Read the schema of an input given as a schema or as fields. */
    of(input: InputSchema | InputFields): InputSchema {
        // take a schema as it is
        if (input instanceof schema.Object || input instanceof schema.Union) {
            return input;
        }

        // read each field's value schema
        const shape = Object.fromEntries(
            Object.entries(input).map(([name, field]) => [name, valueSchema(field)]),
        );

        return schema.object(shape);
    },

    /** Read the fields of an input given as fields, none for a schema. */
    fieldsOf(input: InputSchema | InputFields): InputFields {
        return input instanceof schema.Object || input instanceof schema.Union ? {} : input;
    },

    /** Read the fields an object schema declares, absent for another schema. */
    shape(input: unknown): Readonly<Record<string, unknown>> | undefined {
        return input instanceof schema.Object ? input.shape : undefined;
    },

    /** Take the fields of a value that an object schema declares, all for another schema. */
    take(input: unknown, value: JsonObject): JsonObject {
        const shape = InputSchema.shape(input);

        return shape === undefined
            ? value
            : Object.fromEntries(Object.entries(value).filter(([field]) => field in shape));
    },

    /** Read every field an input takes, each variant's included. */
    fields(input: InputSchema): InputObject {
        // take an object as it is
        if (input instanceof schema.Object) {
            return input;
        }

        // take each variant's fields, optional where another variant lacks them
        const fields = new Map<string, schema.Schema<JsonValue>>();
        for (const option of input.options) {
            for (const [name, field] of Object.entries(option.shape)) {
                const isShared = input.options.every((each) => name in each.shape);
                fields.set(
                    name,
                    isShared || schema.isOptional(field) ? field : field.exactOptional(),
                );
            }
        }

        // take the field that tells the variants apart as any variant's
        const discriminator = discriminatorOf(input);
        const tags = input.options.flatMap((option) => {
            const tag = discriminator === undefined ? undefined : option.shape[discriminator];

            return tag === undefined ? [] : [tag];
        });

        return schema.object({
            ...Object.fromEntries(fields),
            ...(discriminator === undefined ? {} : { [discriminator]: schema.union(tags) }),
        });
    },

    /** Change the object of an input, or each variant's. */
    map(input: InputSchema, change: (object: InputObject) => InputObject): InputSchema {
        // change an object itself
        if (input instanceof schema.Object) {
            return change(input);
        }

        // change each variant, told apart by the same field
        const discriminator = discriminatorOf(input);
        const variants = input.options.map(change);

        return discriminator === undefined
            ? schema.union(variants)
            : InputSchema.union(discriminator, variants);
    },

    /** Join one object per variant into a union told apart by a field, refusing no variant. */
    union(field: string, variants: readonly InputObject[]): InputSchema {
        const [first, ...others] = variants;
        if (first === undefined) {
            throw new TypeError(`a union by '${field}' has no variant`);
        }

        return schema.discriminatedUnion(field, [first, ...others]);
    },
};

/** Read the field that tells an input's variants apart, absent where each has fields of its own. */
function discriminatorOf(input: schema.Union<readonly InputObject[]>): string | undefined {
    return input instanceof schema.DiscriminatedUnion ? input.def.discriminator : undefined;
}

/** Read the schema of a field's value as an input. */
function valueSchema({ json, required, isNullable }: Field): schema.Schema<JsonValue> {
    // require a value
    if (required) {
        return json;
    }
    // require a value or null
    else if (isNullable) {
        return json.nullable();
    }
    // take null and absence
    else {
        return json.nullable().exactOptional();
    }
}
