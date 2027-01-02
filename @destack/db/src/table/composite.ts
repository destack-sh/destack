import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { DatabaseError } from "../error/error.ts";
import { Condition, type JsonCondition } from "../query/condition.ts";
import type { Row } from "./row.ts";
import type { ColumnValue } from "./column.ts";
import type { Variant } from "./variant.ts";

/** The operators a composite takes beside a value, each on its identifying part. */
const PRESENCE = ["isNull", "isNotNull"] as const;

/** Where a value comes from: a write, or a condition of a query. */
export type ValueSource = "value" | "condition";

/** A value stored over several columns, as one composite or variant. */
export type Stored<Columns extends string = string> =
    | Composite<JsonObject, Columns>
    | Variant<JsonObject, Columns>;

/** Where a composite stores a part: a column, or the columns of a value within it. */
export type CompositePart<Columns extends string = string> = Columns | Stored<Columns>;

/** A row's columns as composites read them. */
export type StoredRow = Readonly<Record<string, JsonValue | ColumnValue | undefined>>;

/** A value stored over several columns, as SQLAlchemy's `composite()`, such as a reference. */
export class Composite<Value extends JsonObject = JsonObject, Columns extends string = string> {
    /** The schema each whole value meets. */
    readonly schema: schema.Schema<Value>;
    /** Where each stored part is: a column, or a value within this one, by part. */
    readonly parts: Readonly<Record<string, CompositePart<Columns>>>;
    /** The row's own column of each shared part, read and compared but never written. */
    readonly shared: Readonly<Record<string, string>>;
    /** Read the value of each part every row has, stored in no column, by part. */
    readonly #constants: Readonly<Record<string, () => string>>;
    /** The part whose absence is the value's absence, none for a value always present. */
    readonly key: string | undefined;
    /** The parts in the schema's order, the order a parse gives a value's keys. */
    readonly #order: readonly string[];
    /** The parts a call completes from the referred object when a value leaves them out. */
    readonly completed: readonly string[];
    /** The value written for each part a value leaves out, by part. */
    readonly defaults: Readonly<Record<string, JsonValue>>;
    /** The schema each whole value meets, as declared, read lazily for its parts. */
    readonly #shape: schema.Object<Record<string, schema.Schema<JsonValue | undefined>>>;
    /** The columns of the stored parts every value has, read once on the first write. */
    #required: readonly Columns[] | undefined;
    /** The schema each written value meets, built once on the first write. */
    #input: schema.Object<Record<string, schema.Schema<JsonValue | undefined>>> | undefined;
    /** The cached key column, resolved once on first read. */
    #keyColumn: Columns | undefined;
    /** The cached list of stored columns, resolved once on first read. */
    #columns: readonly Columns[] | undefined;
    /** The precompiled read steps in schema order, built once on first read. */
    #readSteps:
        | readonly {
              readonly part: string;
              readonly column: string | undefined;
              readonly nested: Stored<Columns> | undefined;
              readonly constant: string | undefined;
          }[]
        | undefined;

