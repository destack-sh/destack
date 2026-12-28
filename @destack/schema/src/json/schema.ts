import * as z from "zod";
import { HASH_ALGORITHMS, HASH_ENCODINGS, requireDeclarable } from "../validate/declarable.ts";
import { canonicalize, type JsonObject, JsonValue } from "./json.ts";
import { present } from "../presence/presence.ts";
import { isJsonCheck, json, JSON_DESCRIPTION } from "../validate/json.ts";
import { Pattern } from "#pattern";

/** The JSON Schema Draft 2020-12 description for inspection and external tooling. */
export type JsonSchema = z.core.JSONSchema.JSONSchema;

/** Named JSON Schemas with the parts they share. */
export interface JsonSchemaSet {
    /** The parts the schemas share, each once. */
    readonly $defs: Readonly<Record<string, JsonSchema>>;
    /** The schemas by name, referring to the shared parts as `#/$defs/<name>`. */
    readonly schemas: Readonly<Record<string, JsonSchema>>;
}

/** Schemas by id that readers have as code, which references resolve against. */
export type SchemaRegistry = Readonly<Record<string, z.ZodType<JsonValue>>>;

/** The descriptions of the schemas described so far, each derived once from its schema. */
const DESCRIPTIONS = new WeakMap<z.ZodType, JsonSchema>();

/** The name zod gives a schema without one that refers to itself, such as `__schema0`. */
const AUTOMATIC_NAME = /^__schema\d+$/u;

/** The prefix of a reference to one of the document's own definitions. */
const DEFINITION = "#/$defs/";

/** The prefix of a reference to a registered schema by its id, such as `destack:object.icon`. */
export const REGISTERED = "destack:";

/** The shortest part `toJsonSchemas` defines once: its 20-character `$ref` saves over 90%. */
const DEFINED_LENGTH = 256;

/** The keywords holding subschemas by name, per Draft 2020-12. */
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "dependentSchemas", "$defs"]);
/** The keywords holding a list of subschemas, per Draft 2020-12. */
const SCHEMA_LISTS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
/** The keywords holding one subschema, per Draft 2020-12. */
const SCHEMA_VALUES = new Set([
    "items",
    "contains",
    "additionalProperties",
    "propertyNames",
    "unevaluatedItems",
    "unevaluatedProperties",
    "not",
    "if",
    "then",
    "else",
]);

/** The bound `toJsonSchema` gives every integer: the largest a double represents exactly. */
const SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

/** The hash algorithms and encodings declared strings may check, each pair a format. */
const HASHES = HASH_ALGORITHMS.flatMap((algorithm) =>
    HASH_ENCODINGS.map(
        (encoding) =>
            [`${algorithm}_${encoding}`, () => z.hash(algorithm, { enc: encoding })] as const,
    ),
);

/** The string builders of each JSON Schema format, told apart by the pattern each describes. */
const FORMAT_BUILDERS: Readonly<
    Record<string, readonly (() => z.ZodString | z.ZodStringFormat)[]>
> = {
    uri: [() => z.url()],
    email: [() => z.email(), () => z.email({ pattern: z.regexes.html5Email })],
    emoji: [() => z.emoji()],
    base64: [() => z.base64()],
    base64url: [() => z.base64url()],
    uuid: [() => z.uuid(), () => z.uuidv4(), () => z.uuidv6(), () => z.uuidv7(), () => z.guid()],
    nanoid: [() => z.nanoid()],
    cuid2: [() => z.cuid2()],
    ulid: [() => z.ulid()],
    xid: [() => z.xid()],
    ksuid: [() => z.ksuid()],
    hostname: [() => z.hostname()],
    hex: [() => z.hex()],
    ipv4: [() => z.ipv4()],
    ipv6: [() => z.ipv6()],
    mac: [() => z.mac()],
    cidrv4: [() => z.cidrv4()],
    cidrv6: [() => z.cidrv6()],
    e164: [() => z.e164()],
    jwt: [() => z.jwt()],
    "date-time": [() => z.iso.datetime(), () => z.iso.datetime({ offset: true })],
    date: [() => z.iso.date()],
    duration: [() => z.iso.duration()],
    credit_card: [() => z.creditCard()],
    currency_code: [() => z.currencyCode()],
    iban: [() => z.iban()],
    ...Object.fromEntries(HASHES.map(([format, create]) => [format, [create]])),
};

/** The text checks by the JSON Schema format zod describes each with. */
const TEXT_BUILDERS: Readonly<Record<string, (text: string) => z.ZodString>> = {
    starts_with: (text) => z.string().startsWith(text),
    ends_with: (text) => z.string().endsWith(text),
    includes: (text) => z.string().includes(text),
};

/** The builders of each format with the pattern each describes, described on first use. */
let formats: ReadonlyMap<string, readonly FormatBuilder[]> | undefined;

/** The descriptive keywords any node may have, which the built validator carries as metadata. */
const ANNOTATIONS = ["title", "description", "deprecated", "examples"] as const;

/** The options of any JSON value's description in canonical text, compared with a node's. */
const JSON_VALUE_TEXT = canonicalize(JSON_DESCRIPTION.anyOf);

