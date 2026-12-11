import type { z } from "zod";
import { mapValues } from "../collection/record.ts";
import { JsonValue } from "./json.ts";
import { fromJsonSchema, type JsonSchema, toJsonSchema } from "./schema.ts";

/** The suffix of the name of a shared part's patch, beside the part. */
const PATCH = "Patch";

/** The prefix of a reference to a shared part. */
const DEFINITION_PREFIX = "#/$defs/";

/** JSON Merge Patch (RFC 7396): a change to a JSON value where objects merge and null removes. */
export type MergePatch<Value> = Value extends readonly unknown[]
    ? Value
    : Value extends object
      ? { readonly [Key in keyof Value]?: MergePatch<Value[Key]> | null }
      : Value;

/** JSON Merge Patch (RFC 7396): a change to a JSON value where objects merge and null removes. */
export const MergePatch = {
    /** Apply a patch to a value: objects merge key by key, null removes a key, others replace. */
    apply(target: JsonValue, patch: JsonValue): JsonValue {
        // replace with anything but an object
        if (!JsonValue.isObject(patch)) {
            return patch;
        }

        // merge each key into the target's object, or into an empty one
        const merged: Record<string, JsonValue> = Object.fromEntries(
            JsonValue.isObject(target) ? JsonValue.entries(target) : [],
        );
        for (const [key, value] of JsonValue.entries(patch)) {
            // remove a key set to null, and merge any other value into the key's
            if (value === null) {
                delete merged[key];
            } else {
                merged[key] = MergePatch.apply(merged[key] ?? null, value);
            }
        }

        return merged;
    },

    /** Build the patch that turns one value into another, refusing a null inside an object. */
    diff<Value extends JsonValue>(before: Value, after: Value): MergePatch<Value> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the patch of a value is shaped as MergePatch of its type
        return diffOf(before, after) as MergePatch<Value>;
    },

    /** Build the schema of an object's or a record's patches, none for a schema of other values. */
    schema(of: z.ZodType): z.ZodType<JsonValue> | undefined {
        // describe a patch of each shared part that patches merge into, beside the part
        const description = toJsonSchema(of);
        const definitions = description.$defs ?? {};
        const patches = Object.entries(definitions)
            .filter(([, part]) => isObjectSchema(part))
            .map(([name, part]): [string, JsonSchema] => [
                `${name}${PATCH}`,
                MergePatch.describe(part, definitions),
            ]);
        const $defs = { ...definitions, ...Object.fromEntries(patches) };

        return description.type === "object"
            ? fromJsonSchema({ ...MergePatch.describe(description, definitions), $defs })
            : undefined;
    },

    /**
     * Describe the patches of a value: each member of an object optional, null removing it.
     *
     * A union of objects patches as one object with the members of all, since patches merge.
     * A reference to a shared part that patches merge into refers to that part's patch.
     */
    describe(
        description: JsonSchema,
        definitions: Readonly<Record<string, JsonSchema>> = {},
    ): JsonSchema {
        // refer to the patch of a shared part that patches merge into
        const shared = definitionOf(description, definitions);
        if (shared !== undefined) {
            return isObjectSchema(shared) ? { $ref: `${description.$ref}${PATCH}` } : description;
        }
        // patch a union of objects as one object with the members of all
        else if (isObjectSchema(description) && description.anyOf !== undefined) {
            return MergePatch.describe(flattenUnion(description.anyOf), definitions);
        }
        // leave anything but an object, which a patch replaces whole
        else if (description.type !== "object") {
            return description;
        }

        // make each member optional, null removing it and an object patching it
        const { required: _required, properties, additionalProperties, ...rest } = description;
        const removable = (member: JsonSchema | boolean) =>
            MergePatch.removable(member, definitions);

        return {
            ...rest,
            ...(properties === undefined ? {} : { properties: mapValues(properties, removable) }),
            ...(additionalProperties === undefined
                ? {}
                : { additionalProperties: removable(additionalProperties) }),
        };
    },

    /** Describe a member's patch: null removing it, an object patching it. */
    removable(
        member: JsonSchema | boolean,
        definitions: Readonly<Record<string, JsonSchema>> = {},
    ): JsonSchema | boolean {
        return typeof member === "boolean"
            ? member
            : { anyOf: [MergePatch.describe(member, definitions), { type: "null" }] };
    },
};

/** Read the shared part a description refers to, none for a description of its own. */
function definitionOf(
    description: JsonSchema,
    definitions: Readonly<Record<string, JsonSchema>>,
): JsonSchema | undefined {
    const reference = description.$ref;

    return reference?.startsWith(DEFINITION_PREFIX) === true
        ? definitions[reference.slice(DEFINITION_PREFIX.length)]
        : undefined;
}

/** Report whether a description is of objects, which patches merge into, or a union of them. */
function isObjectSchema(description: JsonSchema): boolean {
    return (
        description.type === "object" ||
        (description.anyOf !== undefined &&
            description.anyOf.every((variant) => variant.type === "object"))
    );
}

/** Describe one object with the members of each object of a union. */
function flattenUnion(variants: readonly JsonSchema[]): JsonSchema {
    // gather each member's descriptions across the variants, true as any value and false as none
    const members = new Map<string, JsonSchema[]>();
    for (const variant of variants) {
        for (const [name, member] of Object.entries(variant.properties ?? {})) {
            const described = typeof member !== "boolean" ? member : member ? {} : { not: {} };
            members.set(name, [...(members.get(name) ?? []), described]);
        }
    }

    // take one description of a member of one variant, else any of them
    const properties = Object.fromEntries(
        [...members].map(([name, each]): [string, JsonSchema] => {
            const [only] = each;

            return [name, each.length === 1 && only !== undefined ? only : { anyOf: each }];
        }),
    );
    const isClosed = variants.every((variant) => variant.additionalProperties === false);

    return { type: "object", properties, ...(isClosed ? { additionalProperties: false } : {}) };
}

/** Build the patch that turns one JSON value into another. */
function diffOf(before: JsonValue, after: JsonValue): JsonValue {
    // replace anything but an object turning into an object
    if (!JsonValue.isObject(before) || !JsonValue.isObject(after)) {
        return after;
    }

    // remove the keys that go, and patch the keys that change
    const patch: Record<string, JsonValue> = {};
    for (const key of Object.keys(before)) {
        if (!(key in after)) {
            patch[key] = null;
        }
    }
    for (const [key, value] of JsonValue.entries(after)) {
        // refuse a null, which a patch reads as removing the key
        if (value === null) {
            throw new TypeError(`a merge patch cannot set '${key}' to null`);
        }
        const was = before[key];
        if (was === undefined) {
            patch[key] = value;
        } else if (JSON.stringify(was) !== JSON.stringify(value)) {
            patch[key] = diffOf(was, value);
        }
    }

    return patch;
}
