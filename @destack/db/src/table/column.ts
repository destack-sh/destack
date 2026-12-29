import { inline, SQL, sql, type SQLWrapper } from "../sql/index.ts";
import { assertNever } from "../error/error.ts";
import { Digest, schema, type Identifier, JsonValue } from "@destack/schema";
import type { Dialect } from "../dialect/dialect.ts";
import type { Condition } from "../query/condition.ts";

/** How a sensitive value is encrypted: randomly, or alike for a column looked up by value. */
export type Encryption = "randomized" | "deterministic";

/** The SQL type of a sensitive column, which stores its value encrypted as text. */
const ENCRYPTED_TYPES = { sqlite: "text", postgresql: "text" } as const;

/** The logical value types of columns. */
export const COLUMN_KINDS = [
    "text",
    "integer",
    "real",
    "boolean",
    "json",
    "binary",
    "bigint",
    "numeric",
] as const;

/** What a foreign key does to referencing rows on a change, refusals checked at deferred commit. */
export const REFERENCE_ACTIONS = ["cascade", "no action", "set null", "set default"] as const;

/** The column kinds whose values are their JSON form and driver parameter. */
const PLAIN_KINDS: ReadonlySet<ColumnKind> = new Set<ColumnKind>(["text", "integer", "real"]);

/** Text, such as a text column's value or SQLite's JSON. */
const TEXT = schema.string();

/** An exact integer JavaScript numbers keep. */
const INTEGER = schema.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);

/** A double-precision number. */
const REAL = schema.number();

/** A boolean. */
const BOOLEAN = schema.boolean();

/** Bytes. */
const BYTES = schema.instanceof(Uint8Array);

/** Bytes as base64 text. */
const BASE64 = schema.base64();

/** An exact signed 64-bit integer. */
const BIGINT = schema
    .bigint()
    .min(-(1n << 63n))
    .max((1n << 63n) - 1n);

/** The fields of a JSON object. */
const STRUCTURE = schema.looseObject({});

/** The JavaScript type each scalar column kind stores. */
const SCALAR_TYPES = {
    text: "string",
    numeric: "string",
    integer: "number",
    real: "number",
    boolean: "boolean",
} as const satisfies Partial<Record<ColumnKind, "string" | "number" | "boolean">>;

/** A decimal number as text, in fixed or exponent notation. */
const DECIMAL = schema.string().regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u);

/** A signed integer in its exact decimal JSON form. */
const INTEGER_TEXT = schema.string().regex(/^-?\d+$/u);

/** A logical value type of columns. */
export type ColumnKind = (typeof COLUMN_KINDS)[number];

/** A column's value: JSON, bytes or an exact 64-bit integer. */
export type ColumnValue = JsonValue | Uint8Array | bigint;
/** A column's value: JSON, bytes or an exact 64-bit integer. */
export const ColumnValue: schema.Schema<ColumnValue> = schema.union([
    schema.json(),
    schema.instanceof(Uint8Array),
    schema.bigint(),
]);

/** The JSON form of a column value: exact integers and bytes as text. */
export type JsonOf<Value> = Value extends bigint | Uint8Array ? string : Value;

/** A value drivers bind and return: text, numbers, booleans, exact integers, bytes or null. */
export type DriverValue = string | number | bigint | boolean | Uint8Array | null;
/** A value drivers bind and return: text, numbers, booleans, exact integers, bytes or null. */
export const DriverValue: schema.Schema<DriverValue> = schema.union([
    schema.string(),
    schema.number(),
    schema.bigint(),
    schema.boolean(),
    schema.instanceof(Uint8Array),
    schema.null(),
]);

/** A logical SQL column. */
export class Column<
    Definition extends ColumnDefinition = ColumnDefinition,
    TableName extends string = string,
    Property extends string = string,