/** What JSON Schema nodes describe. */
export const JsonSchema = {
    /** Decide whether a node describes any JSON value, as `schema.json()` does. */
    isValue(node: JsonSchema): boolean {
        // compare the options of a node with only annotations beside them
        const { $schema: _schema, anyOf, ...rest } = node;
        const isAnnotated = Object.keys(rest).every((key) =>
            ANNOTATIONS.some((annotation) => annotation === key),
        );

        return isAnnotated && anyOf !== undefined && canonicalize(anyOf) === JSON_VALUE_TEXT;
    },
};

/** The keywords a string node may have. */
const STRING_KEYWORDS = [
    "type",
    "format",
    "contentEncoding",
    "pattern",
    "minLength",
    "maxLength",
    "allOf",
];

/** The keywords a number node may have. */
const NUMBER_KEYWORDS = [
    "type",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
];

/** The keywords an array node may have. */
const ARRAY_KEYWORDS = ["type", "items", "prefixItems", "minItems", "maxItems", "readOnly"];

/** The keywords an object node may have. */
const OBJECT_KEYWORDS = ["type", "properties", "required", "additionalProperties", "propertyNames"];

/** The keywords any node may have beside its validation keywords. */
const DOCUMENT_KEYWORDS = new Set<string>(["$schema", "$defs", ...ANNOTATIONS]);

/** A schema reference: the document itself, one of its definitions, or a registered schema. */
export const SchemaReference = {
    /** Read the definition or registered schema a reference points at, null for the document. */
    definition(reference: string): string | null {
        if (reference === "#") {
            return null;
        } else if (reference.startsWith(DEFINITION) && reference.length > DEFINITION.length) {
            return reference.slice(DEFINITION.length);
        } else if (reference.startsWith(REGISTERED) && reference.length > REGISTERED.length) {
            return reference.slice(REGISTERED.length);
        }

        throw new TypeError(
            `schema reference '${reference}' points outside the document and its registry`,
        );
    },

    /** Resolve a description's root reference to its definition or registered schema. */
    resolve(description: JsonObject, registry: SchemaRegistry): JsonObject {
        // look up the root reference in the definitions and the registry
        const name =
            typeof description["$ref"] === "string" ? SchemaReference.root(description) : null;
        const definitions: JsonValue | undefined = description["$defs"];
        const defined = name !== null && isJsonObject(definitions) ? definitions[name] : undefined;
        const registered = name === null ? undefined : registry[name];

        // take the document's own definition
        if (isJsonObject(defined)) {
            return defined;
        }
        // take the registered schema's own definition
        else if (registered !== undefined) {
            return SchemaReference.resolve(JsonValue.object(toJsonSchema(registered)), {});
        }
        // take the description itself
        else {
            return description;
        }
    },

    /** Read the definition name of a root reference, a nullable one too, or null. */
    root(description: JsonObject): string | null {
        // read the reference, or the reference inside a nullable
        const reference = description["$ref"];
        const variants: JsonValue | undefined = description["anyOf"];
        if (typeof reference === "string") {
            return SchemaReference.definition(reference);
        } else if (isJsonArray(variants) && variants.length === 2) {
            const referred = variants.find((each) => !isNullDescription(each));
            const isNullable = variants.some((each) => isNullDescription(each));
            const nested = isNullable && isJsonObject(referred) ? referred["$ref"] : undefined;

            return typeof nested === "string" ? SchemaReference.definition(nested) : null;
        }

        return null;
    },
};

/** Whether a description takes null alone. */
function isNullDescription(description: JsonValue | undefined): boolean {
    return isJsonObject(description) && description["type"] === "null";
}

/** Whether a JSON value is an array. */
function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
    return Array.isArray(value);
}

/** Whether a JSON value is an object. */
function isJsonObject(value: JsonValue | undefined): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Describe any schema's shape as JSON Schema Draft 2020-12, which leaves its custom checks out. */
export function toJsonShape(schema: z.ZodType): JsonSchema {
    return describe(schema);
}

/** Describe a schema as JSON Schema Draft 2020-12, referring to registered ones by their ids. */
export function toJsonSchema(schema: z.ZodType, registry: SchemaRegistry = {}): JsonSchema {
    // describe a declarable schema once, frozen for every caller sharing it
    let description = DESCRIPTIONS.get(schema);
    if (description === undefined) {
        requireDeclarable(schema);
        description = freeze(describe(schema));
        DESCRIPTIONS.set(schema, description);
    }

    return Object.keys(registry).length === 0
        ? description
        : referRegistered(description, registry);
}

/** Drop a description's definitions of registered schemas, and refer to them by their ids. */
function referRegistered(description: JsonSchema, registry: SchemaRegistry): JsonSchema {
    // keep the definitions readers lack, and point every reference to a registered one outside
    const { $defs = {}, ...rest } = description;
    const kept = Object.entries($defs).filter(([id]) => !Object.hasOwn(registry, id));
    const node = kept.length === 0 ? rest : { ...rest, $defs: Object.fromEntries(kept) };

    return pointRegistered(node, registry);
}

