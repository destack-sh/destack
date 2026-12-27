import * as z from "zod";
import { mapValues } from "../collection/record.ts";
import { present } from "../presence/presence.ts";
import { JsonValue } from "./json.ts";

/** The patch of each schema a build reached, which recursive schemas return to. */
type Patches = Map<z.core.$ZodType, z.ZodType>;

/** A schema whose values a patch merges into. */
type Merged = z.core.$ZodObject | z.core.$ZodRecord;

/** Whether a type is a union of several. */
type IsUnion<Union, Whole = Union> = Union extends unknown
    ? [Whole] extends [Union]
        ? false
        : true
    : never;

/**
 * JSON Merge Patch (RFC 7396): a change to a JSON value.
 *
 * Objects and records merge, null removes a key, and any other value replaces, a union's included.
 */
export type MergePatch<Value> =
    true extends IsUnion<Value>
        ? Value
        : Value extends readonly unknown[]
          ? Value
          : Value extends object
            ? { readonly [Key in keyof Value]?: MergePatch<Exclude<Value[Key], undefined>> | null }
            : Value;

/** JSON Merge Patch (RFC 7396): a change to a JSON value, merged as the value's schema says. */
export const MergePatch = {
    /** Apply a patch to a value of a schema, replacing each value that is no object or record. */
    apply(of: z.ZodType, target: JsonValue, patch: JsonValue): JsonValue {
        return applyTo(of, target, patch);
    },

    /** Build the patch that turns one value into another, refusing a null in a merged object. */
    diff<Value>(
        of: z.ZodType<Value>,
        before: Value & JsonValue,
        after: Value & JsonValue,
    ): MergePatch<Value> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the patch of a value is shaped as MergePatch of its type
        return diffOf(of, before, after) as MergePatch<Value>;
    },

    /** Build the schema of a schema's patches, none for values a patch replaces whole. */
    schema(of: z.ZodType): z.ZodType<JsonValue> | undefined {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the patch of a JSON field's schema takes JSON
        return patchOf(of, new Map()) as z.ZodType<JsonValue> | undefined;
    },
};

/** Build the schema of a value's patches, none for a value a patch replaces whole. */
function patchOf(definition: z.core.$ZodType, patches: Patches): z.ZodType | undefined {
    // reuse the patch of a schema reached before, and leave a value a patch replaces whole
    const target = resolved(definition);
    const reused = patches.get(target);
    if (reused !== undefined) {
        return reused;
    } else if (!isMerged(target)) {
        return undefined;
    }

    // refer to the patch lazily before building it, as recursive schemas return to it
    let patch: z.ZodType | undefined;
    patches.set(
        target,
        z.lazy(() => present(patch, "a recursive schema's patch")),
    );

    // patch a record's values, or an object's members, closed where the object is
    if (target instanceof z.core.$ZodRecord) {
        const { keyType, valueType } = target._zod.def;
        patch = z.partialRecord(keyType, member(valueType, patches));
    } else {
        const { shape, catchall } = target._zod.def;
        const members = mapValues(shape, (each: z.core.$ZodType) =>
            member(each, patches).exactOptional(),
        );
        patch =
            catchall === undefined
                ? z.object(members)
                : catchall instanceof z.core.$ZodNever
                  ? z.strictObject(members)
                  : z.object(members).catchall(member(catchall, patches));
    }

    return patch;
}

/** Build the patch of an object's or a record's member: null to remove it, else its value's. */
function member(definition: z.core.$ZodType, patches: Patches): z.ZodUnion {
    const value = unwrapped(definition);

    return z.union([patchOf(value, patches) ?? value, z.null()]);
}

/** Read the schema of an object's or a record's member, none for an unknown one. */
function memberOf(definition: Merged, key: string): z.core.$ZodType | undefined {
    const { def } = definition._zod;

    return def.type === "record" ? def.valueType : (def.shape[key] ?? def.catchall);
}

/** Apply a patch to a value of a schema, absent for a value no schema describes. */
function applyTo(
    definition: z.core.$ZodType | undefined,
    target: JsonValue,
    patch: JsonValue,
): JsonValue {
    // replace a value that is one, and anything by other than an object
    const merged = definition === undefined ? undefined : resolved(unwrapped(definition));
    if (merged === undefined || !isMerged(merged) || !JsonValue.isObject(patch)) {
        return patch;
    }

    // merge each key into the target's object, or into an empty one
    const values: Record<string, JsonValue> = Object.fromEntries(
        JsonValue.isObject(target) ? JsonValue.entries(target) : [],
    );
    for (const [key, value] of JsonValue.entries(patch)) {
        // remove a key set to null, and merge any other value into the key's
        if (value === null) {
            delete values[key];
        } else {
            values[key] = applyTo(memberOf(merged, key), values[key] ?? null, value);
        }
    }

    return values;
}

/** Read the schema a lazy schema builds. */
function resolved(definition: z.core.$ZodType): z.core.$ZodType {
    return definition instanceof z.core.$ZodLazy ? resolved(definition._zod.innerType) : definition;
}

/** Read a member's schema without the optional or default that a patch leaves out. */
function unwrapped(definition: z.core.$ZodType): z.core.$ZodType {
    return definition instanceof z.core.$ZodOptional ||
        definition instanceof z.core.$ZodDefault ||
        definition instanceof z.core.$ZodPrefault
        ? unwrapped(definition._zod.def.innerType)
        : definition;
}

/** Report whether patches merge into a schema's values: objects and records, except atomic ones. */
function isMerged(definition: z.core.$ZodType): definition is Merged {
    return (
        (definition instanceof z.core.$ZodObject || definition instanceof z.core.$ZodRecord) &&
        z.globalRegistry.get(definition)?.["atomic"] !== true
    );
}

/** Build the patch that turns one value of a schema into another. */
function diffOf(
    definition: z.core.$ZodType | undefined,
    before: JsonValue,
    after: JsonValue,
): JsonValue {
    // replace a value that is one, and anything by other than an object
    const merged = definition === undefined ? undefined : resolved(unwrapped(definition));
    if (merged === undefined || !isMerged(merged) || !JsonValue.isObject(after)) {
        return after;
    }

    // remove the keys that go, and patch the keys that change
    const patch: Record<string, JsonValue> = {};
    const was = JsonValue.isObject(before) ? before : {};
    for (const [key] of JsonValue.entries(was)) {
        if (after[key] === undefined) {
            patch[key] = null;
        }
    }
    for (const [key, value] of JsonValue.entries(after)) {
        // refuse a null, which a patch reads as removing the key
        if (value === null) {
            throw new TypeError(`a merge patch cannot set '${key}' to null`);
        }
        const old = was[key];
        if (old === undefined || !JsonValue.equals(old, value)) {
            patch[key] = diffOf(memberOf(merged, key), old ?? null, value);
        }
    }

    return patch;
}