> implements SQLWrapper {
    /** The column declaration. */
    readonly definition: Definition;
    /** The SQL table name. */
    readonly table: TableName;
    /** The property naming the column in its table. */
    readonly property: Property;
    /** Whether the table name is a query alias, which no namespace qualifies. */
    readonly isAliased: boolean;

    /** Create the column of a table or of a query alias. */
    constructor(table: TableName, property: Property, definition: Definition, isAliased = false) {
        // store the table, the property and the declaration
        this.table = table;
        this.property = property;
        this.definition = definition;
        this.isAliased = isAliased;
    }

    /** Report whether a value is a column. */
    static is(value: unknown): value is Column {
        return value instanceof Column;
    }

    /** Report whether a column's values are their JSON form and parameter. */
    static isPlain(column: Column): boolean {
        return (
            column.definition.encryption === undefined && PLAIN_KINDS.has(column.definition.kind)
        );
    }

    /** Report whether two of the column's values encode to the same JSON. */
    equals(left: ColumnValue | undefined, right: ColumnValue | undefined): boolean {
        return left === right || JsonValue.equals(this.#json(left), this.#json(right));
    }

    /** Encode a value as JSON, passing plain scalars through. */
    #json(value: ColumnValue | undefined): JsonValue | undefined {
        const isScalar =
            typeof value === "string" || typeof value === "number" || typeof value === "boolean";

        return value === undefined || value === null || (Column.isPlain(this) && isScalar)
            ? value
            : this.definition.toJson(value);
    }

    /** Write a column's value or expression as standalone SQL. */
    static literal(
        definition: Pick<ColumnDefinition, "encode">,
        value: SQL | ColumnValue | null,
        dialect: Dialect,
    ): string {
        const isWritten = value === null || value instanceof SQL;

        return inline(isWritten ? value : definition.encode(value, dialect), dialect);
    }

    /** Report whether null is a value the column stores: JSON null in a NOT NULL JSON column. */
    get isNullStored(): boolean {
        return this.definition.kind === "json" && !this.definition.nullable;
    }

    /** Read the log sequence of a position column's values, as the column's index keys it. */
    sequence(dialect: Dialect): SQL {
        const name = sql.identifier(this.definition.name);

        return dialect === "sqlite"
            ? sql`CAST(json_extract(${name}, '$.sequence') AS INTEGER)`
            : sql`((${name} ->> 'sequence')::BIGINT)`;
    }

    /** Read the log that a position column's values are in. */
    log(dialect: Dialect): SQL {
        const name = sql.identifier(this.definition.name);

        return dialect === "sqlite"
            ? sql`json_extract(${name}, '$.log')`
            : sql`(${name} ->> 'log')`;
    }

    /** List the blobs a column's value references: one, a list or a map, else none. */
    digests(value: unknown): Digest[] {
        const options = this.definition.blob;
        if (options === undefined) {
            return [];
        }

        return Column.digestsAt(value, options.onDelete === "cascade" ? undefined : options.path);
    }

    /** List the digests a value has: one, a list or a map, at an object's dotted path if given. */
    static digestsAt(value: unknown, path: string | undefined): Digest[] {
        // find none in an absent value
        if (value === null || value === undefined) {
            return [];
        }
        // reference the digest at a path of an object, or each of a list there
        else if (path !== undefined) {
            const found = path
                .split(".")
                .reduce<unknown>((each, name) => STRUCTURE.safeParse(each).data?.[name], value);

            return [found ?? []].flat().map((digest) => Digest.parse(digest));
        }
        // reference each digest of a list
        else if (Array.isArray(value)) {
            return value.map((digest) => Digest.parse(digest));
        }
        // reference each digest of a map
        else if (typeof value === "object") {
            return Object.values(value).map((digest) => Digest.parse(digest));
        }

        return [Digest.parse(value)];
    }

    /** Embed the column, qualified by its table. */
    getSQL(): SQL {
        return new SQL([this]);
    }

    /** Key an index by a value of each element of this JSON array column, at a dotted path. */
    element<const Path extends string, const Kind extends ElementKind>(
        this: Column<ColumnDefinition & { readonly kind: "json" }>,
        path: Path,
        kind: Kind,
    ): ElementKey<Path, Kind> {
        return new ElementKey(this, path, kind);
    }
}

