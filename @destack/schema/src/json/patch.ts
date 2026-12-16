import * as z from "zod";
import { mapValues } from "../collection/record.ts";
import { present } from "../presence/presence.ts";
import { JsonValue } from "./json.ts";

/** The patch of each schema a build reached, which recursive schemas return to. */
type Patches = Map<z.core.$ZodType, z.ZodType>;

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

    // patch a record's values, a union's objects as one object, or an object's members
    if (target instanceof z.core.$ZodRecord) {
        const { keyType, valueType } = target._zod.def;
        patch = z.partialRecord(keyType, member(valueType, patches).unwrap());
    } else if (target instanceof z.core.$ZodUnion) {
        patch = objectPatch(target._zod.def.options.map(resolved), patches);
    } else {
        patch = objectPatch([target], patches);
    }

    return patch;
}

/** Build the patch of one object with the members of each object, closed if each is. */
function objectPatch(objects: readonly z.core.$ZodType[], patches: Patches): z.ZodType {
    // gather each member's schemas across the objects
    const members = new Map<string, z.core.$ZodType[]>();
    for (const object of objects) {
        const { shape } = objectOf(object)._zod.def;
        for (const [name, each] of Object.entries<z.core.$ZodType>(shape)) {
            members.set(name, [...(members.get(name) ?? []), each]);
        }
    }

    // take a member of one object, else any of its schemas
    const shape = mapValues(Object.fromEntries(members), (each: z.core.$ZodType[]) => {
        const [only] = each;
        const schema =
            each.length === 1 && only !== undefined ? only : z.union(each.map(unwrapped));

        return member(schema, patches);
    });
    // close it where each object is, and take other members where an object does
    const catchalls = objects.map((object) => objectOf(object)._zod.def.catchall);
    const isClosed = catchalls.every((catchall) => catchall instanceof z.core.$ZodNever);
    const open = catchalls.find(
        (catchall) => catchall !== undefined && !(catchall instanceof z.core.$ZodNever),
    );

    return isClosed
        ? z.strictObject(shape)
        : open === undefined
          ? z.object(shape)
          : z.object(shape).catchall(member(open, patches).unwrap());
}

/** Build a member's patch: absent to leave it, null to remove it, its patch or a whole value. */
function member(definition: z.core.$ZodType, patches: Patches): z.ZodExactOptional<z.ZodType> {
    // patch an object member, and replace any other whole
    const inner = unwrapped(definition);
    const value = patchOf(inner, patches) ?? inner;

    return z.union([value, z.null()]).exactOptional();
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

/** Report whether patches merge into a schema's values: objects, records, plain object unions. */
function isMerged(definition: z.core.$ZodType): boolean {
    // replace an atomic value whole
    if (z.globalRegistry.get(definition)?.["atomic"] === true) {
        return false;
    }

    return (
        definition instanceof z.core.$ZodObject ||
        definition instanceof z.core.$ZodRecord ||
        (definition instanceof z.core.$ZodUnion &&
            !(definition instanceof z.core.$ZodDiscriminatedUnion) &&
            definition._zod.def.options.every(
                (option) => resolved(option) instanceof z.core.$ZodObject,
            ))
    );
}

/** Read a schema as an object, which a merged union's options all are. */
function objectOf(definition: z.core.$ZodType): z.core.$ZodObject {
    if (!(definition instanceof z.core.$ZodObject)) {
        throw new TypeError("a merged union's option is not an object");
    }

    return definition;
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
