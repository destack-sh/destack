import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { Condition, type JsonCondition } from "../query/condition.ts";
import type { Row } from "./row.ts";
import type { ColumnValue } from "./column.ts";

/** The operators a composite takes beside a value, each on its identifying part. */
const PRESENCE = ["isNull", "isNotNull"] as const;

/** A value stored over several columns, as SQLAlchemy's `composite()`, such as a reference. */
export class Composite<Value extends JsonObject = JsonObject, Columns extends string = string> {
    /** The schema each whole value meets. */
    readonly schema: schema.Schema<Value>;
    /** The schema each written value meets, its shared parts and constants optional. */
    readonly input: schema.Schema<JsonObject>;
    /** The column of each stored part, by part. */
    readonly parts: Readonly<Record<string, Columns>>;
    /** The row's own column of each shared part, read and compared but never written. */
    readonly shared: Readonly<Record<string, string>>;
    /** Read the value of each part every row has, stored in no column, by part. */
    readonly #constants: () => Readonly<Record<string, string>>;
    /** The part whose absence is the value's absence. */
    readonly key: string;
    /** The parts in the schema's order, the order a parse gives a value's keys. */
    readonly #order: readonly string[];
    /** The parts a call completes from the referred object when a value leaves them out. */
    readonly completed: readonly string[];
    /** The schema each whole value meets, as declared, read lazily for its parts. */
    readonly #shape: schema.Object<Record<string, schema.Schema<JsonValue>>>;
    /** The columns of the stored parts every value has, read once on the first write. */
    #required: readonly Columns[] | undefined;