/** How an index stores a value it reads from an array element. */
export type ElementKind = "text" | "integer" | "json";

/** An index key over the elements of a JSON array column: each element's value at a path. */
export class ElementKey<Path extends string = string, Kind extends ElementKind = ElementKind> {
    /** The JSON array column. */
    readonly column: Column;
    /** The dotted path of the value in each element. */
    readonly path: Path;
    /** How the index stores the value. */
    readonly kind: Kind;

    /** Key an index by the value at a path of each element of an array column. */
    constructor(column: Column, path: Path, kind: Kind) {
        this.column = column;
        this.path = path;
        this.kind = kind;
    }
}

/** A column declaration before its table. */
export class ColumnBuilder<Definition extends ColumnDefinition = ColumnDefinition> {
    /** The column's type, validation, defaults and constraints. */
    readonly definition: Definition;

    /** Create the builder. */
    constructor(definition: Definition) {
        this.definition = definition;
    }

    /** Require a value on every persisted row. */
    notNull(): ColumnBuilder<Definition & { readonly nullable: false }> {
        return new ColumnBuilder({ ...this.definition, nullable: false as const });
    }

    /** Supply a database default when an insert omits the column. */
    default(
        value: ValueOf<Definition> | SQL,
    ): ColumnBuilder<Definition & { readonly default: ValueOf<Definition> | SQL }> {
        return new ColumnBuilder({ ...this.definition, default: value });
    }

    /** Add the column to the table's primary key, in declaration order. */
    primaryKey(): ColumnBuilder<
        Definition & { readonly nullable: false; readonly primaryKey: true }
    > {
        return new ColumnBuilder({
            ...this.definition,
            nullable: false as const,
            primaryKey: true as const,
        });
    }

    /** Encrypt the value at rest and leave it out of logs, audits, sync and fingerprints. */
    sensitive(
        encryption: Encryption = "randomized",
    ): ColumnBuilder<Definition & { readonly classification: "sensitive" }> {
        return new ColumnBuilder({
            ...this.definition,
            // store the encrypted text
            types: ENCRYPTED_TYPES,
            classification: "sensitive" as const,
            encryption,
            schema: schema.sensitive(this.definition.schema.clone()),
            json: schema.sensitive(this.definition.json.clone()),
        });
    }

    /** Mark the value personal in its schemas, masked when concealed. */
    personal(): ColumnBuilder<Definition> {
        return new ColumnBuilder({
            ...this.definition,
            schema: schema.sensitive(this.definition.schema.clone(), "personal"),
            json: schema.sensitive(this.definition.json.clone(), "personal"),
        });
    }

    /** Require distinct non-null values. */
    unique(name?: string): ColumnBuilder<Definition> {
        return new ColumnBuilder({
            ...this.definition,
            unique: name === undefined ? {} : { name },
        });
    }

    /** Reference a column in another table with the same values. */
    references(column: () => Column, actions: ReferenceAction = {}): ColumnBuilder<Definition> {
        return new ColumnBuilder({ ...this.definition, reference: { column, ...actions } });
    }

    /** Validate a column's values with a narrower schema, in both forms, typed by it. */
    validate<
        Value extends ColumnValue & JsonValue,
        Kind extends ColumnKind,
        Validator extends schema.Schema<Value>,
    >(
        this: ColumnBuilder<ColumnDefinitionOf<Value, Kind, Value>>,
        validator: Validator,
    ): ColumnBuilder<
        ColumnDefinitionOf<schema.Infer<Validator>, Kind, Value> &
            Pick<Definition, "nullable" | "primaryKey">
    > {
        // keep every setting, the default checked against the narrower schema
        const { default: initial, ...definition } = this.definition;
        const checked =
            initial === undefined
                ? {}
                : { default: initial instanceof SQL ? initial : validator.parse(initial) };

        return new ColumnBuilder<
            ColumnDefinitionOf<schema.Infer<Validator>, Kind, Value> &
                Pick<Definition, "nullable" | "primaryKey">
        >({
            ...definition,
            ...checked,
            schema: validator,
            json: validator,
            decode: (value, dialect) => {
                // read the stored value as its write validated it
                // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored values passed their write's validator
                return definition.decode(value, dialect) as schema.Infer<Validator>;
            },
            fromJson: (value) => validator.parse(definition.fromJson(value)),
        });
    }

