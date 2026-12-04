import type { z } from "zod";
import { mapValues } from "../collection/record.ts";
import { JsonValue } from "./json.ts";
import { fromJsonSchema, type JsonSchema, toJsonSchema } from "./schema.ts";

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

    /** Build the schema of an object's or a record's patches, none for a schema of other values. */
    schema(of: z.ZodType): z.ZodType<JsonValue> | undefined {
        const description = toJsonSchema(of);

        return description.type === "object"
            ? fromJsonSchema(MergePatch.describe(description))
            : undefined;
    },

    /** Describe the patches of an object or a record: each member optional, null removing it. */
    describe(description: JsonSchema): JsonSchema {
        // leave a description of anything but an object, which a patch replaces whole
        if (description.type !== "object") {
            return description;
        }

        // make each member optional, null removing it and an object patching it
        const { required: _required, properties, additionalProperties, ...rest } = description;

        return {
            ...rest,
            ...(properties === undefined
                ? {}
                : { properties: mapValues(properties, (member) => MergePatch.removable(member)) }),
            ...(additionalProperties === undefined
                ? {}
                : { additionalProperties: MergePatch.removable(additionalProperties) }),
        };
    },

    /** Describe a member's patch: null removing it, an object patching it. */
    removable(member: JsonSchema | boolean): JsonSchema | boolean {
        return typeof member === "boolean"
            ? member
            : { anyOf: [MergePatch.describe(member), { type: "null" }] };
    },
};