/** Point a node's references to registered definitions at their ids, and each subschema's. */
function pointRegistered(node: JsonSchema, registry: SchemaRegistry): JsonSchema {
    // map the subschemas, then the node's own reference
    const { $ref } = node;
    const mapped = mapSubschemas(node, (child) => pointRegistered(child, registry));
    const id = $ref?.startsWith(DEFINITION) === true ? $ref.slice(DEFINITION.length) : undefined;

    return id !== undefined && Object.hasOwn(registry, id)
        ? { ...mapped, $ref: `${REGISTERED}${id}` }
        : mapped;
}

/** Freeze a description and every object and array in it. */
function freeze<Value>(value: Value): Value {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const nested of Object.values(value)) {
            freeze(nested);
        }
    }

    return value;
}

/** Describe named schemas as one document, each repeated part once. */
export function toJsonSchemas(
    schemas: Readonly<Record<string, z.ZodType>>,
    registry: SchemaRegistry = {},
): JsonSchemaSet {
    // describe each schema, its own parts named after the first schema defining them
    const described: [string, JsonSchema][] = [];
    const prefixes = new Map<string, string>();
    for (const [name, each] of Object.entries(schemas)) {
        const { $defs = {}, $schema: _schema, ...description } = toJsonSchema(each, registry);
        const definitions = Object.entries($defs);
        if (definitions.length === 0) {
            described.push([name, description]);
            continue;
        }
        const defined = canonicalize($defs);
        const prefix = prefixes.get(defined) ?? name;
        described.push([name, prefixReferences(description, prefix)]);
        if (!prefixes.has(defined)) {
            prefixes.set(defined, prefix);
            for (const [part, own] of definitions) {
                if (typeof own === "boolean") {
                    throw new TypeError(`schema '${name}' is invalid: defines a boolean part`);
                }
                described.push([`${prefix}.${part}`, prefixReferences(own, prefix)]);
            }
        }
    }
    const roots = new Set(Object.keys(schemas));

    // define each large part that repeats once
    const definitions = new Definitions(described.map(([, each]) => each));
    const rewritten = described.map(([name, each]) => [name, definitions.refer(each)] as const);

    return {
        schemas: Object.fromEntries(rewritten.filter(([name]) => roots.has(name))),
        $defs: {
            ...Object.fromEntries(rewritten.filter(([name]) => !roots.has(name))),
            ...definitions.$defs,
        },
    };
}

/** Prefix a schema's references to its own parts with a name. */
function prefixReferences(node: JsonSchema, name: string): JsonSchema {
    // rewrite its own reference, then each subschema's
    const { $ref } = node;
    const mapped = mapSubschemas(node, (child) => prefixReferences(child, name));

    return $ref?.startsWith(DEFINITION) === true
        ? { ...mapped, $ref: `${DEFINITION}${name}.${$ref.slice(DEFINITION.length)}` }
        : mapped;
}

/** The definitions of the parts a set of JSON Schemas repeat, each once by its content. */
class Definitions {
    /** The definitions by name, in the order the walk first met them. */
    readonly $defs: Record<string, JsonSchema> = {};
    /** The number of times each part occurs, by its canonical text. */
    readonly #counts = new Map<string, number>();
    /** The name of each definition, by its canonical text. */
    readonly #names = new Map<string, string>();
    /** The canonical text of each part, written once. */
    readonly #texts = new WeakMap<object, string>();

    /** Count the parts of some schemas. */
    constructor(schemas: readonly JsonSchema[]) {
        // count every part, then count a repeated part's insides once
        const all = new Map<string, number>();
        for (const each of schemas) {
            this.#count(each, all, undefined);
        }
        const seen = new Set<string>();
        for (const each of schemas) {
            this.#count(each, this.#counts, { all, seen });
        }
    }