    /** Compute a value in SQL. */
    generatedAlwaysAs(
        expression: SQL | (() => SQL),
        options: { readonly mode: "stored" | "virtual" } = { mode: "stored" },
    ): ColumnBuilder<Definition & { readonly generated: ColumnGeneration }> {
        return new ColumnBuilder({
            ...this.definition,
            generated: { expression, mode: options.mode },
        });
    }
}

/** A logical column's SQL representation and validation. */
export interface ColumnDefinition<
    Value extends ColumnValue = ColumnValue,
    Json extends JsonValue = JsonValue,
> {
    /** The SQL column name. */
    readonly name: string;
    /** The logical value type. */
    readonly kind: ColumnKind;
    /** The SQL type per dialect. */
    readonly types: Readonly<Record<Dialect, string>>;
    /** The application value validator. */
    readonly schema: schema.Schema;
    /** The validator of the JSON form. */
    readonly json: schema.Schema<Json>;
    /** The enum values of text. */
    readonly enumValues?: readonly string[];
    /** Whether the database permits NULL. */
    readonly nullable: boolean;
    /** Whether the column is in the primary key. */
    readonly primaryKey?: boolean;
    /** The column's unique constraint. */
    readonly unique?: { readonly name?: string };
    /** The database default. */
    readonly default?: Value | SQL;
    /** The generated expression. */
    readonly generated?: ColumnGeneration;
    /** The referenced column and referential actions. */
    readonly reference?: ReferenceAction & {
        readonly column: () => Column;
    };
    /** The value is the digest of a blob in the partition's blob store, or a list of them. */
    readonly blob?: BlobOptions;
    /** The value is a log position, whose rows the history tables keep while a row has it. */
    readonly isPosition?: true;
    /** The protection: sensitive values stay in the row and out of the log. */
    readonly classification?: "sensitive";
    /** How a sensitive value is encrypted, absent for an opaque copy of encrypted text. */
    readonly encryption?: Encryption;
    /** Convert a valid application value to a driver parameter, which its write validated. */
    readonly encode: (value: unknown, dialect: Dialect) => DriverValue;
    /** Convert a stored driver value to an application value, which its write validated. */
    readonly decode: (value: unknown, dialect: Dialect) => Value;
    /** Write a value as JSON: exact numbers as text, instants as epoch ms, bytes as base64. */
    toJson(value: Value): JsonValue;
    /** Read a value from its JSON form. */
    readonly fromJson: (value: unknown) => Value;
}

/** A column's SQL calculation. */
export interface ColumnGeneration {
    /** The SQL calculation. */
    readonly expression: SQL | (() => SQL);
    /** Whether SQL stores or recomputes the value. */
    readonly mode: "stored" | "virtual";
}

/** The application value a column definition reads. */
export type ValueOf<Definition extends ColumnDefinition> =
    ReturnType<Definition["fromJson"]> extends infer Value extends ColumnValue ? Value : never;

/** Referential actions. */
export interface ReferenceAction {
    /** The action when the referenced row is deleted. */
    readonly onDelete?: (typeof REFERENCE_ACTIONS)[number];
    /** The action when the referenced key changes. */
    readonly onUpdate?: (typeof REFERENCE_ACTIONS)[number];
}

/** A column definition of a value, kind and JSON form, as its constructor declares it. */
type ColumnDefinitionOf<
    Value extends ColumnValue,
    Kind extends ColumnKind,
    Json extends JsonValue = JsonOf<Value>,