    /** Store a value's parts in columns, some shared with the row, its constants in none. */
    constructor(definition: {
        readonly schema: schema.Schema<Value> &
            schema.Object<Record<string, schema.Schema<JsonValue>>>;
        readonly parts: { readonly [Part in keyof Value & string]?: Columns };
        readonly shared?: { readonly [Part in keyof Value & string]?: string };
        readonly constants?: () => Readonly<Record<string, string>>;
        readonly completed?: readonly (keyof Value & string)[];
        readonly key: keyof Value & string;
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
        this.#constants = definition.constants ?? (() => ({}));
        this.key = definition.key;
        this.#order = Object.keys(definition.schema.shape);
        this.completed = definition.completed ?? [];
        this.#shape = definition.schema;

        // make each shared, constant and completed part optional, once the type resolves its constants
        this.input = schema.lazy(() => {
            const omitted = [
                ...Object.keys(this.shared),
                ...Object.keys(this.constants),
                ...this.completed,
            ];
            const optional = Object.fromEntries(
                omitted.map((part) => [
                    part,
                    present(definition.schema.shape[part], `the part ${part}`).exactOptional(),
                ]),
            );

            return definition.schema.extend(optional);
        });
    }

    /** The value of each part every row has, stored in no column, by part. */
    get constants(): Readonly<Record<string, string>> {
        return this.#constants();
    }

    /** Read the column whose absence is the value's absence. */
    get keyColumn(): Columns {
        return this.#column(this.key);
    }

    /** List the columns the value is stored in. */
    get columns(): readonly Columns[] {
        return Object.values(this.parts);
    }

    /** Read the value a row stores, null where its key part is. */
    read(row: Readonly<Record<string, JsonValue | ColumnValue | undefined>>): Value | null {
        // read nothing for an absent value
        const key = row[this.keyColumn];
        if (key === null || key === undefined) {
            return null;
        }

        // gather the parts in the schema's order, leaving out an absent optional one
        const columns: Readonly<Record<string, string>> = { ...this.shared, ...this.parts };
        const { constants } = this;
        const parts = this.#order.flatMap((part) => {
            const column = columns[part];
            const value = constants[part] ?? (column === undefined ? undefined : row[column]);

            return value === null || value === undefined ? [] : [[part, value]];
        });

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored parts met the schema when written
        return Object.fromEntries(parts) as Value;
    }

    /** Refuse a written row that stores the value's key without a part every value has. */
    requireStored(name: string, row: Readonly<Record<string, unknown>>): void {
        // check a row that writes the key alone, as no key is no value
        const key = row[this.keyColumn];
        if (key === null || key === undefined) {
            return;
        }

        // read the parts every value has once, as a reference's schema reads its target lazily
        this.#required ??= Object.entries(this.parts).flatMap(([part, column]) => {
            // leave out a part its schema lets a value omit or hold null
            const shape = this.#shape.shape[part];
            const isEmptiable =
                shape === undefined || schema.isOptional(shape) || shape.safeParse(null).success;

            return isEmptiable ? [] : [column];
        });

        // refuse each required column the row leaves empty
        const missing = this.#required.find(
            (column) => row[column] === null || row[column] === undefined,
        );
        if (missing !== undefined) {
            throw new TypeError(
                `value of '${name}' is invalid: its column '${missing}' is missing`,
            );
        }
    }

    /** Write a value into its columns, refusing a changed constant or shared part. */
    write(
        name: string,
        value: JsonValue | undefined,
        row: Readonly<Record<string, unknown>> = {},
    ): Row {
        // clear every column for no value
        if (value === null || value === undefined) {
            return Object.fromEntries(this.columns.map((column) => [column, null]));
        }

        // refuse a shared part other than the row's
        const given = this.#given(name, value);
        for (const [part, column] of Object.entries(this.shared)) {
            const owned = row[column];
            const found = given[part];
            if (owned !== undefined && found !== undefined && found !== owned) {
                throw new TypeError(
                    `value of '${name}' is invalid: its '${part}' must be the row's ${JSON.stringify(owned)}`,
                );
            }
        }

        // take each stored part of a valid value that keeps the constant ones
        const stored = Object.fromEntries(
            Object.entries(given).filter(([part]) => !Object.hasOwn(this.shared, part)),
        );
        this.input.parse({ ...this.constants, ...stored });

        return Object.fromEntries(
            Object.entries(this.parts).map(([part, column]) => [column, given[part] ?? null]),
        );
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
                Object.hasOwn(this.constants, name),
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
            throw new TypeError(`condition of '${name}' is invalid: '${presence}' must be true`);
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

    /** Write equality on a whole value's parts, an absent one as null, else on the parts given. */
    #equal(name: string, value: JsonValue): JsonCondition {
        // compare each stored part given, and an absent part as null for a whole value
        const given = this.#given(name, value);
        const isWhole = this.schema.safeParse({ ...this.constants, ...given }).success;
        let isSimple = true;
        const simple: Record<string, JsonCondition[string]> = {};
        const matched: Record<string, JsonValue> = {};
        for (const [part, column] of Object.entries({ ...this.shared, ...this.parts })) {
            const each = given[part];
            if (each !== undefined) {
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
        return isSimple ? simple : Condition.schema.parse(matched);
    }

    /** Read a value's parts, refusing a value that is no object or changes a constant part. */
    #given(name: string, value: JsonValue): Readonly<Record<string, JsonValue | undefined>> {
        const given = Composite.#object(name, value);
        for (const [part, constant] of Object.entries(this.constants)) {
            const found = given[part];
            if (found !== undefined && found !== constant) {
                const shown = typeof found === "string" ? found : JSON.stringify(found);
                throw new TypeError(
                    `value of '${name}' is invalid: its '${part}' must be '${constant}', not '${shown}'`,
                );
            }
        }

        return given;
    }

    /** Read the column of a stored part. */
    #column(part: string): Columns {
        const column = this.parts[part];
        if (column === undefined) {
            throw new TypeError(`composite part '${part}' is invalid: stored in no column`);
        }

        return column;
    }

    /** Read a composite value as an object, refusing anything else. */
    static #object(
        name: string,
        value: JsonValue,
    ): Readonly<Record<string, JsonValue | undefined>> {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            throw new TypeError(`value of '${name}' is invalid: must be an object`);
        }

        return JsonValue.object(value);
    }
}