    /** Rewrite a schema to refer to its definitions. */
    refer(node: JsonSchema): JsonSchema {
        // describe a repeated large part once, and refer to it
        const text = canonicalize(node, this.#texts);
        if (Definitions.#isRepeated(text, this.#counts)) {
            let name = this.#names.get(text);
            if (name === undefined) {
                name = String(this.#names.size);
                this.#names.set(text, name);
                this.$defs[name] = mapSubschemas(node, (child) => this.refer(child));
            }

            return { $ref: `${DEFINITION}${name}` };
        }

        return mapSubschemas(node, (child) => this.refer(child));
    }

    /** Count a part and its subschemas, entering a repeated part once. */
    #count(
        node: JsonSchema,
        counts: Map<string, number>,
        once: { readonly all: ReadonlyMap<string, number>; readonly seen: Set<string> } | undefined,
    ): void {
        // count the part, stopping at a repeated part entered before
        const text = canonicalize(node, this.#texts);
        counts.set(text, (counts.get(text) ?? 0) + 1);
        if (once !== undefined && Definitions.#isRepeated(text, once.all)) {
            if (once.seen.has(text)) {
                return;
            }
            once.seen.add(text);
        }

        // count its subschemas without cloning
        visitSubschemas(node, (child) => {
            this.#count(child, counts, once);
        });
    }

    /** Decide whether a part repeats and is large enough to define once. */
    static #isRepeated(text: string, counts: ReadonlyMap<string, number>): boolean {
        return (counts.get(text) ?? 0) > 1 && text.length >= DEFINED_LENGTH;
    }
}

/** Visit each subschema of a node without allocating, leaving data such as `const` and `enum`. */
function visitSubschemas(node: JsonSchema, visit: (child: JsonSchema) => void): void {
    for (const keyword of Object.keys(node)) {
        const value = node[keyword];
        // visit subschemas by name, in a list, or alone
        if (SCHEMA_MAPS.has(keyword) && isNode(value)) {
            for (const name of Object.keys(value)) {
                const child = value[name];
                if (isNode(child)) {
                    visit(child);
                }
            }
        } else if (SCHEMA_LISTS.has(keyword) && Array.isArray(value)) {
            for (const child of value) {
                if (isNode(child)) {
                    visit(child);
                }
            }
        } else if (SCHEMA_VALUES.has(keyword) && isNode(value)) {
            visit(value);
        }
    }
}

/** Rewrite each subschema of a node, cloning only when a child changes. */
function mapSubschemas(node: JsonSchema, map: (child: JsonSchema) => JsonSchema): JsonSchema {
    // rewrite subschemas lazily so unchanged subtrees keep their original object identity
    let copy: Record<string, unknown> | undefined;
    for (const keyword of Object.keys(node)) {
        const value = node[keyword];
        let next: unknown = value;
        if (SCHEMA_MAPS.has(keyword) && isNode(value)) {
            let mapped: Record<string, unknown> | undefined;
            for (const name of Object.keys(value)) {
                const child = value[name];
                const updated = isNode(child) ? map(child) : child;
                if (updated !== child) {
                    mapped ??= { ...value };
                    mapped[name] = updated;
                }
            }
            if (mapped !== undefined) {
                next = mapped;
            }
        } else if (SCHEMA_LISTS.has(keyword) && Array.isArray(value)) {
            let mapped: unknown[] | undefined;
            for (let index = 0; index < value.length; index++) {
                const child: unknown = value[index];
                const updated = isNode(child) ? map(child) : child;
                if (updated !== child) {
                    mapped ??= value.slice();
                    mapped[index] = updated;
                }
            }
            if (mapped !== undefined) {
                next = mapped;
            }
        } else if (SCHEMA_VALUES.has(keyword) && isNode(value)) {
            next = map(value);
        }
        if (next !== value) {
            copy ??= { ...node };
            copy[keyword] = next;
        }
    }

    return copy ?? node;
}

/** Report whether a value is a JSON Schema node: a plain object. */
function isNode(value: unknown): value is JsonSchema {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Describe a schema as Draft 2020-12, refusing what JSON Schema cannot represent. */
function describe(schema: z.ZodType): JsonSchema {
    // describe the schema, then order its sets so equal schemas describe alike
    const description = z.toJSONSchema(schema, {
        target: "draft-2020-12",
        unrepresentable: unrepresented,
        io: "input",
    });
    sortRequiredInPlace(description);

    return description;
}

/** Sort every object's required list in place, the one array zod derives from key order. */
function sortRequiredInPlace(node: unknown): void {
    // sort the nodes inside an array
    if (Array.isArray(node)) {
        for (const entry of node) {
            sortRequiredInPlace(entry);
        }
    }
    // sort an object's required list by UTF-16 code units, then the nodes inside it
    else if (typeof node === "object" && node !== null) {
        const required: unknown = Reflect.get(node, "required");
        if (Array.isArray(required)) {
            required.sort((left: unknown, right: unknown) =>
                String(left) < String(right) ? -1 : 1,
            );
        }
        for (const entry of Object.values(node)) {
            sortRequiredInPlace(entry);
        }
    }
}

/**
 * Build a validator from JSON Schema as `toJsonSchema` describes declarable schemas.
 *
 * Documents read with the same `named` map share one validator for each named schema.
 */
export function fromJsonSchema(
    description: JsonSchema,
    registry: SchemaRegistry = {},
    named = new Map<string, z.ZodType<JsonValue>>(),
): z.ZodType<JsonValue> {
    // resolve the document's own reference to the validator built for it
    let root: z.ZodType<JsonValue> | undefined;
    const context = {
        root: description,
        registry,
        references: new Map<string, z.ZodType<JsonValue>>(),
    };
    context.references.set(
        "#",
        z.lazy(() => present(root, "the document's validator")),
    );

    // take each named schema from the documents before, once this one has all of its own
    const own = Object.keys(description.$defs ?? {})
        .filter((name) => !AUTOMATIC_NAME.test(name))
        .map((name) => [name, referenced(`${DEFINITION}${name}`, context)] as const);
    for (const [name, built] of own) {
        // refuse another schema of a name
        const known = named.get(name) ?? built;
        const isKnown = known !== built;
        if (isKnown && canonicalize(toJsonSchema(known)) !== canonicalize(toJsonSchema(built))) {
            throw new TypeError(`schema '${name}' is invalid: defined twice, each time different`);
        }
        named.set(name, known);
        context.references.set(`${DEFINITION}${name}`, known);
    }

    // build the document
    root = build(description, context);

    return root;
}

/** A JSON Schema node: an object, or true or false as a schema. */
type JsonSchemaValue = z.core.JSONSchema._JSONSchema;

/** The document a node belongs to, and the validator each local reference resolved to. */
interface ImportContext {
    /** The whole document, which local references point into. */
    readonly root: JsonSchema;
    /** The registered schemas, which references to their ids resolve to. */
    readonly registry: SchemaRegistry;
    /** The validator of each local reference, by pointer. */
    readonly references: Map<string, z.ZodType<JsonValue>>;
}

/** A format's string builder and the pattern it describes. */
interface FormatBuilder {
    /** Build the format's validator. */
    readonly create: () => z.ZodString | z.ZodStringFormat;
    /** The pattern the builder describes, absent for a format without one. */
    readonly pattern: string | undefined;
}

/** Build the validator one node describes, with its descriptive keywords as metadata. */
function build(node: JsonSchemaValue, context: ImportContext): z.ZodType<JsonValue> {
    // refuse a boolean schema, which no declarable schema describes
    if (typeof node === "boolean") {
        throw new TypeError(`json schema '${String(node)}' is not declarable`);
    }

    // build the node, then annotate it with its title, description and examples
    return annotated(validator(node, context), node);
}

/** Annotate a node's validator with its title, description and examples. */
function annotated<Built extends z.ZodType<JsonValue>>(built: Built, node: JsonSchema): Built {
    const meta = Object.fromEntries(
        ANNOTATIONS.flatMap((key) => (node[key] === undefined ? [] : [[key, node[key]]])),
    );

    return Object.keys(meta).length === 0 ? built : built.meta(meta);
}

/** Build the validator a node's validation keywords describe. */
function validator(node: JsonSchema, context: ImportContext): z.ZodType<JsonValue> {
    const { type } = node;

    // build any JSON value
    if (JsonSchema.isValue(node)) {
        return json();
    }
    // follow a reference, with the keywords beside it too, as Draft 2020-12 applies both
    else if (node.$ref !== undefined) {
        const { $ref: reference, ...beside } = node;
        const isBare = Object.keys(beside).every((key) => DOCUMENT_KEYWORDS.has(key));

        return isBare
            ? checked(referenced(reference, context), node, ["$ref"])
            : intersection([{ $ref: reference }, beside], context);
    }
    // build a union, an intersection, no value, or a discriminated union
    else if (node.anyOf !== undefined) {
        return checked(union(node.anyOf, context), node, ["anyOf"]);
    } else if (node.allOf !== undefined && node.type !== "string") {
        return checked(intersection(node.allOf, context), node, ["allOf"]);
    } else if (node.not !== undefined) {
        return checked(never(node.not), node, ["not"]);
    } else if (node.oneOf !== undefined) {
        return checked(discriminated(node.oneOf, context), node, ["oneOf"]);
    }
    // build a literal or an enumeration
    else if (node.const !== undefined && typeof type === "string") {
        return checked(z.literal(primitive(node.const)), node, ["type", "const"]);
    } else if (node.enum !== undefined && typeof type === "string") {
        return checked(enumerated(node.enum), node, ["type", "enum"]);
    }
    // build a value of several types or of one
    else if (Array.isArray(type)) {
        return typeList(type, node, context);
    } else if (typeof type === "string") {
        return typed(type, node, context);
    }
    // refuse a node of no type
    else {
        throw new TypeError(`json schema ${JSON.stringify(node)} has no type`);
    }
}

/** Build the validator of one type. */
function typed(type: string, node: JsonSchema, context: ImportContext): z.ZodType<JsonValue> {
    switch (type) {
        case "string":
            return checked(string(node), node, STRING_KEYWORDS);
        case "integer":
        case "number":
            return checked(number(type, node), node, NUMBER_KEYWORDS);
        case "boolean":
            return checked(z.boolean(), node, ["type"]);
        case "null":
            return checked(z.null(), node, ["type"]);
        case "array":
            return checked(array(node, context), node, ARRAY_KEYWORDS);
        case "object":
            return checked(object(node, context), node, OBJECT_KEYWORDS);
        default:
            throw new TypeError(`json schema type ${type} is not declarable`);
    }
}

/** Build a value of several types: a constrained type or null, or any of several plain types. */
function typeList(
    types: readonly string[],
    node: JsonSchema,
    context: ImportContext,
): z.ZodType<JsonValue> {
    // build a constrained type followed by null, as a nullable schema describes itself
    const [only, last] = types;
    if (types.length === 2 && only !== undefined && only !== "null" && last === "null") {
        return typed(only, node, context).nullable();
    }

    // build a union of plain types
    const [first, second, ...rest] = types.map((each) => typed(each, {}, context));
    if (first === undefined || second === undefined) {
        throw new TypeError(`json schema types '${types.join(", ")}' are not declarable`);
    }

    return checked(z.union([first, second, ...rest]), node, ["type"]);
}

/** Build a string from its format, lengths and patterns, several patterns joined as `allOf`. */
function string(node: JsonSchema): z.ZodType<JsonValue> {
    // collect the patterns, one or each of a list
    const { format, pattern, minLength, maxLength, allOf } = node;
    const patterns = [...(pattern === undefined ? [] : [pattern]), ...(allOf ?? []).map(patternOf)];

    // start from the format's builder whose own pattern is among them, or plain text
    const formatted = format === undefined ? undefined : formatOf(format, patterns);
    let built: z.ZodString | z.ZodStringFormat = formatted?.create() ?? z.string();

    // check the lengths and every other pattern
    if (minLength !== undefined) {
        built = built.min(minLength);
    }
    if (maxLength !== undefined) {
        built = built.max(maxLength);
    }
    for (const each of patterns.filter((candidate) => candidate !== formatted?.pattern)) {
        built = built.regex(new Pattern(each));
    }

    return built;
}

/** Read the pattern of an `allOf` entry, refusing an entry with anything else. */
function patternOf(entry: JsonSchemaValue): string {
    const keys = typeof entry === "object" ? Object.keys(entry) : [];
    if (typeof entry !== "object" || typeof entry.pattern !== "string" || keys.length !== 1) {
        throw new TypeError("json schema allOf of a string only accepts patterns");
    }

    return entry.pattern;
}

/** Find the builder of a format whose own pattern is among the given ones. */
function formatOf(format: string, patterns: readonly string[]): FormatBuilder {
    // describe every format's patterns once, as describing them costs about 12 ms
    formats ??= new Map(
        Object.entries(FORMAT_BUILDERS).map(([name, builders]) => [
            name,
            builders.map((create) => ({ create, pattern: z.toJSONSchema(create()).pattern })),
        ]),
    );

    // take the builder whose own pattern is among the given ones
    const found = formats
        .get(format)
        ?.find(({ pattern }) =>
            pattern === undefined ? patterns.length === 0 : patterns.includes(pattern),
        );
    if (found !== undefined) {
        return found;
    }

    // take a text check whose text, read back from a pattern, describes that pattern
    const text = TEXT_BUILDERS[format];
    const matched = patterns.find(
        (pattern) =>
            text !== undefined && z.toJSONSchema(text(textOf(pattern))).pattern === pattern,
    );
    if (text !== undefined && matched !== undefined) {
        return { create: () => text(textOf(matched)), pattern: matched };
    }

    // refuse a format whose patterns no builder describes
    throw new TypeError(
        `json schema format '${format}' with patterns '${patterns.join(", ")}' is not declarable`,
    );
}

/** Read the text a text check's pattern escapes, without its anchors and wildcards. */
function textOf(pattern: string): string {
    return pattern
        .replace(/^\^/u, "")
        .replace(/(?:\.\*)?\$?$/u, "")
        .replace(/^\.\*/u, "")
        .replaceAll(/\\(.)/gu, "$1");
}

/** Build a number or integer from its bounds, an integer within the safe range by default. */
function number(type: "integer" | "number", node: JsonSchema): z.ZodType<JsonValue> {
    // start from an integer's safe range or any number
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = node;
    let built = type === "integer" ? z.int() : z.number();

    // refuse exclusive bounds as flags
    if (typeof exclusiveMinimum === "boolean" || typeof exclusiveMaximum === "boolean") {
        throw new TypeError("json schema exclusive bounds as flags are not declarable");
    }

    // check the bounds beside an integer's own
    if (minimum !== undefined && !(type === "integer" && minimum === -SAFE_INTEGER)) {
        built = built.min(minimum);
    }
    if (maximum !== undefined && !(type === "integer" && maximum === SAFE_INTEGER)) {
        built = built.max(maximum);
    }
    if (typeof exclusiveMinimum === "number") {
        built = built.gt(exclusiveMinimum);
    }
    if (typeof exclusiveMaximum === "number") {
        built = built.lt(exclusiveMaximum);
    }

    return node.multipleOf === undefined ? built : built.multipleOf(node.multipleOf);
}

/** Build a list from its items, or a tuple from its prefix items. */
function array(node: JsonSchema, context: ImportContext): z.ZodType<JsonValue> {
    // read the item keywords
    const { items, prefixItems, minItems, maxItems } = node;
    let built: z.ZodType<JsonValue>;

    // build a tuple of its prefix items and any rest, its length bounded as `toJsonSchema` bounds it
    if (prefixItems !== undefined) {
        const rest = items === false ? undefined : items;

        // refuse further items other than one schema, and bounds other than toJsonSchema's
        if (rest !== undefined && (typeof rest !== "object" || Array.isArray(rest))) {
            throw new TypeError("json schema tuples need further items of one schema");
        } else if (
            minItems !== (prefixItems.length === 0 ? undefined : prefixItems.length) ||
            maxItems !== (rest === undefined ? prefixItems.length : undefined)
        ) {
            throw new TypeError("json schema tuples must bound their length by their prefix items");
        }

        // build the prefix items and any rest
        const listed = prefixItems.map((each) => build(each, context));
        built = tuple(listed, rest === undefined ? undefined : build(rest, context));
    }
    // build a list of one item schema, its length bounded
    else if (items !== undefined && typeof items !== "boolean" && !Array.isArray(items)) {
        let list = z.array(build(items, context));
        if (minItems !== undefined) {
            list = list.min(minItems);
        }
        built = maxItems === undefined ? list : list.max(maxItems);
    } else {
        throw new TypeError("json schema arrays without one item schema are not declarable");
    }

    return node.readOnly === true ? built.readonly() : built;
}

/** Build a tuple of some items and any further items of one schema. */
function tuple(
    listed: readonly z.ZodType<JsonValue>[],
    rest: z.ZodType<JsonValue> | undefined,
): z.ZodType<JsonValue> {
    const [first, ...others] = listed;
    if (first === undefined && rest === undefined) {
        return z.tuple([]);
    } else if (first === undefined) {
        throw new TypeError("json schema tuples with further items must start with prefix items");
    }

    return rest === undefined ? z.tuple([first, ...others]) : z.tuple([first, ...others], rest);
}

/** Build an object from its properties, or a record from its property names and values. */
function object(node: JsonSchema, context: ImportContext): z.ZodType<JsonValue> {
    // build an object refusing other properties
    const { properties, additionalProperties, propertyNames } = node;
    if (propertyNames === undefined && additionalProperties === false) {
        return strictObject(node, context);
    }
    // build a record of keys and values
    else if (
        properties === undefined &&
        propertyNames !== undefined &&
        additionalProperties !== undefined &&
        typeof additionalProperties !== "boolean"
    ) {
        const key = recordKey(build(propertyNames, context));
        const keys = key instanceof z.ZodEnum ? key.options.map(String) : undefined;

        // require every key of an enumeration, as a record over it does
        if (node.required !== undefined && canonicalize(node.required) !== canonicalize(keys)) {
            throw new TypeError(
                "json schema records must require exactly the keys of their enumeration",
            );
        }

        // leave an enumeration's keys optional unless it requires them all
        const value = build(additionalProperties, context);

        return keys !== undefined && node.required === undefined
            ? z.partialRecord(key, value)
            : z.record(key, value);
    }

    throw new TypeError(`json schema object ${JSON.stringify(node)} is not declarable`);
}

/** Build an object refusing other properties, each property not required optional. */
function strictObject(
    node: JsonSchema,
    context: ImportContext,
): z.ZodObject<Readonly<Record<string, z.ZodType<JsonValue>>>> {
    const { properties, required = [] } = node;
    const shape = Object.fromEntries(
        Object.entries(properties ?? {}).map(([key, property]) => {
            // require a required property, and leave out one without a default
            if (required.includes(key)) {
                return [key, build(property, context)];
            } else if (typeof property === "boolean" || property.default === undefined) {
                return [key, build(property, context).exactOptional()];
            }

            // refuse a default its own schema refuses
            const { default: defaultValue, ...validated } = property;
            const built = build(validated, context);
            const parsed = built.safeParse(defaultValue);
            if (!parsed.success) {
                throw new TypeError(
                    `json schema default ${JSON.stringify(defaultValue)} does not match its schema`,
                );
            }

            // fill in a fresh copy of the default for each absent property
            const value = parsed.data;

            return [key, built.default(() => structuredClone(value))];
        }),
    );

    return z.strictObject(shape);
}

/** Read a record's key schema, refusing one that does not validate strings. */
function recordKey(built: z.ZodType<JsonValue>): z.ZodType<string> & z.core.$ZodRecordKey {
    if (isRecordKey(built)) {
        return built;
    }

    throw new TypeError(`json schema property names of type ${built.type} are not declarable`);
}

/** Decide whether a schema is a record key: text, a format, an enumeration, or their union. */
function isRecordKey(built: z.core.$ZodType): built is z.ZodType<string> & z.core.$ZodRecordKey {
    return (
        built instanceof z.ZodString ||
        built instanceof z.ZodStringFormat ||
        built instanceof z.ZodEnum ||
        (built instanceof z.ZodUnion &&
            built.options.every((option: z.core.$ZodType) => isRecordKey(option)))
    );
}

/** Build a union, a nullable value when it lists one schema and null. */
function union(options: readonly JsonSchemaValue[], context: ImportContext): z.ZodType<JsonValue> {
    // build a nullable value from a schema followed by null, as a nullable schema describes itself
    const [only, last] = options;
    if (
        only !== undefined &&
        last !== undefined &&
        options.length === 2 &&
        !isNull(only) &&
        isNull(last)
    ) {
        return build(only, context).nullable();
    }

    // build a union of every option
    const [first, second, ...rest] = options.map((option) => build(option, context));
    if (first === undefined || second === undefined) {
        throw new TypeError("json schema unions of fewer than two options are not declarable");
    }

    return z.union([first, second, ...rest]);
}

/** Build the values every schema of a list describes. */
function intersection(
    schemas: readonly JsonSchemaValue[],
    context: ImportContext,
): z.ZodType<JsonValue> {
    const [first, ...rest] = schemas.map((each) => build(each, context));
    if (first === undefined) {
        throw new TypeError("json schema allOf without schemas is not declarable");
    }

    return rest.reduce<z.ZodType<JsonValue>>((all, each) => z.intersection(all, each), first);
}

/** Build no value, as the negation of any value describes. */
function never(negated: JsonSchemaValue): z.ZodType<JsonValue> {
    if (typeof negated !== "object" || Object.keys(negated).length > 0) {
        throw new TypeError("json schema not of a schema other than any value is not declarable");
    }

    return z.never();
}

/** Decide whether a schema describes only null. */
function isNull(node: JsonSchemaValue): boolean {
    return typeof node === "object" && node.type === "null" && Object.keys(node).length === 1;
}

/** Build a union told apart by the one property every option fixes to constants of its own. */
function discriminated(
    options: readonly JsonSchemaValue[],
    context: ImportContext,
): z.ZodType<JsonValue> & z.core.$ZodTypeDiscriminable {
    // find the property whose constants differ in every option
    const objects = options.map((option) => (typeof option === "object" ? option : {}));
    const fixed = objects.map(constants);
    const key = Object.keys(fixed[0] ?? {}).find((name) => {
        const values = fixed.map((each) => each[name] ?? []);

        return (
            values.every((each) => each.length > 0) &&
            new Set(values.flat()).size === values.flat().length
        );
    });
    if (key === undefined) {
        throw new TypeError("json schema oneOf without a property of constants is not declarable");
    }

    // build each option as an object refusing other properties, with its annotations
    const built = objects.map((option) => {
        // build an option that is itself such a union
        if (option.oneOf !== undefined) {
            return annotated(discriminated(option.oneOf, context), option);
        }

        if (option.type !== "object" || option.additionalProperties !== false) {
            throw new TypeError("json schema oneOf options must be objects of their properties");
        }

        return annotated(checked(strictObject(option, context), option, OBJECT_KEYWORDS), option);
    });
    const [first, ...rest] = built;
    if (first === undefined) {
        throw new TypeError("json schema oneOf without options is not declarable");
    }

    return z.discriminatedUnion(key, [first, ...rest]);
}

/** Read the constants of each property an object fixes, or that every option of a union fixes. */
function constants(node: JsonSchema): Record<string, readonly unknown[]> {
    // join the constants of every option of a union
    if (node.oneOf !== undefined) {
        const options = node.oneOf.map((option) =>
            typeof option === "object" ? constants(option) : {},
        );
        const shared = Object.keys(options[0] ?? {}).filter((name) =>
            options.every((option) => option[name] !== undefined),
        );

        return Object.fromEntries(
            shared.map((name) => [name, [...new Set(options.flatMap((each) => each[name] ?? []))]]),
        );
    }

    // read the constant or the enum of each property
    return Object.fromEntries(
        Object.entries(node.properties ?? {}).flatMap(([name, property]) => {
            if (typeof property !== "object") {
                return [];
            }
            const values = property.const === undefined ? property.enum : [property.const];

            return values === undefined ? [] : [[name, values]];
        }),
    );
}

/** Build one of a fixed set of strings, or of fixed primitives. */
function enumerated(values: readonly unknown[]): z.ZodType<JsonValue> {
    // build a string enum, or literals of other primitives
    const literals = values.map(primitive);
    if (literals.every((value) => typeof value === "string")) {
        const [first, ...rest] = literals;
        if (first === undefined) {
            throw new TypeError("json schema enums without values are not declarable");
        }

        return z.enum([first, ...rest]);
    }

    return z.literal(literals);
}

/** Read a literal value, refusing one that is not a primitive. */
function primitive(value: unknown): string | number | boolean | null {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
    ) {
        return value;
    }

    throw new TypeError(`json schema literal ${JSON.stringify(value)} is not declarable`);
}

/** Resolve a reference: a registered schema by its id, else a local one lazily, built once. */
function referenced(reference: string, context: ImportContext): z.ZodType<JsonValue> {
    // resolve a registered schema by its id, refusing an id the registry lacks
    if (reference.startsWith(REGISTERED)) {
        const id = reference.slice(REGISTERED.length);
        const found = Object.hasOwn(context.registry, id) ? context.registry[id] : undefined;
        if (found === undefined) {
            throw new TypeError(`registered schema '${id}' not found`);
        }

        return found;
    }

    // reuse the validator a reference already resolved to
    const known = context.references.get(reference);
    if (known !== undefined) {
        return known;
    }

    // resolve the target now, build it when first parsing, and record the name its author gave
    const target = targetOf(context.root, reference);
    const name = SchemaReference.definition(reference);
    let built: z.ZodType<JsonValue> | undefined;
    const lazy = z.lazy(() => (built ??= build(target, context)));
    const isNamed = name !== null && !AUTOMATIC_NAME.test(name);
    const named = isNamed ? lazy.meta({ id: name }) : lazy;
    context.references.set(reference, named);

    return named;
}

/** Read the schema a reference points at: the document itself, or one of its definitions. */
function targetOf(root: JsonSchema, reference: string): JsonSchemaValue {
    // read the document or one of its definitions, refusing one it lacks
    const definition = SchemaReference.definition(reference);
    const target = definition === null ? root : root.$defs?.[definition];
    if (target === undefined) {
        throw new TypeError(`schema reference '${reference}' does not resolve`);
    }

    return target;
}

/** Refuse a node with keywords its validator does not check. */
function checked<Built extends z.ZodType<JsonValue>>(
    built: Built,
    node: JsonSchema,
    keywords: readonly string[],
): Built {
    const unknown = Object.keys(node).filter(
        (key) => !keywords.includes(key) && !DOCUMENT_KEYWORDS.has(key),
    );
    if (unknown.length > 0) {
        throw new TypeError(`json schema keywords '${unknown.join(", ")}' are not declarable`);
    }

    return built;
}

/** Describe the JSON value check, leaving zod to refuse other unrepresentable schemas. */
function unrepresented(
    issue: Parameters<z.core.UnrepresentableHandler>[0],
): z.core.JSONSchema.BaseSchema | "throw" {
    return isJsonCheck(issue.zodSchema) ? structuredClone(JSON_DESCRIPTION) : "throw";
}