> = ColumnDefinition<Value, Json> & { readonly kind: Kind };

/** The SQL types of a text column. */
const TEXT_TYPES = { sqlite: "text", postgresql: "text" };

/** Define text. */
export function text(name: string): ColumnBuilder<ColumnDefinitionOf<string, "text">> {
    return scalarColumn(name, "text", TEXT_TYPES, TEXT);
}

/** What a blob column's row does as its blob is deleted, as SQL's ON DELETE. */
export type BlobOptions =
    | {
          /** Keep the blob alive while the row has it, the default. */
          readonly onDelete?: "restrict";
          /** The condition on the row's fields, such as being unexpired, absent for always. */
          readonly while?: Condition;
          /** The dotted path to the digests in a JSON object, whose blobs undo can restore. */
          readonly path?: string;
      }
    | {
          /** Delete the row with its blob, never keeping the blob alive. */
          readonly onDelete: "cascade";
      };

/** Define the digest of a blob in the partition's blob store, kept alive unless it cascades. */
export function blob(name: string, options: BlobOptions = {}) {
    const column = text(name).validate(Digest);

    return new ColumnBuilder({ ...column.definition, blob: options });
}

/** Define the digests of blobs in the partition's blob store, kept alive by the row. */
export function blobs(name: string, options: Extract<BlobOptions, { onDelete?: "restrict" }> = {}) {
    const column = json(name, schema.array(Digest));

    return new ColumnBuilder({ ...column.definition, blob: options });
}

/** Define the digests of blobs in the partition's blob store by key, kept alive by the row. */
export function blobMap(
    name: string,
    options: Extract<BlobOptions, { onDelete?: "restrict" }> = {},
) {
    const column = json(name, schema.record(schema.string(), Digest));

    return new ColumnBuilder({ ...column.definition, blob: options });
}

/** Define text taking one of a set of strings, listed beside the column. */
export function textEnum<const Values extends readonly [string, ...string[]]>(
    name: string,
    values: Values,
): ColumnBuilder<ColumnDefinitionOf<Values[number], "text", Values[number]>> {
    const column = scalarColumn(name, "text", TEXT_TYPES, schema.literal(values));

    return new ColumnBuilder<ColumnDefinitionOf<Values[number], "text", Values[number]>>({
        ...column.definition,
        enumValues: values,
    });
}

/** Define an exact integer. */
export function integer(name: string): ColumnBuilder<ColumnDefinitionOf<number, "integer">> {
    const column = scalarColumn(
        name,
        "integer",
        { sqlite: "integer", postgresql: "bigint" },
        INTEGER,
    );

    // read PostgreSQL bigints, which drivers return as text or bigint
    return new ColumnBuilder({
        ...column.definition,
        decode: (value) =>
            stored(
                typeof value === "string" || typeof value === "bigint" ? Number(value) : value,
                "number",
                name,
            ),
    });
}

/** Define a double-precision number. */
export function real(name: string): ColumnBuilder<ColumnDefinitionOf<number, "real">> {
    return scalarColumn(name, "real", { sqlite: "real", postgresql: "double precision" }, REAL);
}

/** Define a boolean. */
export function boolean(name: string): ColumnBuilder<ColumnDefinitionOf<boolean, "boolean">> {
    const column = scalarColumn(
        name,
        "boolean",
        { sqlite: "integer", postgresql: "boolean" },
        BOOLEAN,
    );

    return new ColumnBuilder({
        ...column.definition,
        encode(value, dialect) {
            const checked = stored(value, "boolean", name);

            // store SQLite booleans as zero or one
            if (dialect === "sqlite") {
                return Number(checked);
            }
            // store native PostgreSQL booleans
            else if (dialect === "postgresql") {
                return checked;
            }
            // reject other dialects
            else {
                return assertNever(dialect);
            }
        },
        decode(value, dialect) {
            // read zero or one from SQLite
            if (dialect === "sqlite") {
                const bit = typeof value === "bigint" ? Number(value) : value;

                return stored(bit, "number", name) === 1;
            }
            // read native PostgreSQL booleans
            else if (dialect === "postgresql") {
                return stored(value, "boolean", name);
            }
            // reject other dialects
            else {
                return assertNever(dialect);
            }
        },
    });
}

