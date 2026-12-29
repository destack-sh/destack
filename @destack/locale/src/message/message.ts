import * as definition from "@destack/package";
import { type JsonValue, schema } from "@destack/schema";

/** An argument's name: a camel case MessageFormat 2 variable name. */
const ARGUMENT_NAME = /^[a-z][a-zA-Z0-9]*$/u;

/** A variable in a message's source, such as `{$actor}`. */
const VARIABLE = /\{\$([a-z][a-zA-Z0-9]*)/gu;

/** The names of the positional placeholders a template's values take. */
const POSITIONAL_NAME = /^p[0-9]+$/u;

/** The plural categories CLDR defines, `other` always required. */
type PluralForms = Partial<Record<"zero" | "one" | "two" | "few" | "many", string>> & {
    /** The form for every other count. */
    readonly other: string;
};

/** The cases of a selection, `other` always required. */
type SelectCases = Readonly<Record<string, string>> & {
    /** The case for every other value. */
    readonly other: string;
};

/** The key of the argument names a message's readers supply, a type alone. */
declare const ARGUMENTS: unique symbol;

/** A localizable message: its identifier, MessageFormat 2 source and the JSON values it formats. */
export type Message<Names extends string = string> = definition.Message & {
    /** The names of the arguments its readers supply when rendering it. */
    readonly [ARGUMENTS]?: Names;
};

/** A value a message's reader supplies by name when rendering it, such as a payload's field. */
export interface Argument<Name extends string = string> {
    /** The kind of interpolation. */
    readonly kind: "argument";
    /** The variable the value fills. */
    readonly name: Name;
}

/** A part of a message whose text varies with a value: a plural count or a selected case. */
export interface Variant<Value = number | string | Argument> {
    /** How the value selects the text. */
    readonly kind: "plural" | "select";
    /** The selecting value. */
    readonly value: Value;
    /** The text of each category or case, `#` standing for the value in a plural. */
    readonly forms: Readonly<Record<string, string>>;
}

/** The names of the arguments a template's interpolation leaves to the message's readers. */
type ArgumentName<Part> =
    Part extends Argument<infer Name>
        ? Name
        : Part extends Variant<Argument<infer Name>>
          ? Name
          : never;

/** A template tag writing messages, typed by the arguments their readers supply. */
export type MessageTag = <const Parts extends readonly unknown[]>(
    strings: TemplateStringsArray,
    ...parts: Parts
) => Message<ArgumentName<Parts[number]>>;

/** Leave a value to the message's reader, who supplies it by name when rendering the message. */
export function argument<Name extends string>(name: Name): Argument<Name> {
    // refuse a name that is no variable name, or one the positional placeholders take
    if (!ARGUMENT_NAME.test(name) || POSITIONAL_NAME.test(name)) {
        throw new TypeError(
            `message argument '${name}' must be a camel case name and not a positional name`,
        );
    }

    return { kind: "argument", name };
}

/** Vary a message's text with a count by its CLDR plural category, `#` standing for the count. */
export function plural<Value extends number | Argument>(
    value: Value,
    forms: PluralForms,
): Variant<Value> {
    return { kind: "plural", value, forms };
}

/** Vary a message's text with a value, `other` covering every unlisted one. */
export function select<Value extends string | Argument>(
    value: Value,
    cases: SelectCases,
): Variant<Value> {
    return { kind: "select", value, forms: cases };
}

/** Write a localizable message from a template, with interpolations as placeholders or variants. */
export const t = Object.assign(
    <const Parts extends readonly unknown[]>(
        strings: TemplateStringsArray,
        ...parts: Parts
    ): Message<ArgumentName<Parts[number]>> =>
        // refuse a template the module transform did not stamp
        Message.of(strings, parts, "", definition.ModuleMetadata.require(undefined, "t")),
    {
        /** Build the template tag writing a module's messages, as the module transform calls it. */
        withModule(module: definition.ModuleMetadata): MessageTag {
            return (strings, ...parts) => Message.of(strings, parts, "", module);
        },

        /** Build a template tag writing a module's messages in a context, with a note. */
        context(
            context: MessageContext,
            options?: MessageOptions,
            module?: definition.ModuleMetadata,
        ): MessageTag {
            // refuse a context the module transform did not stamp
            const stamped = definition.ModuleMetadata.require(module, "t.context");

            return (strings, ...parts) => Message.of(strings, parts, context, stamped);
        },
    },
);

/** Write text the build never extracts and no catalog translates, such as a brand or a code. */
export function verbatim(strings: TemplateStringsArray, ...parts: readonly unknown[]): string {
    return String.raw({ raw: strings }, ...parts);
}

/** A shared UTF-8 encoder for message identification. */
const ENCODER = new TextEncoder();

/** Cached 64-bit FNV-1a identifiers keyed by `${context}\0${source}`. */
const IDENTIFIED = new Map<string, string>();

/** The messages a package writes, on a copy of the package's shape so it stays as it is. */
export const Message = Object.assign(definition.Message.extend({}), {
    /** Build a message of a module's package from a template's text and interpolations. */
    of(
        strings: readonly string[],
        parts: readonly unknown[],
        context: string,
        module: definition.ModuleMetadata,
    ): definition.Message {
        const { source, values } = Message.template(strings, parts);
        const id = Message.identify(source, context);

        return { package: module.package.id, id, source, values };
    },

    /** Report whether the text of a message varies with a value other than a count. */
    selects({ source }: definition.Message, name: string): boolean {
        return source.includes(`.input {$${name} :string}`);
    },

    /** List the arguments a message leaves to its readers. */
    arguments({ source, values }: definition.Message): readonly string[] {
        const names = [...source.matchAll(VARIABLE)].flatMap(([, name]) => name ?? []);

        return [...new Set(names)].filter((name) => !Object.hasOwn(values ?? {}, name));
    },

    /** Write a template's text and interpolations as a message's source and values. */
    template(
        strings: readonly string[],
        parts: readonly unknown[],
    ): Pick<definition.Message, "source" | "values"> {
        // name each interpolation: an argument by its own name, any other value by its position
        const values: Record<string, JsonValue> = {};
        const selectors: { readonly name: string; readonly variant: Variant }[] = [];
        const pieces: (string | { readonly name: string; readonly variant?: Variant })[] = [];
        for (const [index, text] of strings.entries()) {
            pieces.push(text);
            if (index < parts.length) {
                const part = parts[index];
                const value = isVariant(part) ? part.value : part;
                const name = isArgument(value) ? value.name : `p${index}`;
                if (!isArgument(value)) {
                    values[name] = jsonOf(name, value);
                }

                // place the variable, selecting by a variant's value
                pieces.push(isVariant(part) ? { name, variant: part } : { name });
                if (isVariant(part)) {
                    selectors.push({ name, variant: part });
                }
            }
        }

        // write the MessageFormat 2 source, one variant per combination of selector keys
        const source = selectors.length === 0 ? pattern(pieces, {}) : matcher(pieces, selectors);

        return { source, values };
    },

    /** Identify a message by its source and context: a 64-bit FNV-1a hash in base 36. */
    identify(source: string, context: string): string {
        // reuse the cached identifier when this context and source were hashed before
        const key = `${context}\u0000${source}`;
        const cached = IDENTIFIED.get(key);
        if (cached !== undefined) {
            return cached;
        }

        // compute 64-bit FNV-1a in two 32-bit halves
        let low = 0x84222325;
        let high = 0xcbf29ce4;
        const mix = (byte: number): void => {
            // fold one byte into the 64-bit FNV-1a state
            low = (low ^ byte) >>> 0;
            const product = low * 0x1b3;
            const carry = Math.floor(product / 0x100000000);
            high = (Math.imul(high, 0x1b3) + Math.imul(low, 0x100) + carry) >>> 0;
            low = product >>> 0;
        };

        // hash ASCII code units directly and fall back to UTF-8 encoding for non-ASCII strings
        let isAscii = true;
        for (let index = 0; index < key.length; index += 1) {
            const code = key.charCodeAt(index);
            if (code >= 0x80) {
                isAscii = false;
                break;
            }
            mix(code);
        }
        if (!isAscii) {
            low = 0x84222325;
            high = 0xcbf29ce4;
            for (const byte of ENCODER.encode(key)) {
                mix(byte);
            }
        }
        const id = ((BigInt(high) << 32n) | BigInt(low)).toString(36);
        IDENTIFIED.set(key, id);

        return id;
    },
});

/** What a short message is where it shows: an action, a label, an option or a title. */
export const MESSAGE_CONTEXTS = ["action", "label", "option", "title"] as const;

/** What a short message is where it shows, which tells its translators the word to choose. */
export type MessageContext = (typeof MESSAGE_CONTEXTS)[number];

/** What a message's writer tells its translators beyond its context. */
export interface MessageOptions {
    /** A sentence for translators, which the check copies into catalogs and no id reads. */
    readonly note?: string;
}

/** Require a message value to be JSON, which the message travels as. */
function jsonOf(name: string, value: unknown): JsonValue {
    const parsed = schema.json().safeParse(value);
    if (!parsed.success) {
        throw new TypeError(`message value '${name}' is not a JSON value`);
    }

    return parsed.data;
}

/** Report whether an interpolation is an argument the message's reader supplies. */
function isArgument(part: unknown): part is Argument {
    return typeof part === "object" && part !== null && "kind" in part && part.kind === "argument";
}

/** Report whether an interpolation is a plural or selected variant. */
function isVariant(part: unknown): part is Variant {
    return (
        typeof part === "object" &&
        part !== null &&
        "kind" in part &&
        (part.kind === "plural" || part.kind === "select") &&
        "forms" in part
    );
}

/** Write a matcher over the selectors, with a variant for every combination of their keys. */
function matcher(
    pieces: readonly (string | { readonly name: string; readonly variant?: Variant })[],
    selectors: readonly { readonly name: string; readonly variant: Variant }[],
): string {
    // declare each selector's function, plural counts as numbers
    const declarations = selectors.map(({ name, variant }) =>
        variant.kind === "plural" ? `.input {$${name} :number}` : `.input {$${name} :string}`,
    );

    // write one variant per combination of keys, the catch-all key last
    const keys = selectors.map(({ variant }) =>
        Object.keys(variant.forms).toSorted(byCatchAllLast),
    );
    const variants = combinations(keys).map((combination) => {
        const chosen = Object.fromEntries(
            selectors.map(({ name }, index) => [name, combination[index] ?? "other"]),
        );
        const label = combination.map((key) => (key === "other" ? "*" : key)).join(" ");

        return `${label} {{${pattern(pieces, chosen)}}}`;
    });

    return [
        ...declarations,
        `.match ${selectors.map(({ name }) => `$${name}`).join(" ")}`,
        ...variants,
    ].join("\n");
}

/** Write a pattern from text and placeholders, each variant taking its chosen form. */
function pattern(
    pieces: readonly (string | { readonly name: string; readonly variant?: Variant })[],
    chosen: Readonly<Record<string, string>>,
): string {
    return pieces
        .map((piece) => {
            // escape literal text
            if (typeof piece === "string") {
                return escape(piece);
            }
            // place a plain value
            else if (piece.variant === undefined) {
                return `{$${piece.name}}`;
            }

            // place the chosen form, # standing for a plural's count
            const form = piece.variant.forms[chosen[piece.name] ?? "other"] ?? "";

            return escape(form).replaceAll("#", `{$${piece.name}}`);
        })
        .join("");
}

/** Escape the characters MessageFormat 2 reserves in text. */
function escape(text: string): string {
    return text.replace(/[\\{}|]/gu, (character) => `\\${character}`);
}

/** Order keys with the catch-all `other` last. */
function byCatchAllLast(left: string, right: string): number {
    return Number(left === "other") - Number(right === "other");
}

/** List every combination of one key from each list. */
function combinations(lists: readonly (readonly string[])[]): string[][] {
    return lists.reduce<string[][]>(
        (combined, keys) => combined.flatMap((prefix) => keys.map((key) => [...prefix, key])),
        [[]],
    );
}
