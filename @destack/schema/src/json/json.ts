import { json } from "../validate/json.ts";

/** Keys that need no JSON escaping: plain ASCII words, digits, underscores, dollars and hyphens. */
const PLAIN_KEY = /^[A-Za-z0-9_$-]+$/u;

/** A JSON value, as readers see it. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject;

/** A JSON object, each of its keys present or absent. */
export type JsonObject = { readonly [Key in string]?: JsonValue };

/** The most bytes of a UTF-16 code unit in UTF-8, beside one JSON escapes. */
const CHARACTER_BYTES = 3;

/** The most bytes of a number, by its shortest form that reads back (ECMA-262 6.1.6.1.20). */
const NUMBER_BYTES = 25;

/** The most bytes of a word such as false, or of the marks around a value or a name. */
const MARK_BYTES = 6;

/** Tell JSON values apart, and read values in their JSON form. */
export const JsonValue = {
    /** Report whether a JSON value is an object, neither an array nor a scalar. */
    isObject(value: JsonValue): value is JsonObject {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    },

    /** Report whether a value holds nothing: none, an empty text or an empty list. */
    isEmpty(value: JsonValue | undefined): boolean {
        return (
            value === undefined ||
            value === null ||
            value === "" ||
            (Array.isArray(value) && value.length === 0)
        );
    },

    /** Report whether a JSON value is an array. */
    isArray(value: JsonValue): value is readonly JsonValue[] {
        return Array.isArray(value);
    },

    /**
     * Count the bytes of a value's JSON text by its lengths alone, without writing it.
     *
     * The text has at most as many, but for escaped characters, which have twice the count.
     */
    bytes(value: unknown): number {
        // count a scalar as the longest of its kind
        if (typeof value === "string") {
            return MARK_BYTES + value.length * CHARACTER_BYTES;
        } else if (typeof value === "number") {
            return MARK_BYTES + NUMBER_BYTES;
        } else if (typeof value !== "object" || value === null) {
            return MARK_BYTES;
        }

        // count each member with its name
        let bytes = MARK_BYTES;
        for (const [name, member] of Object.entries(value)) {
            bytes += MARK_BYTES + name.length * CHARACTER_BYTES + JsonValue.bytes(member);
        }

        return bytes;
    },

    /** Report whether two JSON values are structurally equal, ignoring undefined object fields. */
    equals(left: unknown, right: unknown): boolean {
        // match identical scalars and shared references
        if (left === right) {
            return true;
        }
        if (
            left === null ||
            right === null ||
            typeof left !== "object" ||
            typeof right !== "object"
        ) {
            return false;
        }

        // compare arrays element by element
        if (Array.isArray(left)) {
            if (!Array.isArray(right) || left.length !== right.length) {
                return false;
            }
            for (let index = 0; index < left.length; index += 1) {
                if (!JsonValue.equals(left[index], right[index])) {
                    return false;
                }
            }

            return true;
        }
        if (Array.isArray(right)) {
            return false;
        }

        // compare defined plain-object fields without allocating
        if (!isPlain(left) || !isPlain(right)) {
            return false;
        }
        let leftCount = 0;
        for (const key in left) {
            if (Object.hasOwn(left, key) && left[key] !== undefined) {
                leftCount += 1;
                if (!Object.hasOwn(right, key) || !JsonValue.equals(left[key], right[key])) {
                    return false;
                }
            }
        }
        let rightCount = 0;
        for (const key in right) {
            if (Object.hasOwn(right, key) && right[key] !== undefined) {
                rightCount += 1;
            }
        }

        return leftCount === rightCount;
    },

    /** List a JSON object's present fields with their values. */
    entries(object: JsonObject): [string, JsonValue][] {
        return Object.entries(object).flatMap(([key, value]) =>
            value === undefined ? [] : [[key, value]],
        );
    },

    /** List a JSON object's present values. */
    values(object: JsonObject): JsonValue[] {
        return Object.values(object).filter((value) => value !== undefined);
    },

    /** Read an unknown value as a JSON object, refusing any other value. */
    object(value: unknown): JsonObject {
        const parsed = json().parse(value);
        if (!JsonValue.isObject(parsed)) {
            throw new TypeError("value is not a JSON object");
        }

        return parsed;
    },

    /** Read a value in its JSON form, as `JSON.stringify` writes it. */
    of(value: unknown): JsonValue {
        const text = JSON.stringify(value);
        if (text === undefined) {
            throw new TypeError("value cannot be converted to JSON");
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- JSON text parses to a JSON value
        return JSON.parse(text) as JsonValue;
    },

    /** Parse JSON text, absent for invalid JSON, such as an untrusted header a schema refuses. */
    parse(text: string): unknown {
        try {
            return JSON.parse(text);
        } catch (error) {
            if (error instanceof SyntaxError) {
                return undefined;
            }
            throw error;
        }
    },
};

/** Serialize JSON with object keys sorted by UTF-16 code units, omitting undefined fields. */
export function canonicalize(value: unknown, texts?: WeakMap<object, string>): string {
    // write null directly
    if (value === null) {
        return "null";
    }
    // write booleans directly
    else if (typeof value === "boolean") {
        return value ? "true" : "false";
    }
    // write finite numbers directly
    else if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }
    // escape strings with JSON.stringify
    else if (typeof value === "string") {
        return JSON.stringify(value);
    }

    // reuse the text of an array or object written before
    const known = typeof value === "object" ? texts?.get(value) : undefined;
    if (known !== undefined) {
        return known;
    }

    // write arrays element by element
    let text = "";
    if (Array.isArray(value)) {
        for (const item of value) {
            text += text === "" ? canonicalize(item, texts) : `,${canonicalize(item, texts)}`;
        }
        text = `[${text}]`;
    }
    // reject values JSON cannot represent
    else if (typeof value !== "object" || !isPlain(value)) {
        throw new TypeError(`value is not JSON: '${describe(value)}'`);
    }
    // write the defined fields sorted by key in place
    else {
        const keys = Object.keys(value);
        if (keys.length > 1) {
            keys.sort();
        }
        for (const key of keys) {
            const field = value[key];
            if (field !== undefined) {
                const encodedKey = PLAIN_KEY.test(key) ? `"${key}"` : JSON.stringify(key);
                const written = canonicalize(field, texts);
                text += `${text === "" ? "" : ","}${encodedKey}:${written}`;
            }
        }
        text = `{${text}}`;
    }

    // remember the text for the next reader
    texts?.set(value, text);

    return text;
}

/** Describe a value that is not JSON for an error message. */
function describe(value: unknown): string {
    return typeof value === "object" ? (value?.constructor?.name ?? "object") : typeof value;
}

/** Report whether an object is a plain record, made by a literal or without a prototype. */
function isPlain(value: object): value is Readonly<Record<string, unknown>> {
    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
}