/** What a JSON column keeps alive. */
export interface JsonOptions {
    /** The dotted path to the digests of blobs in an object, which undo can restore. */
    readonly blobs?: string;
    /** Whether the value is a log position, whose rows the history tables keep. */
    readonly isPosition?: true;
}

/** Define JSON validated on write and read back as stored, migrated as its schema changes. */
export function json<Value extends JsonValue>(
    name: string,
    validator: schema.Schema<Value>,
    options: JsonOptions = {},
): ColumnBuilder<ColumnDefinitionOf<Value, "json", Value>> {
    return new ColumnBuilder<ColumnDefinitionOf<Value, "json", Value>>({
        name,
        kind: "json",
        ...(options.blobs === undefined ? {} : { blob: { path: options.blobs } }),
        ...(options.isPosition === true ? { isPosition: true as const } : {}),
        types: { sqlite: "text", postgresql: "jsonb" },
        schema: validator,
        json: validator,
        nullable: true,
        toJson: (value) => value,
        fromJson: (value) => validator.parse(value),
        encode: (value) =>
            Array.isArray(value) && value.length === 0 ? "[]" : JSON.stringify(value),
        decode: (value, dialect) => {
            // read the stored JSON as its write validated it
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored JSON passed its write's validator
            return storedJson(value, dialect, name) as Value;
        },
    });
}

/** Read a JSON column's stored value as the driver returns it: SQLite's text parsed. */
function storedJson(value: unknown, dialect: Dialect, name: string): unknown {
    // parse SQLite JSON text
    if (dialect === "sqlite") {
        const raw = stored(value, "string", name);
        if (raw === "[]") {
            return [];
        }
        if (raw === "{}") {
            return {};
        }
        const parsed: unknown = JSON.parse(raw);

        return parsed;
    }
    // take parsed PostgreSQL JSON
    else if (dialect === "postgresql") {
        return value;
    }
    // reject other dialects
    else {
        return assertNever(dialect);
    }
}

/** Define a prefixed UUIDv7 or UUIDv8 identifier, whose JSON form is its text. */
export function identifier<const Prefix extends string>(
    name: string,
    prefix: Prefix | (() => Prefix),
): ColumnBuilder<ColumnDefinitionOf<Identifier<Prefix>, "text", string>> {
    const validator =
        typeof prefix === "function"
            ? schema.lazy(() => schema.identifier(prefix()))
            : schema.identifier(prefix);

    return new ColumnBuilder<ColumnDefinitionOf<Identifier<Prefix>, "text", string>>({
        name,
        kind: "text",
        types: { sqlite: "text", postgresql: "text" },
        schema: validator,
        json: validator,
        nullable: true,
        toJson: (value) => value,
        fromJson: (value) => validator.parse(value),
        encode: (value) => stored(value, "string", name),
        decode: (value) => {
            // read the stored text as its write validated it, refusing another type's identifier
            const read = stored(value, "string", name);
            const expected = typeof prefix === "function" ? prefix() : prefix;
            if (!read.startsWith(`${expected}-`)) {
                throw new TypeError(
                    `the database returned '${read}' for a '${expected}' identifier`,
                );
            }

            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored values passed their write's validator
            return read as Identifier<Prefix>;
        },
    });
}

/** Define bytes. */
export function binary(name: string): ColumnBuilder<ColumnDefinitionOf<Uint8Array, "binary">> {
    return new ColumnBuilder<ColumnDefinitionOf<Uint8Array, "binary">>({
        name,
        kind: "binary",
        types: { sqlite: "blob", postgresql: "bytea" },
        schema: BYTES,
        json: BASE64,
        nullable: true,
        toJson: (value) => value.toBase64(),
        fromJson: (value) => Uint8Array.fromBase64(TEXT.parse(value)),
        encode: (value) => stored(value, "bytes", name),
        decode(value) {
            // view driver buffers as plain bytes
            const bytes = stored(value, "bytes", name);

            return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        },
    });
}

