import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { Condition, type JsonCondition } from "../query/condition.ts";
import type { Row } from "./row.ts";
import { Composite, type StoredRow, type ValueSource } from "./composite.ts";

/** The operators a variant takes beside a value, each on its kind. */
const PRESENCE = ["isNull", "isNotNull"] as const;

/** A value of one of several kinds, a tagged union: its kind in a column, its parts in others. */
export class Variant<Value extends JsonObject = JsonObject, Columns extends string = string> {
    /** The schema each whole value meets: one object per kind, told apart by the tag. */
    readonly schema: schema.Schema<Value>;
    /** The part naming the value's kind, such as `kind`. */
    readonly tag: string;
    /** The column storing the value's kind, whose absence is the value's absence. */
    readonly keyColumn: Columns;
    /** The parts of each kind, by kind. */
    readonly members: Readonly<Record<string, Composite<JsonObject, Columns>>>;
    /** The schema each written value meets, built once on the first write. */
    #input: schema.Schema<JsonObject> | undefined;

    /** Store a value's kind in a column and each kind's parts in the columns of its member. */
    constructor(definition: {
        readonly schema: schema.Schema<Value>;
        readonly tag: string;
        readonly column: Columns;
        readonly members: Readonly<Record<string, Composite<JsonObject, Columns>>>;
    }) {
        // store the kind in its column, and each kind's parts in its member's
        this.schema = definition.schema;
        this.tag = definition.tag;
        this.keyColumn = definition.column;
        this.members = definition.members;
    }

    /** Read the schema of written values: the kind, then its member as it is written. */
    get input(): schema.Schema<JsonObject> {
        // tell the written kinds apart by the tag, once the members resolve their inputs
        if (this.#input === undefined) {
            const [first, ...rest] = Object.entries(this.members).map(([kind, member]) =>
                schema.object({ [this.tag]: schema.literal(kind) }).extend(member.input.shape),
            );
            this.#input = schema.discriminatedUnion(this.tag, [present(first, "a kind"), ...rest]);
        }

        return this.#input;
    }

    /** List the columns the value is stored in: its kind's, then each member's. */
    get columns(): readonly Columns[] {
        return [this.keyColumn, ...Object.values(this.members).flatMap((member) => member.columns)];
    }

    /** List the row's own columns each kind's members read their shared parts from. */
    get sharedColumns(): readonly string[] {
        return Object.values(this.members).flatMap((member) => member.sharedColumns);
    }

    /** List the columns every value stores a part in: its kind's alone, whatever the kind. */
    get required(): readonly Columns[] {
        return [this.keyColumn];
    }

    /** Read the value a row stores, null where its kind is. */
    read(row: StoredRow): Value | null {
        // read nothing for an absent value
        const kind = row[this.keyColumn];
        if (kind === null || kind === undefined) {
            return null;
        }

        // read the kind's parts after the kind
        const [, member] = this.#member("value", "stored value", kind);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- stored parts met the schema when written
        return { [this.tag]: kind, ...member.read(row) } as Value;
    }

    /** Refuse a written row that stores a kind without a part every value of that kind has. */
    requireStored(name: string, row: Readonly<Record<string, unknown>>): void {
        // check a row that writes a kind, as no kind is no value
        const kind = row[this.keyColumn];
        if (kind === null || kind === undefined) {
            return;
        }

        // refuse each required column of the kind the row leaves empty
        const [, member] = this.#member("value", name, kind);
        member.requireStored(name, row);
    }

    /** Read the check each variant puts on a row, this one's and those within, by kind column. */
    get checks(): Readonly<Record<string, JsonCondition>> {
        // store no parts without a kind
        const all = this.columns.map((column) => ({ [column]: { isNull: true } }));
        const kinds = Object.entries(this.members).map(([kind, member]) => {
            // store a kind with each part it requires, and no other kind's parts
            const others = Object.entries(this.members).flatMap(([other, each]) =>
                other === kind ? [] : each.columns,
            );

            return {
                AND: [
                    { [this.keyColumn]: kind },
                    ...member.required.map((column) => ({ [column]: { isNotNull: true } })),
                    ...others.map((column) => ({ [column]: { isNull: true } })),
                ],
            };
        });
        const within = Object.values(this.members).flatMap((member) =>
            Object.entries(member.checks),
        );

        return Object.fromEntries([[this.keyColumn, { OR: [{ AND: all }, ...kinds] }], ...within]);
    }