    /** Store a value's parts in columns, some shared with the row, its constants in none. */
    constructor(definition: {
        readonly schema: schema.Schema<Value> &
            schema.Object<Record<string, schema.Schema<JsonValue | undefined>>>;
        readonly parts: { readonly [Part in keyof Value & string]?: CompositePart<Columns> };
        readonly shared?: { readonly [Part in keyof Value & string]?: string };
        readonly constants?: { readonly [Part in keyof Value & string]?: () => string };
        readonly completed?: readonly (keyof Value & string)[];
        readonly defaults?: Readonly<Record<string, JsonValue>>;
        readonly key?: keyof Value & string;
    }) {
        // keep the parts stored in a column, and the constants every row shares
        this.schema = definition.schema;
        this.parts = Object.fromEntries(
            Object.entries(definition.parts).flatMap(([part, column]) =>
                column === undefined ? [] : [[part, column]],
            ),
        );
        this.shared = Object.fromEntries(
            Object.entries(definition.shared ?? {}).flatMap(([part, column]) =>
                column === undefined ? [] : [[part, column]],
            ),
        );
        this.#constants = Object.fromEntries(
            Object.entries(definition.constants ?? {}).flatMap(([part, read]) =>
                read === undefined ? [] : [[part, read]],
            ),
        );
        this.key = definition.key;
        this.#order = Object.keys(definition.schema.shape);
        this.completed = definition.completed ?? [];
        this.defaults = definition.defaults ?? {};
        this.#shape = definition.schema;
    }

    /** Read the schema of written values: the parts a write fills in are optional. */
    get input(): schema.Object<Record<string, schema.Schema<JsonValue | undefined>>> {
        // make each shared, constant and completed part optional, before the constants resolve
        if (this.#input === undefined) {
            const omitted = [
                ...Object.keys(this.shared),
                ...Object.keys(this.#constants),
                ...this.completed,
            ];
            const optional = Object.fromEntries(
                omitted.map((part) => [
                    part,
                    present(this.#shape.shape[part], `the part ${part}`).exactOptional(),
                ]),
            );

            // take each value within as it is written, as optional as the whole value takes it
            const within = Object.fromEntries(
                Object.entries(this.parts).flatMap(([part, column]) => {
                    // skip a part stored in a column, whose schema may resolve its target later
                    if (typeof column === "string") {
                        return [];
                    }

                    // take a nested value as optional as its part
                    const shape = present(this.#shape.shape[part], `the part ${part}`);
                    const isOptional = schema.isOptional(shape);

                    return [[part, isOptional ? column.input.exactOptional() : column.input]];
                }),
            );

            // let a value leave out each part with a default
            const written = { ...this.#shape.shape, ...within, ...optional };
            const defaulted = Object.fromEntries(
                Object.keys(this.defaults).map((part) => [
                    part,
                    present(written[part], `the part ${part}`).exactOptional(),
                ]),
            );
            this.#input = this.#shape.extend({ ...within, ...optional, ...defaulted });
        }

        return this.#input;
    }

    /** The value of each part every row has, stored in no column, by part. */
    get constants(): Readonly<Record<string, string>> {
        return Object.fromEntries(
            Object.entries(this.#constants).map(([part, read]) => [part, read()]),
        );
    }

    /** Read the column whose absence is the value's absence. */
    get keyColumn(): Columns {
        // key a value by its key part's column, or the key column of the value stored there
        if (this.#keyColumn === undefined) {
            const part = this.parts[present(this.key, "the key part of a composite")];
            if (part === undefined) {
                throw new TypeError(`composite part '${this.key}' is invalid: stored in no column`);
            }
            this.#keyColumn = typeof part === "string" ? part : part.keyColumn;
        }

        return this.#keyColumn;
    }

    /** List the columns the value is stored in, each value within it by its own. */
    get columns(): readonly Columns[] {
        this.#columns ??= Object.values(this.parts).flatMap((part) =>
            typeof part === "string" ? [part] : part.columns,
        );

        return this.#columns;
    }

    /** List the row's own columns the value reads its shared parts from, those within too. */
    get sharedColumns(): readonly string[] {
        return [
            ...Object.values(this.shared),
            ...Object.values(this.parts).flatMap((part) =>
                typeof part === "string" ? [] : part.sharedColumns,
            ),
        ];
    }

    /** Read the value a row stores, null where its key part is. */
    read(row: StoredRow): Value | null {
        // read nothing for an absent value
        if (this.key !== undefined) {
            const key = row[this.keyColumn];
            if (key === null || key === undefined) {
                return null;
            }
        }

        // build the flat read steps once, then fill the result object directly
        this.#readSteps ??= this.#buildReadSteps();
        const result: Record<string, unknown> = {};
        for (const step of this.#readSteps) {
            const value =
                step.constant ??
                (step.column !== undefined
                    ? row[step.column]
                    : step.nested !== undefined
                      ? step.nested.read(row)
                      : undefined);
            if (value !== null && value !== undefined) {
                result[step.part] = value;
            }
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored parts met the schema when written
        return result as Value;
    }

    /** Precompute the ordered read steps for `read(row)`. */
    #buildReadSteps() {
        const constants = this.constants;

        return this.#order.map((part) => {
            const target = this.parts[part] ?? this.shared[part];

            return {
                part,
                column: typeof target === "string" ? target : undefined,
                nested: typeof target === "string" ? undefined : target,
                constant: constants[part],
            };
        });
    }

    /** List the columns every value stores a part in, each required value within it by its own. */
    get required(): readonly Columns[] {
        // read the parts every value has once, as a reference's schema reads its target lazily
        this.#required ??= Object.entries(this.parts).flatMap(([part, column]) => {
            // leave out a part its schema lets a value omit or hold null
            const shape = this.#shape.shape[part];
            const isEmptiable =
                shape === undefined || schema.isOptional(shape) || shape.safeParse(null).success;

            return isEmptiable ? [] : typeof column === "string" ? [column] : column.required;
        });

        return this.#required;
    }

    /** Refuse a written row that stores the value's key without a part every value has. */
    requireStored(name: string, row: Readonly<Record<string, unknown>>): void {
        // check a row that writes the key alone, as no key is no value
        if (this.key !== undefined) {
            const key = row[this.keyColumn];
            if (key === null || key === undefined) {
                return;
            }
        }

        // refuse each required column the row leaves empty
        const missing = this.required.find(
            (column) => row[column] === null || row[column] === undefined,
        );
        if (missing !== undefined) {
            throw new TypeError(
                `value of '${name}' is invalid: its column '${missing}' is missing`,
            );
        }

        // refuse a value within whose own parts are incomplete
        for (const [part, column] of Object.entries(this.parts)) {
            if (typeof column !== "string") {
                column.requireStored(`${name}.${part}`, row);
            }
        }
    }

    /** Read the check each variant within the value puts on a row, by the variant's kind column. */
    get checks(): Readonly<Record<string, JsonCondition>> {
        return Object.fromEntries(
            Object.values(this.parts).flatMap((part) =>
                typeof part === "string" ? [] : Object.entries(part.checks),
            ),
        );
    }

    /** Write a value into its columns, refusing a changed constant or shared part. */
    write(
        name: string,
        value: JsonValue | undefined,
        row: Readonly<Record<string, unknown>> = {},
    ): Row {
        // clear every column for no value
        if (value === null || value === undefined) {
            const cleared: Record<string, null> = {};
            for (const column of this.columns) {
                cleared[column] = null;
            }

            return cleared;
        }

        // fill in the defaults, and refuse a shared part other than the row's
        const given = { ...this.defaults, ...this.#given("value", name, value) };
        for (const [part, column] of Object.entries(this.shared)) {
            const owned = row[column];
            const found = given[part];
            if (owned !== undefined && found !== undefined && found !== owned) {
                throw new TypeError(
                    `value of '${name}' is invalid: its '${part}' must be the row's ${JSON.stringify(owned)}`,
                );
            }
        }

        // build stored parts for schema validation without intermediate entries arrays
        const stored: Record<string, JsonValue> = { ...this.constants };
        for (const part in given) {
            if (Object.hasOwn(given, part) && !Object.hasOwn(this.shared, part)) {
                const entry = given[part];
                if (entry !== undefined) {
                    stored[part] = entry;
                }
            }
        }
        this.input.parse(stored);

        // write each part directly into the output row
        const written: Record<string, Row[string]> = {};
        for (const [part, column] of Object.entries(this.parts)) {
            if (typeof column === "string") {
                written[column] = given[part] ?? null;
            } else {
                Object.assign(written, column.write(`${name}.${part}`, given[part], row));
            }
        }

        return written;
    }

    /** Report whether a condition compares the value itself, not its related object. */
    compares(entry: JsonValue): boolean {
        // compare an object of parts and operators, else leave a relation's condition to the relation
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
            return false;
        }
        const operators = new Set<string>([...PRESENCE, "in"]);

        return Object.keys(entry).every(
            (name) =>
                operators.has(name) ||
                Object.hasOwn(this.parts, name) ||
                Object.hasOwn(this.shared, name) ||
                Object.hasOwn(this.#constants, name),
        );
    }

    /** Write a condition on the value as conditions on its columns. */
    condition(name: string, entry: JsonValue): JsonCondition {
        // read the presence operator, if any
        const operators: Readonly<Record<string, JsonValue | undefined>> =
            typeof entry === "object" && entry !== null && !Array.isArray(entry)
                ? JsonValue.object(entry)
                : {};
        const presence = PRESENCE.find((operator) => operators[operator] !== undefined);

        // refuse a presence operator other than true, which conditions do not take
        if (presence !== undefined && operators[presence] !== true) {
            throw Composite.refusal("condition", name, `'${presence}' must be true`);
        }
        // match an absent or present value by its key part
        else if (presence !== undefined) {
            return { [this.keyColumn]: { [presence]: true } };
        }

        // match one of several values
        const among = operators["in"];
        if (Array.isArray(among)) {
            return { OR: among.map((each: JsonValue) => this.#equal(name, each)) };
        }

        // match a whole value, or the parts given of one
        return this.#equal(name, entry);
    }

    /** Read the column storing a part by its dotted path, such as `start.shape.id`. */
    column(path: string): string | undefined {
        // take a column of this value, or follow the path into a value within
        const [part = path, ...rest] = path.split(".");
        const found = this.parts[part] ?? this.shared[part];
        if (found === undefined) {
            return undefined;
        } else if (typeof found === "string") {
            return rest.length === 0 ? found : undefined;
        } else {
            return rest.length === 0 ? undefined : found.column(rest.join("."));
        }
    }

    /** Read the dotted path of the part stored in a column, absent for another column. */
    locate(column: string): string | undefined {
        for (const [part, found] of Object.entries(this.parts)) {
            // take a column of this value, or the path within a value stored here
            if (found === column) {
                return part;
            } else if (typeof found !== "string") {
                const within = found.locate(column);
                if (within !== undefined) {
                    return `${part}.${within}`;
                }
            }
        }

        return undefined;
    }

    /** Write a condition on a column as one on the value, absent for another column. */
    compare(column: string, entry: JsonValue): JsonObject | undefined {
        for (const [part, found] of Object.entries(this.parts)) {
            // compare a column of this value, or a column of a value within
            if (found === column) {
                return { [part]: entry };
            } else if (typeof found !== "string") {
                const within = found.compare(column, entry);
                if (within !== undefined) {
                    return { [part]: within };
                }
            }
        }

        return undefined;
    }

    /** Write equality on a whole value's parts, an absent one as null, else on the parts given. */
    #equal(name: string, value: JsonValue): JsonCondition {
        // compare each stored part given, and an absent part as null for a whole value
        const given = this.#given("condition", name, value);
        const isWhole = this.schema.safeParse({ ...this.constants, ...given }).success;
        let isSimple = true;
        const simple: Record<string, JsonCondition[string]> = {};
        const matched: Record<string, JsonValue> = {};
        const within: JsonCondition[] = [];
        for (const [part, column] of Object.entries({ ...this.shared, ...this.parts })) {
            // compare a value within by its own condition, a whole absent one as absent
            const each = given[part];
            if (typeof column !== "string") {
                if (each !== undefined) {
                    within.push(column.condition(`${name}.${part}`, each));
                } else if (isWhole) {
                    within.push({ [column.keyColumn]: { isNull: true } });
                }
            }
            // compare a column by the part's value, an absent one of a whole value as null
            else if (each !== undefined) {
                matched[column] = each;
                if (
                    typeof each === "string" ||
                    typeof each === "number" ||
                    typeof each === "boolean"
                ) {
                    simple[column] = each;
                } else {
                    isSimple = false;
                }
            } else if (isWhole) {
                matched[column] = { isNull: true };
                simple[column] = { isNull: true };
            }
        }

        // skip full condition schema parsing when every matched part is a scalar or null check
        const columns = isSimple ? simple : Condition.schema.parse(matched);

        return within.length === 0 ? columns : { ...columns, AND: within };
    }

    /** Read a value's parts, refusing a value that is no object or changes a constant part. */
    #given(
        source: ValueSource,
        name: string,
        value: JsonValue,
    ): Readonly<Record<string, JsonValue | undefined>> {
        const given = Composite.object(source, name, value);
        for (const [part, constant] of Object.entries(this.constants)) {
            const found = given[part];
            if (found !== undefined && found !== constant) {
                const shown = typeof found === "string" ? found : JSON.stringify(found);
                throw Composite.refusal(
                    source,
                    name,
                    `its '${part}' must be '${constant}', not '${shown}'`,
                );
            }
        }

        return given;
    }

    /** Read a composite value as an object, refusing anything else. */
    static object(
        source: ValueSource,
        name: string,
        value: JsonValue,
    ): Readonly<Record<string, JsonValue | undefined>> {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            throw Composite.refusal(source, name, "must be an object");
        }
        if (Composite.isFlatObject(value)) {
            return value;
        }

        return JsonValue.object(value);
    }

    /** Describe an invalid value: a caller's wrong query in a condition, else a wrong write. */
    static refusal(source: ValueSource, name: string, reason: string): Error {
        const message = `${source} of '${name}' is invalid: ${reason}`;

        return source === "condition"
            ? DatabaseError.of("QUERY_INVALID", message)
            : new TypeError(message);
    }

    /** Report whether a value is a flat JSON object. */
    static isFlatObject(value: unknown): value is JsonObject {
        // require a plain object
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return false;
        }
        const prototype: unknown = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) {
            return false;
        }

        // require scalar fields
        for (const key in value) {
            if (!Object.hasOwn(value, key)) {
                continue;
            }
            const entry: unknown = Reflect.get(value, key);
            if (
                entry !== null &&
                entry !== undefined &&
                typeof entry !== "string" &&
                typeof entry !== "boolean" &&
                !(typeof entry === "number" && Number.isFinite(entry))
            ) {
                return false;
            }
        }

        return true;
    }
}