/** Define an exact signed 64-bit integer. */
export function bigint(name: string): ColumnBuilder<ColumnDefinitionOf<bigint, "bigint">> {
    return new ColumnBuilder<ColumnDefinitionOf<bigint, "bigint">>({
        name,
        kind: "bigint",
        types: { sqlite: "integer", postgresql: "bigint" },
        schema: BIGINT,
        json: INTEGER_TEXT,
        nullable: true,
        toJson: (value) => value.toString(),
        fromJson: (value) => BIGINT.parse(BigInt(INTEGER_TEXT.parse(value))),
        encode: (value) => stored(value, "bigint", name),
        decode(value) {
            // reject integers that already lost precision
            if (typeof value === "number" && !Number.isSafeInteger(value)) {
                throw new RangeError("the database driver returned an inexact integer");
            }

            return stored(
                typeof value === "string" || typeof value === "number" ? BigInt(value) : value,
                "bigint",
                name,
            );
        },
    });
}

/** Define an exact decimal string. */
export function numeric(name: string): ColumnBuilder<ColumnDefinitionOf<string, "numeric">> {
    // read SQLite's arithmetic results as decimal text
    return scalarColumn(
        name,
        "numeric",
        { sqlite: "text", postgresql: "numeric" },
        DECIMAL,
        decimalText,
    );
}

/** Write a driver's number or exact integer as decimal text, leaving any other value. */
function decimalText(value: unknown): unknown {
    return typeof value === "number" || typeof value === "bigint" ? value.toString() : value;
}

/** Define a column whose JSON form, parameter and driver value are its validated value. */
function scalarColumn<
    Value extends string | number | boolean | null,
    Kind extends keyof typeof SCALAR_TYPES,
>(
    name: string,
    kind: Kind,
    types: Readonly<Record<Dialect, string>>,
    validator: schema.Schema<Value>,
    read: (value: unknown) => unknown = (value) => value,
): ColumnBuilder<ColumnDefinitionOf<Value, Kind, Value>> {
    return new ColumnBuilder<ColumnDefinitionOf<Value, Kind, Value>>({
        name,
        kind,
        types,
        schema: validator,
        json: validator,
        nullable: true,
        toJson: (value) => value,
        fromJson: (value) => validator.parse(value),
        encode: (value) => stored(value, SCALAR_TYPES[kind], name),
        decode: (value) => {
            // read the stored value as its write validated it
            const checked: unknown = stored(read(value), SCALAR_TYPES[kind], name);

            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored values passed their write's validator
            return checked as Value;
        },
    });
}

/** The JavaScript type of each driver value a column stores, by name. */
interface StoredTypes {
    /** Text. */
    readonly string: string;
    /** A double-precision number. */
    readonly number: number;
    /** A boolean. */
    readonly boolean: boolean;
    /** An exact integer. */
    readonly bigint: bigint;
    /** Bytes. */
    readonly bytes: Uint8Array;
}

/** Narrow a driver value to the type a column stores, refusing a value of another type. */
function stored<Type extends keyof StoredTypes>(
    value: unknown,
    type: Type,
    column: string,
): StoredTypes[Type] {
    // refuse a value of another type than the column stores, written or read
    if (!isStored(value, type)) {
        throw new TypeError(`column '${column}' stores a ${type}, not a '${typeof value}'`);
    }

    return value;
}

/** Decide whether a driver value has the type a column stores. */
function isStored<Type extends keyof StoredTypes>(
    value: unknown,
    type: Type,
): value is StoredTypes[Type] {
    return type === "bytes" ? value instanceof Uint8Array : typeof value === type;
}