    /** Write a value into its columns, clearing every other kind's. */
    write(
        name: string,
        value: JsonValue | undefined,
        row: Readonly<Record<string, unknown>> = {},
    ): Row {
        // clear every column for no value
        const cleared = Object.fromEntries(this.columns.map((column) => [column, null]));
        if (value === null || value === undefined) {
            return cleared;
        }

        // write a valid value's kind and its kind's parts over the cleared columns
        const { [this.tag]: tag, ...parts } = Composite.object("value", name, value);
        const [kind, member] = this.#member("value", name, tag);
        this.input.parse(value);

        return {
            ...cleared,
            [this.keyColumn]: kind,
            ...member.write(name, parts, row),
        };
    }

    /** Report whether a condition compares the value itself, its kind or its parts. */
    compares(entry: JsonValue): boolean {
        // compare an object of the kind, parts and operators
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
            return false;
        }
        const operators = new Set<string>([...PRESENCE, "in", this.tag]);

        return Object.keys(entry).every(
            (name) =>
                operators.has(name) ||
                Object.values(this.members).some((member) => Object.hasOwn(member.parts, name)),
        );
    }

    /** Write a condition on the value as conditions on its columns. */
    condition(name: string, entry: JsonValue): JsonCondition {
        // read the presence operator, if any
        const operators = Composite.object("condition", name, entry);
        const presence = PRESENCE.find((operator) => operators[operator] !== undefined);

        // refuse a presence operator other than true, which conditions do not take
        if (presence !== undefined && operators[presence] !== true) {
            throw Composite.refusal("condition", name, `'${presence}' must be true`);
        }
        // match an absent or present value by its kind
        else if (presence !== undefined) {
            return { [this.keyColumn]: { [presence]: true } };
        }

        // match one of several values
        const among = operators["in"];
        if (Array.isArray(among)) {
            return { OR: among.map((each: JsonValue) => this.#equal(name, each)) };
        }

        // match a value of one kind, or the kind alone
        return this.#equal(name, entry);
    }

    /** Read the column storing a part by its dotted path: the kind, or the part of one kind. */
    column(path: string): string | undefined {
        // take the kind's column
        if (path === this.tag) {
            return this.keyColumn;
        }

        // take the part of the one kind that has it, refusing a part several kinds have
        const [part = path] = path.split(".");
        const found = Object.values(this.members).filter((member) =>
            Object.hasOwn(member.parts, part),
        );
        if (found.length > 1) {
            throw new TypeError(`part '${path}' is invalid: several kinds have it`);
        }

        return found[0]?.column(path);
    }

    /** Read the dotted path of the part stored in a column, absent for another column. */
    locate(column: string): string | undefined {
        // take the kind, else the part of the kind storing the column
        if (column === this.keyColumn) {
            return this.tag;
        }

        return Object.values(this.members)
            .map((member) => member.locate(column))
            .find((path) => path !== undefined);
    }

    /** Write a condition on a column as one on the value, with the kind storing it. */
    compare(column: string, entry: JsonValue): JsonObject | undefined {
        // compare the kind itself
        if (column === this.keyColumn) {
            return { [this.tag]: entry };
        }

        // compare a part of the kind storing the column
        for (const [kind, member] of Object.entries(this.members)) {
            const within = member.compare(column, entry);
            if (within !== undefined) {
                return { [this.tag]: kind, ...within };
            }
        }

        return undefined;
    }

    /** Write equality on a value's kind and its given parts, or a condition on the kind alone. */
    #equal(name: string, value: JsonValue): JsonCondition {
        // compare the kind alone, as a value or with operators
        const { [this.tag]: tag, ...parts } = Composite.object("condition", name, value);
        if (Object.keys(parts).length === 0 && tag !== undefined) {
            return Condition.schema.parse({ [this.keyColumn]: tag });
        }

        // compare the parts of one named kind
        const [kind, member] = this.#member("condition", name, tag);

        return { AND: [{ [this.keyColumn]: kind }, member.condition(name, JsonValue.of(parts))] };
    }

    /** Read a kind and its member, refusing an unknown kind. */
    #member(
        source: ValueSource,
        name: string,
        kind: unknown,
    ): readonly [string, Composite<JsonObject, Columns>] {
        const member = typeof kind === "string" ? this.members[kind] : undefined;
        if (typeof kind !== "string" || member === undefined) {
            const kinds = Object.keys(this.members).join("', '");
            throw Composite.refusal(source, name, `its '${this.tag}' must be one of '${kinds}'`);
        }

        return [kind, member];
    }
}
