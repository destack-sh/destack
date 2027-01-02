import { SQL, sql, type SQLWrapper } from "../sql/index.ts";
import type { QueryOptions } from "../query/option.ts";
import type { Statement } from "../query/statement.ts";
import {
    bigint,
    binary,
    boolean,
    Column,
    integer,
    json,
    numeric,
    real,
    text,
    type ColumnBuilder,
    type ColumnDefinition,
    type ColumnKind,
    type ColumnValue,
    type ValueOf,
    ElementKey,
} from "./column.ts";
import { check, ForeignKey, Index, Unique, type TableConstraint } from "./constraint.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { ModuleMetadata, PACKAGE, type PackageVersion } from "@destack/package";
import {
    mapValues,
    present,
    schema,
    Edition,
    type JsonObject,
    JsonValue,
    skipUnknown,
} from "@destack/schema";
import { Expression } from "../expression/expression.ts";
import {
    COMPARISONS,
    Condition,
    FieldReference,
    type OpenCondition,
    type Scalar,
} from "../query/condition.ts";
import { Composite, type Stored } from "./composite.ts";
import type { Variant } from "./variant.ts";
import { qualify } from "./namespace.ts";
import type { ChangeRetention } from "../log/description.ts";
import { MultikeyIndex, type EntryTable, type MultikeyName } from "../multikey/multikey.ts";
import { FullTextIndex } from "../search/fulltext.ts";
import { DatabaseError } from "../error/error.ts";
import type { ColumnDescription, TableDescription } from "./description.ts";
import type { TableState } from "../migration/state.ts";
import type { Row } from "./row.ts";
import { recordShape, type Shape } from "./schema.ts";

/** The key of a table's declaration, shared by every copy of this module. */
export const TABLE = Symbol.for("destack.table");

/** The column builder of each described kind. */
const COLUMNS: Readonly<Record<ColumnDescription["kind"], (name: string) => ColumnBuilder>> = {
    text: (name) => text(name),
    integer,
    real,
    boolean,
    json: (name) => json(name, schema.json()),
    binary,
    bigint,
    numeric,
};

/** The column builder of each kind, which a described table builds its columns by. */
const DESCRIBED_COLUMNS: Readonly<Record<ColumnKind, (name: string) => ColumnBuilder>> = {
    text,
    integer,
    real,
    boolean,
    json: (name) => json(name, schema.json()),
    binary,
    bigint,
    numeric,
};

/** One logical SQL table: its columns as properties, and its definition under {@link TABLE}. */
export class Table<
    Name extends string = string,
    Columns extends ColumnMap = ColumnMap,
    Constraints extends readonly TableConstraint[] = readonly TableConstraint[],
> implements SQLWrapper {
    /** The table's identity, columns and declaration. */
    readonly [TABLE]: TableDefinition<Name, Columns, Constraints>;
    /** The selected application record type. */
    declare readonly $inferSelect: Select<Table<Name, Columns>>;
    /** The inserted application record type. */
    declare readonly $inferInsert: Insert<Table<Name, Columns>>;

    /** Create the table. */
    constructor(
        identity: {
            readonly package: PackageVersion;
            readonly name: Name;
            readonly sqlName: string;
        },
        columns: Columns,
        declaration: TableDeclaration,
        options: {
            readonly tree?: TreeColumns;
            readonly source?: Table;
            readonly state?: TableState;
        } = {},
    ) {
        this[TABLE] = new TableDefinition<Name, Columns, Constraints>(
            this,
            identity,
            columns,
            declaration,
            options,
        );
    }

    /** Build the table a description describes, each column under its SQL name. */
    static from(description: TableDescription, owner: PackageVersion): Table {
        // build each described column by its kind, under its SQL name
        const builders = Object.fromEntries(
            description.columns.map((column) => [
                column.name,
                DESCRIBED_COLUMNS[column.kind](column.name),
            ]),
        );
        const columns = attachColumns(description.name, builders);
        const identity = { package: owner, name: description.name, sqlName: description.name };
        const table = new Table(identity, columns, {
            constraints: () => [],
            composites: {},
            retention: "none",
            restore: "all",
            expiry: undefined,
            isAppendOnly: false,
            window: undefined,
            generation: undefined,
            moved: {},
            convert: {},
            dependents: [],
            tags: undefined,
            parents: [],
            predefined: [],
            fullText: undefined,
            globalIndexes: () => [],
        });

        return Object.assign(table, columns);
    }

    /** List a table's dependents among some tables, its tagged children included. */
    static dependents(table: Table, tables: Iterable<Table>): Dependent[] {
        // add the tagged children
        const { tags, dependents } = table[TABLE];
        if (tags === undefined) {
            return [...dependents];
        }
        const listed = new Set(dependents.map((dependent) => dependent.from()));
        const parented = [...tables].flatMap((child) => {
            // depend by each key once, however many tags the table has of it
            const parents = (listed.has(child) ? [] : child[TABLE].parents).filter((parent) =>
                Parent.matches(parent, tags.names),
            );
            const distinct = parents.filter(
                ({ key }, index) => parents.findIndex((parent) => parent.key === key) === index,
            );

            return distinct.map((parent) => ({
                from: () => child,
                key: parent.key,
                where: tags.where,
                onDelete: parent.onDelete,
            }));
        });

        return [...dependents, ...parented];
    }

    /** Add to tables those their dependents cascade into. */
    static affected(tables: Iterable<Table>): Set<Table> {
        const closed = new Set(tables);
        for (const table of closed) {
            // add each dependent
            const { dependents } = table[TABLE];
            for (const dependent of dependents) {
                closed.add(dependent.from());
            }
        }

        return closed;
    }

    /** Build the table a state describes, such as another host's. */
    static describe(state: TableState): Table {
        // read the logged columns, and each column's property in code
        const description = state.table;
        const { properties } = state;
        const logged = new Set(state.log?.columns ?? []);

        // read the key, which a table declares in column order
        const key = description.constraints.flatMap((constraint) =>
            constraint.kind === "primaryKey" ? constraint.columns : [],
        );
        const keyed = new Set(key);
        const ordered = description.columns.filter((column) => keyed.has(column.name));
        if (ordered.map((column) => column.name).join() !== key.join()) {
            throw new TypeError(`'${description.name}' has key columns out of declaration order`);
        }

        // build each column by kind
        const columns = Object.fromEntries(
            description.columns.map((column) => {
                // read the column's property in code
                const property = present(
                    properties[column.name],
                    `the property of '${column.name}'`,
                );
                const blob = state.blobs?.[column.name];

                // leave an unlogged column's encrypted text opaque
                const isUnlogged = state.log !== undefined && !logged.has(column.name);
                const definition = {
                    ...COLUMNS[isUnlogged ? "text" : column.kind](column.name).definition,
                    nullable: column.nullable,
                    ...(keyed.has(column.name) ? { primaryKey: true } : {}),
                    ...(blob === undefined ? {} : { blob }),
                    ...(isUnlogged ? { classification: "sensitive" as const } : {}),
                    ...(state.sensitive?.[column.name] === undefined
                        ? {}
                        : { restore: state.sensitive[column.name] }),
                    ...(column.default === undefined ? {} : { default: sql.raw(column.default) }),
                    ...(column.generated === undefined
                        ? {}
                        : {
                              generated: {
                                  expression: sql.raw(column.generated.expression),
                                  mode: column.generated.mode ?? "virtual",
                              },
                          }),
                };

                return [property, new Column(description.name, property, definition)];
            }),
        );

        // log the table
        return new Table(
            { package: state.package, name: description.name, sqlName: description.name },
            columns,
            {
                constraints: () => [],
                composites: {},
                retention: state.log?.retention ?? "none",
                restore: state.restore ?? "all",
                expiry: undefined,
                isAppendOnly: state.log?.appendOnly === true,
                window: undefined,
                generation: undefined,
                ...describeUpgrades(state),
                dependents: [],
                tags: undefined,
                parents: [],
                predefined: [],
                globalIndexes: () => state.globalIndexes ?? [],
                fullText:
                    state.fullText === undefined
                        ? undefined
                        : new FullTextIndex(
                              state.fullText.map((column) =>
                                  present(properties[column], `the property of '${column}'`),
                              ),
                              state.fullText,
                              description.name,
                              FullTextIndex.jsonOf(state),
                          ),
            },
            { state },
        );
    }

    /** Read a row as its record, each composite as one value. */
    static record<Definition extends Table>(table: Definition, row: Row): SelectRecord<Definition> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the table's composites give its record type
        return table[TABLE].record(row) as SelectRecord<Definition>;
    }

    /** Complete an inserted record in memory with its defaults, requiring every column. */
    static complete<Definition extends Table>(
        table: Definition,
        given: Row,
    ): SelectRecord<Definition> {
        const definition = table[TABLE];

        return Table.record(table, definition.complete(definition.row(given)));
    }

    /** Complete an inserted row in memory with its defaults, as the table stores it. */
    static completeRow<Definition extends Table>(table: Definition, row: Row): Select<Definition> {
        return mapValues<Row, Select<Definition>>(table[TABLE].complete(row), (value) => value);
    }

    /** Type a row as a table's logged image, requiring each logged column, allowing the rest. */
    static image<Definition extends Table>(
        table: Definition,
        row: Row,
    ): RowImage<Definition> & Row {
        // require every logged column
        table[TABLE].requireLogged(row);

        return mapValues<Row, RowImage<Definition> & Row>(row, (value) => value);
    }

    /** Write a record as the row the table stores, failing for other properties. */
    static values<Definition extends Table>(
        table: Definition,
        given: Row,
    ): Partial<Select<Definition>> & Row {
        // store each composite in its columns, refusing null in a column without nulls
        const row = table[TABLE].row(given);
        for (const [property, value] of Object.entries(row)) {
            const column = table[TABLE].column(property);
            if (value === null && !column.definition.nullable && !column.isNullStored) {
                throw DatabaseError.of(
                    "RECORD_INVALID",
                    `column '${property}' of '${table[TABLE].name}' is invalid: not nullable`,
                );
            }
        }

        return mapValues<Row, Partial<Select<Definition>> & Row>(row, (value) => value);
    }

    /** Write a record in JSON form, each column's value encoded. */
    static json(table: Table, record: Row): JsonObject {
        const definition = table[TABLE];

        return definition.record(definition.encode(definition.row(record)));
    }

    /** Read a record from JSON form, each column's value decoded. */
    static parse<Definition extends Table>(
        table: Definition,
        given: JsonObject,
    ): SelectRecord<Definition> {
        // decode the plain columns, then store each composite's value in its columns and read it back whole
        const { composites } = table[TABLE];
        const plain = Object.fromEntries(
            Object.entries(given).filter(([name]) => !Object.hasOwn(composites, name)),
        );
        const values = Object.fromEntries(
            Object.entries(given).filter(([name]) => Object.hasOwn(composites, name)),
        );

        return Table.record(table, table[TABLE].row({ ...Table.decode(table, plain), ...values }));
    }

    /** Read a row's columns from JSON form, an undefined value absent. */
    static decode<Definition extends Table>(
        table: Definition,
        row: JsonObject,
    ): Partial<Select<Definition>> & Row {
        const decoded: Record<string, ColumnValue> = {};
        for (const [property, column] of table[TABLE].entries) {
            if (!Object.hasOwn(row, property)) {
                continue;
            }
            const value = row[property];
            if (value !== undefined) {
                decoded[property] =
                    value === null ||
                    (Column.isPlain(column) &&
                        (typeof value === "string" ||
                            typeof value === "number" ||
                            typeof value === "boolean"))
                        ? value
                        : column.definition.fromJson(value);
            }
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each present column was decoded through its definition
        return decoded as Partial<Select<Definition>> & Row;
    }

    /** Read a row that another release sent in JSON form, skipping unknown fields in its JSON. */
    static receive<Definition extends Table>(
        table: Definition,
        row: JsonObject,
    ): Partial<Select<Definition>> & Row {
        // decode it as this release writes it
        try {
            return Table.decode(table, row);
        } catch (error) {
            if (!(error instanceof schema.Error)) {
                throw error;
            }
        }

        // decode it again without the unknown fields
        const { columns } = table[TABLE];
        const known = JsonValue.entries(row).map(([name, value]): [string, JsonValue] => {
            const column = columns[name]?.definition;

            return column?.kind === "json" && value !== null
                ? [name, JsonValue.of(skipUnknown(column.json, value))]
                : [name, value];
        });

        return Table.decode(table, Object.fromEntries(known));
    }

    /** Validate a table's selected record, each composite as one value. */
    static selectSchema<Definition extends Table>(
        table: Definition,
    ): schema.Object<Shape<SelectRecord<Definition>>> {
        return schema.object(
            mapValues<Record<string, schema.Schema>, Shape<SelectRecord<Definition>>>(
                recordShape(table[TABLE], "select"),
                (field) => field,
            ),
        );
    }

    /** Validate a table's inserted record, each composite as one value. */
    static insertSchema<Definition extends Table>(
        table: Definition,
    ): schema.Object<Shape<InsertRecord<Definition>>> {
        return schema.object(
            mapValues<Record<string, schema.Schema>, Shape<InsertRecord<Definition>>>(
                recordShape(table[TABLE], "insert"),
                (field) => field,
            ),
        );
    }

    /** The declaring package, under the key every declaration kind shares. */
    get [PACKAGE](): PackageVersion {
        return this[TABLE].package;
    }

    /** Embed the table's name. */
    getSQL(): SQL {
        return new SQL([this]);
    }
}

/** A table's identity, columns and declaration, with what derives from them. */
export class TableDefinition<
    Name extends string = string,
    Columns extends ColumnMap = ColumnMap,
    Constraints extends readonly TableConstraint[] = readonly TableConstraint[],
> {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The table name within its package. */
    readonly name: Name;
    /** The SQL identifier. */
    readonly sqlName: string;
    /** The columns by property. */
    readonly columns: Columns;
    /** How long the log retains the table's changes. */
    readonly retention: ChangeRetention;
    /** Which rows a restore writes. */
    readonly restore: TableRestore;
    /** The column whose time deletes a row once passed, absent for rows kept until deleted. */
    readonly expiry: string | undefined;
    /** Whether rows are only ever inserted, deletes going unlogged. */
    readonly isAppendOnly: boolean;
    /** The longest the log keeps the changes, in milliseconds, absent for the database's window. */
    readonly window: number | undefined;
    /** The column counting the desired state's changes, absent for a table without one. */
    readonly generation: string | undefined;
    /** The table's previous names. */
    readonly moved: TableMove;
    /** The row conversions by the edition each leads to. */
    readonly convert: Readonly<Record<number, RowConversion>>;
    /** The rows of other tables referencing this table's rows. */
    readonly dependents: readonly Dependent[];
    /** The table's tags, absent for none. */
    readonly tags: TableTags | undefined;
    /** The tags of the tables its rows depend on. */
    readonly parents: readonly Parent[];
    /** The predefined rows every database has, identical everywhere, each in its columns. */
    readonly predefined: readonly Row[];
    /** The table's full-text index, absent for a table nothing searches. */
    readonly fullText: FullTextIndex | undefined;
    /** The values stored over several columns, by the property records read them under. */
    readonly composites: Readonly<Record<string, Stored>>;
    /** Evaluate the declared global indexes once every table exists, cleared once read. */
    #globalIndexes: (() => readonly GlobalIndex[]) | undefined;
    /** The resolved global indexes, cached on first read. */
    #resolvedGlobalIndexes: readonly GlobalIndex[] | undefined;
    /** The source table of a query alias. */
    readonly source: Table | undefined;
    /** The applied state that describes the table, absent for one that code declares. */
    readonly state: TableState | undefined;
    /** The table this defines. */
    readonly #table: Table;
    /** Evaluate the declared constraints once every table exists, cleared once read. */
    #declared: (() => readonly TableConstraint[]) | undefined;
    /** The declared constraints, cached on first read. */
    #declaredConstraints: readonly TableConstraint[] | undefined;
    /** The tree columns, absent without a tree. */
    readonly #treeColumns: TreeColumns | undefined;
    /** The multikey indexes, built on first read. */
    #multikeyIndexes: readonly MultikeyIndex[] | undefined;
    /** The declared composite entries in declaration order. */
    readonly #compositeEntries: readonly (readonly [string, Stored])[];
    /** The column names stored inside composite fields. */
    readonly #storedColumns: ReadonlySet<string>;
    /** The columns written by `encodeRecord`, prefiltered and classified once. */
    #encodeColumns:
        | readonly {
              readonly property: string;
              readonly isIdentity: boolean;
              readonly column: Column;
          }[]
        | undefined;
    /** The primary key properties, read on first use. */
    #key: readonly string[] | undefined;
    /** The unique keys, read on first use. */
    #uniqueKeys: readonly UniqueKey[] | undefined;
    /** The columns in declaration order, read on first use. */
    #entries: readonly (readonly [string, Column])[] | undefined;
    /** The table with its encrypted columns as ciphertext, built on first read. */
    #ciphertext: Table | undefined;
    /** The logged columns, read on first use. */
    #logged: Readonly<Record<string, Column>> | undefined;
    /** The logged column entries, read on first use. */
    #loggedEntries: readonly (readonly [string, Column])[] | undefined;
    /** The redactions of the columns whose schemas mark personal values, read on first use. */
    #personal: ReadonlyMap<string, schema.Redaction> | undefined;
    /** The constraints by dialect, collected on first use. */
    readonly #constraints = new Map<Dialect, readonly TableConstraint[]>();
    /** How rows of earlier editions are upgraded, described on first use. */
    #upgrades: TableUpgrades | undefined;
    /** The built statements by name. */
    readonly #statements = new Map<string, Statement>();
    /** The table's descriptions by dialect, described on first use. */
    readonly descriptions = new Map<Dialect, TableDescription>();

    /** Define a table. */
    constructor(
        table: Table,
        identity: {
            readonly package: PackageVersion;
            readonly name: Name;
            readonly sqlName: string;
        },
        columns: Columns,
        declaration: TableDeclaration,
        options: {
            readonly tree?: TreeColumns;
            readonly source?: Table;
            readonly state?: TableState;
        },
    ) {
        // store the identity, columns and declaration
        this.package = identity.package;
        this.name = identity.name;
        this.sqlName = identity.sqlName;
        this.columns = columns;
        this.retention = declaration.retention;
        this.restore = declaration.restore;
        this.expiry = declaration.expiry;
        this.isAppendOnly = declaration.isAppendOnly;
        this.window = declaration.window;
        this.generation = declaration.generation;
        this.moved = declaration.moved;
        this.convert = declaration.convert;
        this.dependents = declaration.dependents;
        this.tags = declaration.tags;
        this.parents = declaration.parents;
        this.fullText = declaration.fullText;
        this.composites = declaration.composites;
        this.#compositeEntries = Object.entries(declaration.composites);
        this.#storedColumns = new Set(
            this.#compositeEntries.flatMap(([, composite]) => composite.columns),
        );
        this.predefined = declaration.predefined.map((row) => this.row(row));
        this.#globalIndexes = declaration.globalIndexes;
        this.source = options.source;
        this.state = options.state;
        this.#table = table;
        this.#declared = declaration.constraints;
        this.#treeColumns = options.tree;
    }

    /** Read the declaration the table was created with, under other conversions. */
    declared(convert: Readonly<Record<number, RowConversion>>): {
        readonly declaration: TableDeclaration;
        readonly options: { readonly tree?: TreeColumns; readonly source?: Table };
    } {
        return {
            declaration: {
                constraints: () => this.#readDeclared(),
                retention: this.retention,
                restore: this.restore,
                expiry: this.expiry,
                isAppendOnly: this.isAppendOnly,
                window: this.window,
                generation: this.generation,
                moved: this.moved,
                convert,
                dependents: this.dependents,
                tags: this.tags,
                parents: this.parents,
                predefined: this.predefined,
                fullText: this.fullText,
                globalIndexes: () => this.globalIndexes,
                composites: this.composites,
            },
            options: {
                ...(this.#treeColumns === undefined ? {} : { tree: this.#treeColumns }),
                ...(this.source === undefined ? {} : { source: this.source }),
            },
        };
    }

    /** Read a property's SQL name, or return the SQL name of a column that the table had before. */
    columnName(property: string): string {
        return this.columns[property]?.definition.name ?? property;
    }

    /** The edition of the rows: one more with each conversion. */
    get edition(): number {
        return Edition.of(this.convert);
    }

    /** Upgrade an encoded row to the table's edition, refusing one of a later edition. */
    upgrade(row: JsonObject, edition: number): JsonObject {
        // return a row of this edition as it is
        if (edition === this.edition) {
            return row;
        }
        // refuse a later one, whose conversions are unknown
        else if (edition > this.edition) {
            throw DatabaseError.of(
                "SNAPSHOT_UNSUPPORTED",
                `edition '${edition}' of '${this.sqlName}' is not supported: this reads up to '${this.edition}'`,
            );
        }

        // read the renamed columns under their new names, as a migration renames them first
        const { names, convert } = (this.#upgrades ??= this.#describeUpgrades());
        const renamed = { ...row };
        for (const [former, property] of names) {
            const value = row[former];
            if (value !== undefined && !Object.hasOwn(renamed, property)) {
                renamed[property] = value;
            }
        }

        // convert it, and drop the columns that the table lacks
        const converted = Expression.upgrade(convert, renamed, edition, this.edition);

        return Object.fromEntries(
            Object.entries(converted).filter(([property]) => Object.hasOwn(this.columns, property)),
        );
    }

    /** Describe the renames and conversions over the properties of encoded rows. */
    #describeUpgrades(): TableUpgrades {
        // map the property of each former column to the present one, the latest name first
        const formerOf = (name: string) =>
            Object.hasOwn(this.columns, name)
                ? name
                : name.replaceAll(/_([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase());
        const { columns: moved = {} } = this.moved;
        const names = new Map<string, string>();
        for (const property of Object.keys(this.columns)) {
            let name = moved[property];
            while (name !== undefined && !names.has(formerOf(name))) {
                names.set(formerOf(name), property);
                name = moved[name];
            }
        }

        // read and assign the present ones
        const nameOf = (name: string) => names.get(formerOf(name)) ?? formerOf(name);
        const convert: Record<number, Record<string, Expression>> = {};
        for (const [edition, assignments] of Object.entries(this.convert)) {
            const converted: Record<string, Expression> = {};
            for (const [property, expression] of Object.entries(assignments)) {
                if (expression !== undefined) {
                    converted[nameOf(property)] = Expression.rename(expression, nameOf);
                }
            }
            convert[Number(edition)] = converted;
        }

        return { names, convert };
    }

    /** Where the rows live. */
    get storage(): TableStorage {
        return this.retention === "checkpoint" ? "log" : "table";
    }

    /** The multikey indexes the table declares. */
    get multikeyIndexes(): readonly MultikeyIndex[] {
        this.#multikeyIndexes ??= this.#readDeclared()
            .filter((constraint): constraint is Index => constraint.kind === "index")
            .filter((declared) => declared.isMultikey)
            .map((declared) => new MultikeyIndex(this.#table, declared));

        return this.#multikeyIndexes;
    }

    /** Read the entry table of a multikey index by name, typed by the index's keys. */
    entryTable<const IndexName extends MultikeyName<Constraints>>(
        name: IndexName,
    ): EntryTable<Extract<Constraints[number], Index<IndexName>>> {
        // find the index by its name
        const indexName: string = name;
        const found = this.multikeyIndexes.find((each) => each.index.name === indexName);
        if (found === undefined) {
            throw new TypeError(`table '${this.sqlName}' has no multikey index '${indexName}'`);
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the entry table was declared from these keys
        return found.table as EntryTable<Extract<Constraints[number], Index<IndexName>>>;
    }

    /** The columns of the table's tree, absent without one. */
    get tree(): TreeColumns | undefined {
        return this.#treeColumns ?? this.source?.[TABLE].tree;
    }

    /** The primary key properties in key order. */
    get key(): readonly string[] {
        this.#key ??= this.source?.[TABLE].key ?? keyOf(this.#table);

        return this.#key;
    }

    /** The column sets no two rows share values of, among rows meeting each set's condition. */
    get uniqueKeys(): readonly UniqueKey[] {
        this.#uniqueKeys ??= this.#gatherUniqueKeys();

        return this.#uniqueKeys;
    }

    /** The table with its encrypted columns as ciphertext, itself without any. */
    get ciphertext(): Table {
        this.#ciphertext ??= this.entries.some(([, column]) => Column.isEncrypted(column))
            ? ciphertextOf(this.#table)
            : this.#table;

        return this.#ciphertext;
    }

    /** Gather the unique keys, each column by its property. */
    #gatherUniqueKeys(): UniqueKey[] {
        // map each column to its property
        const properties = new Map(this.entries.map(([property, column]) => [column, property]));
        const named = (columns: readonly Column[]) =>
            columns.map((column) =>
                present(properties.get(column), `the property of ${column.definition.name}`),
            );

        // gather the declared keys over plain columns
        const declared = this.#readDeclared().flatMap((constraint): UniqueKey[] => {
            if (constraint instanceof Unique) {
                return [
                    {
                        columns: named(constraint.columns),
                        where: undefined,
                        isNullsNotDistinct: false,
                    },
                ];
            } else if (constraint instanceof Index && constraint.isUnique) {
                const columns = constraint.columns.map((column) => {
                    if (column instanceof SQL) {
                        throw new TypeError(
                            `unique index '${constraint.name}' cannot use an expression as key`,
                        );
                    } else if (column instanceof ElementKey) {
                        throw new TypeError(
                            `unique index '${constraint.name}' cannot use an array element as key`,
                        );
                    }

                    return column;
                });

                return [
                    {
                        columns: named(columns),
                        where: constraint.predicate,
                        isNullsNotDistinct: constraint.isNullsNotDistinct,
                    },
                ];
            } else {
                return [];
            }
        });

        // add the primary key and each unique column
        const unique = this.entries.filter(([, column]) => column.definition.unique !== undefined);

        return [
            { columns: this.key, where: undefined, isNullsNotDistinct: false },
            ...unique.map(([property]) => ({
                columns: [property],
                where: undefined,
                isNullsNotDistinct: false,
            })),
            ...declared,
        ];
    }

    /** The columns in declaration order. */
    get entries(): readonly (readonly [string, Column])[] {
        this.#entries ??= Object.entries(this.columns);

        return this.#entries;
    }

    /** The logged columns: every column but sensitive ones. */
    get logged(): Readonly<Record<string, Column>> {
        this.#logged ??= Object.fromEntries(this.#loggedColumnEntries());

        return this.#logged;
    }

    /** Require every logged column to be present on a row. */
    requireLogged(row: Row): void {
        for (const [property] of this.#loggedColumnEntries()) {
            if (!Object.hasOwn(row, property)) {
                throw new TypeError(`logged column '${property}' of '${this.name}' has no value`);
            }
        }
    }

    /** Return cached entries of logged columns. */
    #loggedColumnEntries(): readonly (readonly [string, Column])[] {
        this.#loggedEntries ??= this.entries.filter(
            ([, column]) => column.definition.classification !== "sensitive",
        );

        return this.#loggedEntries;
    }

    /** The redactions of the columns marking personal values. */
    get personal(): ReadonlyMap<string, schema.Redaction> {
        this.#personal ??= new Map(
            this.entries.flatMap(([property, column]) => {
                const redaction = new schema.Redaction(column.definition.schema);

                return redaction.isPersonal ? [[property, redaction]] : [];
            }),
        );

        return this.#personal;
    }

    /** Show a row as readers lacking its concealed columns see it, without those columns. */
    conceal(row: Row, concealed: readonly string[]): Row {
        // return a row nothing conceals as it is
        if (concealed.length === 0) {
            return row;
        }

        return Object.fromEntries(
            Object.entries(row).filter(([property]) => !concealed.includes(property)),
        );
    }

    /** Read the table's full-text index, refusing a table nothing searches. */
    requireFullText(): FullTextIndex {
        if (this.fullText === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `'${this.name}' is invalid: missing text to search`,
            );
        }

        return this.fullText;
    }

    /** Read a column by property, failing for a property the table does not declare. */
    column(property: string): Column {
        const column = this.columns[property];
        if (column === undefined) {
            throw new TypeError(`'${this.name}' has no column '${property}'`);
        }

        return column;
    }

    /** The global indexes over the rows, read once every table exists. */
    get globalIndexes(): readonly GlobalIndex[] {
        if (this.#resolvedGlobalIndexes === undefined) {
            this.#resolvedGlobalIndexes = this.#globalIndexes?.() ?? [];
            this.#globalIndexes = undefined;
        }

        return this.#resolvedGlobalIndexes;
    }

    /** Evaluate and cache the table's declared constraints once, releasing builder closures. */
    #readDeclared(): readonly TableConstraint[] {
        if (this.#declaredConstraints === undefined) {
            this.#declaredConstraints = this.#declared?.() ?? [];
            this.#declared = undefined;
        }

        return this.#declaredConstraints;
    }

    /** Collect a dialect's constraints once: declared ones, SQLite key checks and references. */
    constraints(dialect: Dialect): readonly TableConstraint[] {
        // collect them on first use, as a declared table never changes
        const collected = this.#constraints.get(dialect);
        if (collected !== undefined) {
            return collected;
        }
        const constraints = [...this.#readDeclared()];

        // check each variant's columns against its kind, named by its kind column
        for (const composite of Object.values(this.composites)) {
            for (const [column, condition] of Object.entries(composite.checks)) {
                const kind = this.column(column).definition.name;
                constraints.push(check(`${this.name}_${kind}_check`, condition));
            }
        }
        for (const [property, column] of Object.entries(this.columns)) {
            // retain primary key checks
            const definition = column.definition;
            if (
                dialect === "sqlite" &&
                definition.primaryKey === true &&
                definition.types.sqlite !== "integer"
            ) {
                constraints.push(
                    check(`${this.name}_${definition.name}_not_null`, {
                        [property]: { isNotNull: true },
                    }),
                );
            }

            // find the rows holding a log position by its sequence
            if (definition.isPosition === true) {
                constraints.push(
                    new Index(`${this.name}_${definition.name}_sequence`, false, [
                        column.sequence(dialect),
                    ]),
                );
            }

            // expand references once every table is declared
            const reference = definition.reference;
            if (reference !== undefined) {
                constraints.push(
                    new ForeignKey(
                        { columns: [column], foreignColumns: [reference.column()] },
                        reference,
                    ),
                );
            }
        }
        // drop each plain index whose columns lead another index or unique constraint
        const kept = constraints.filter(
            (constraint) =>
                !(constraint instanceof Index) ||
                !constraints.some(
                    (other) =>
                        other !== constraint && TableDefinition.#isCovered(constraint, other),
                ),
        );
        this.#constraints.set(dialect, kept);

        return kept;
    }

    /** Decide whether another constraint serves every lookup a plain index serves. */
    static #isCovered(index: Index, other: TableConstraint): boolean {
        // compare only a plain index over columns, and a full index or unique constraint
        const isPlain =
            !index.isUnique &&
            index.predicate === undefined &&
            !index.isSparse &&
            index.columns.every((key) => key instanceof Column);
        const covering =
            other instanceof Unique
                ? other.columns
                : other instanceof Index && other.predicate === undefined && !other.isSparse
                  ? other.columns
                  : undefined;
        if (!isPlain || covering === undefined || covering.length < index.columns.length) {
            return false;
        }

        // cover it by the same leading columns, keeping one of two equal plain indexes by name
        const isLeading = index.columns.every((key, position) => key === covering[position]);
        const isTie =
            other instanceof Index && !other.isUnique && covering.length === index.columns.length;

        return isLeading && (!isTie || index.name > other.name);
    }

    /** Write the columns a row has in JSON form, leaving out concealed ones. */
    encode(row: Row, concealed: readonly string[] = []): Record<string, JsonValue> {
        return encodeRow(this.entries, this.conceal(row, concealed));
    }

    /** Select a row's logged columns, as log readers see it. */
    image(row: Row): Row {
        // pass the row on when the table logs every column
        const entries = this.#loggedColumnEntries();
        if (entries.length === this.entries.length) {
            return row;
        }
        const selected: Record<string, ColumnValue> = {};
        for (const [property] of entries) {
            const value = row[property];
            if (value !== undefined) {
                selected[property] = value;
            }
        }

        return selected;
    }

    /** Write a row's logged columns as JSON without concealed ones, as log readers see it. */
    encodeLogged(row: Row, concealed: readonly string[]): Record<string, JsonValue> {
        return encodeRow(this.#loggedColumnEntries(), this.conceal(row, concealed));
    }

    /** Complete an inserted row in memory with its defaults, requiring every column. */
    complete(row: Row): Row {
        // fill the defaults, and require every column
        const completed = this.defaults(row);
        const missing = this.entries.find(([property]) => !Object.hasOwn(completed, property));
        if (missing !== undefined) {
            const [property, column] = missing;
            const isComputed =
                column.definition.generated !== undefined ||
                column.definition.default instanceof SQL;
            throw DatabaseError.of(
                "RECORD_INVALID",
                isComputed
                    ? `column ${property} of ${this.name} takes a value only the database computes`
                    : `column ${property} of ${this.name} needs a value`,
            );
        }

        return completed;
    }

    /** Fill a row's omitted columns in memory: each default, else null in a nullable column. */
    defaults(row: Row): Row {
        const result: Record<string, ColumnValue> = { ...row };
        for (const [property, { definition }] of this.entries) {
            // take a given value and leave out a computed one
            if (
                Object.hasOwn(row, property) ||
                definition.generated !== undefined ||
                definition.default instanceof SQL
            ) {
                continue;
            }
            // take the default
            else if (definition.default !== undefined) {
                result[property] = definition.default;
            }
            // take null in a nullable column
            else if (definition.nullable) {
                result[property] = null;
            }
        }

        return result;
    }

    /** Refuse a written row that stores a composite's key without a part every value has. */
    requireStored(row: Readonly<Record<string, unknown>>): void {
        for (const [name, composite] of this.#compositeEntries) {
            composite.requireStored(name, row);
        }
    }

    /** Read a row as a record: each composite's columns as its one value. */
    record<Value extends JsonValue | ColumnValue | undefined>(
        row: Readonly<Record<string, Value>>,
    ): Readonly<Record<string, Value | JsonObject | null>> {
        // take a table without composites as it is
        if (this.#compositeEntries.length === 0) {
            return row;
        }

        // copy non-composite columns and replace each composite's columns with its value
        const result: Record<string, Value | JsonObject | null> = {};
        for (const property in row) {
            if (Object.hasOwn(row, property) && !this.#storedColumns.has(property)) {
                const value = row[property];
                if (value !== undefined) {
                    result[property] = value;
                }
            }
        }
        for (const [name, composite] of this.#compositeEntries) {
            if (Object.hasOwn(row, composite.keyColumn)) {
                result[name] = composite.read(row);
            }
        }

        return result;
    }

    /** Encode a decoded row directly into a JSON record in one pass. */
    encodeRecord(row: Row): Record<string, JsonValue> {
        // build the prefiltered column list once, then encode directly into the record
        this.#encodeColumns ??= this.entries
            .filter(([property]) => !this.#storedColumns.has(property))
            .map(([property, column]) => ({
                property,
                isIdentity: Column.isPlain(column) || column.definition.kind === "json",
                column,
            }));
        const result: Record<string, JsonValue> = {};
        for (const { property, isIdentity, column } of this.#encodeColumns) {
            const value = row[property];
            if (value !== undefined) {
                result[property] =
                    value === null ||
                    (isIdentity &&
                        (typeof value === "string" ||
                            typeof value === "number" ||
                            typeof value === "boolean"))
                        ? value
                        : column.definition.toJson(value);
            }
        }
        for (const [name, composite] of this.#compositeEntries) {
            if (Object.hasOwn(row, composite.keyColumn)) {
                result[name] = composite.read(row);
            } else if (Object.hasOwn(row, name)) {
                const value = row[name];
                if (value !== undefined) {
                    result[name] = JsonValue.of(value);
                }
            }
        }

        return result;
    }

    /** The fields a record has: each column, a composite's columns as its one name. */
    get fields(): string[] {
        return this.names(Object.keys(this.columns));
    }

    /** Name some columns as records do: a composite's columns by its one name, once. */
    names(columns: readonly string[]): string[] {
        return [...new Set(columns.map((column) => this.#stored(column)?.[0] ?? column))];
    }

    /** List the columns some record fields are stored in, in order, a composite's each. */
    stored(fields: readonly string[]): string[] {
        return fields.flatMap((field) => this.composites[field]?.columns ?? [field]);
    }

    /** Write a record as a row: each composite's value given into its columns. */
    row<Value = ColumnValue>(
        record: Readonly<Record<string, Value | JsonValue | ColumnValue | undefined>>,
    ): Readonly<Record<string, Value | ColumnValue>> {
        // take a table without composites as it is, its absent values left out
        if (this.#compositeEntries.length === 0) {
            const result: Record<string, Value | ColumnValue> = {};
            for (const property in record) {
                if (Object.hasOwn(record, property)) {
                    const value = record[property];
                    if (value !== undefined) {
                        result[property] = value;
                    }
                }
            }

            return result;
        }

        // spread each composite's value into its columns, leaving out absent values
        const result: Record<string, Value | ColumnValue> = {};
        for (const property in record) {
            if (!Object.hasOwn(record, property)) {
                continue;
            }
            const value = record[property];
            if (value === undefined) {
                continue;
            }
            const composite = this.composites[property];
            if (composite !== undefined) {
                const compositeValue =
                    value === null || Composite.isFlatObject(value) ? value : JsonValue.of(value);
                Object.assign(result, composite.write(property, compositeValue, record));
            } else {
                this.#requireUnstored(property);
                result[property] = value;
            }
        }

        return result;
    }

    /** Write an order on records as one on rows, each composite by its key column. */
    order<Direction>(
        orderBy: Readonly<Record<string, Direction>>,
    ): Readonly<Record<string, Direction>> {
        if (this.#compositeEntries.length === 0) {
            return orderBy;
        }

        return Object.fromEntries(
            Object.entries(orderBy).map(([name, direction]) => [
                this.composites[name]?.keyColumn ?? name,
                direction,
            ]),
        );
    }

    /** Write a query on records as one on rows, each composite on its columns. */
    query({ where, orderBy, limit }: QueryOptions): QueryOptions {
        return {
            ...(where === undefined ? {} : { where: this.condition(where) }),
            ...(orderBy === undefined ? {} : { orderBy: this.order(orderBy) }),
            ...(limit === undefined ? {} : { limit }),
        };
    }

    /** Write a condition on records as one on rows, each composite's entry on its columns. */
    condition(where: OpenCondition): OpenCondition {
        // take a table without composites or a flat scalar condition on plain columns as it is
        if (this.#compositeEntries.length === 0 || this.#isPlainCondition(where)) {
            return where;
        }

        return TableDefinition.#nested(this.#operands(this.#columns(where)));
    }

    /** Report whether a condition has only plain scalar equalities on non-composite columns. */
    #isPlainCondition(where: OpenCondition): boolean {
        for (const [name, entry] of Object.entries(where)) {
            if (
                name === "AND" ||
                name === "OR" ||
                name === "NOT" ||
                this.composites[name] !== undefined ||
                this.#storedColumns.has(name) ||
                (typeof entry === "object" && entry !== null)
            ) {
                return false;
            }
        }

        return true;
    }

    /** Rewrite each composite's entry into its columns, and each combined condition's own. */
    #columns(where: OpenCondition): OpenCondition {
        // rewrite each composite's entry into its columns, and each combined condition's own
        const rewritten: OpenCondition[] = [];
        const kept: [string, OpenCondition[string]][] = [];
        for (const [name, entry] of Object.entries(where)) {
            const composite = this.composites[name];
            if (composite !== undefined && composite.compares(JsonValue.of(entry))) {
                rewritten.push(composite.condition(name, JsonValue.of(entry)));
            } else if ((name === "AND" || name === "OR") && Array.isArray(entry)) {
                kept.push([
                    name,
                    entry.map((each) => this.#columns(TableDefinition.#nested(each))),
                ]);
            } else if (name === "NOT") {
                kept.push([name, this.#columns(TableDefinition.#nested(entry))]);
            } else {
                this.#requireUnstored(name);
                kept.push([name, entry]);
            }
        }

        // join the rewritten composites with an AND the condition already has
        const and = kept.find(([name]) => name === "AND")?.[1];
        const joined = [
            ...(Array.isArray(and) ? and.map((each) => TableDefinition.#nested(each)) : []),
            ...rewritten,
        ];
        const rest = Object.fromEntries(kept.filter(([name]) => name !== "AND"));
        const written = joined.length === 0 ? rest : { ...rest, AND: joined };

        return written;
    }

    /** Write each field a comparison reads as its column, a composite's part by its path. */
    #operands(value: unknown): unknown {
        // walk lists and plain objects, rewriting the operand of each comparison
        if (Array.isArray(value)) {
            return value.map((each: unknown) => this.#operands(each));
        } else if (
            typeof value !== "object" ||
            value === null ||
            Object.getPrototypeOf(value) !== Object.prototype
        ) {
            return value;
        }
        const entries = Object.entries(value).map(([name, entry]): [string, unknown] => {
            if (typeof entry !== "object" || entry === null) {
                return [name, entry];
            }
            const isComparison = COMPARISONS.some((each) => each === name);
            const operand = isComparison ? FieldReference.safeParse(entry) : undefined;

            return [
                name,
                operand?.success === true
                    ? { field: this.#operand(operand.data.field) }
                    : this.#operands(entry),
            ];
        });

        return Object.fromEntries(entries);
    }

    /** Read the column a comparison's field names: a plain column, or a part as `name.part`. */
    #operand(field: string): string {
        // take a plain column, refusing one a composite stores
        const [name = field, ...path] = field.split(".");
        const part = path.join(".");
        if (path.length === 0) {
            this.#requireUnstored(name);

            return name;
        }

        // take the column a composite stores its part in, or the row's own for a shared part
        const column = this.composites[name]?.column(part);
        if (column === undefined) {
            throw new TypeError(`field '${field}' is invalid: '${name}' has no part '${part}'`);
        }

        return column;
    }

    /** Write a condition on a column as one on the record, through the composite storing it. */
    compare(column: string, entry: OpenCondition[string]): OpenCondition {
        // compare the column itself, or through the value storing it, as a variant with its kind
        const [name] = this.#stored(column) ?? [];
        const compared =
            name === undefined
                ? undefined
                : this.composites[name]?.compare(column, JsonValue.of(entry));

        return name === undefined || compared === undefined
            ? { [column]: entry }
            : TableDefinition.#nested({ [name]: compared });
    }

    /** Find the composite storing a column, and the part it stores there. */
    #stored(column: string): readonly [string, string] | undefined {
        for (const [name, composite] of Object.entries(this.composites)) {
            const part = composite.locate(column);
            if (part !== undefined) {
                return [name, part];
            }
        }

        return undefined;
    }

    /** Refuse a composite's column in a record or condition, which names the composite instead. */
    #requireUnstored(name: string): void {
        if (!this.#storedColumns.has(name)) {
            return;
        }
        const [owner] = this.#stored(name) ?? [];
        if (owner !== undefined) {
            throw new TypeError(
                `'${name}' is invalid: a column of '${owner}', use '${owner}' instead`,
            );
        }
    }

    /** Read a combined condition's entry as a condition, refusing anything else. */
    static #nested(entry: unknown): OpenCondition {
        if (
            typeof entry !== "object" ||
            entry === null ||
            Object.getPrototypeOf(entry) !== Object.prototype
        ) {
            throw new TypeError("condition is invalid: AND, OR and NOT take conditions");
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a plain object in a combined condition is a condition
        return entry as OpenCondition;
    }

    /** Read a statement over the table, building it once per name. */
    statement(name: string, build: () => Statement): Statement {
        // reuse the built statement
        const known = this.#statements.get(name);
        if (known !== undefined) {
            return known;
        }
        const built = build();
        this.#statements.set(name, built);

        return built;
    }
}

/** New column values computed from a row's previous values, by property. */
export type RowConversion<Columns = ColumnMap> = {
    readonly [Property in keyof Columns]?: Expression;
};

/** How encoded rows of earlier editions are upgraded, over their properties. */
interface TableUpgrades {
    /** The present property of each former one, the latest former one first. */
    readonly names: ReadonlyMap<string, string>;
    /** The conversions by the edition each leads to. */
    readonly convert: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
}

/** The previous names of a table and its columns. */
export interface TableMove {
    /** The table's previous name within its package. */
    readonly table?: string;
    /** The previous SQL column names by property, or by SQL name for a column renamed again. */
    readonly columns?: Readonly<Partial<Record<string, string>>>;
}

/** The properties of a single-parent tree per scope: a parent reference to the table itself. */
export interface TreeColumns<Property extends string = string> {
    /** The property with the node identity. */
    readonly id: Property;
    /** The property with the tree scope. */
    readonly scope: Property;
    /** The property with the nullable parent identity. */
    readonly parent: Property;
}

/** A table's declaration with defaults applied. */
interface TableDeclaration {
    /** Evaluate the constraints. */
    readonly constraints: () => readonly TableConstraint[];
    /** How long the log retains the table's changes. */
    readonly retention: ChangeRetention;
    /** Which rows a restore writes. */
    readonly restore: TableRestore;
    /** The column whose time deletes a row once passed, absent for rows kept until deleted. */
    readonly expiry: string | undefined;
    /** Whether rows are only ever inserted, deletes going unlogged. */
    readonly isAppendOnly: boolean;
    /** The longest the log keeps the changes, in milliseconds, absent for the database's window. */
    readonly window: number | undefined;
    /** The column counting the desired state's changes, absent for a table without one. */
    readonly generation: string | undefined;
    /** The table's previous names. */
    readonly moved: TableMove;
    /** The row conversions by the edition each leads to. */
    readonly convert: Readonly<Record<number, RowConversion>>;
    /** The rows of other tables referencing this table's rows. */
    readonly dependents: readonly Dependent[];
    /** The table's tags, absent for none. */
    readonly tags: TableTags | undefined;
    /** The tags of the tables its rows depend on. */
    readonly parents: readonly Parent[];
    /** The predefined rows every database has, identical everywhere. */
    readonly predefined: readonly Row[];
    /** The table's full-text index, absent for a table nothing searches. */
    readonly fullText: FullTextIndex | undefined;
    /** Evaluate the global indexes over the rows. */
    readonly globalIndexes: () => readonly GlobalIndex[];
    /** The values stored over several columns, by the property records read them under. */
    readonly composites: Readonly<Record<string, Stored>>;
}

/** A unique index over a table's rows whose entries live at another database, its home. */
export interface GlobalIndex {
    /** The index's identity. */
    readonly name: string;
    /** The index's declaration as canonical JSON, whose change rebuilds the index. */
    readonly declaration: string;
    /** The SQL name of the column with each row's identifier. */
    readonly id: string;
    /** The SQL name of the column with each row's scope. */
    readonly scope: string;
    /** The SQL name of the outbox queueing rows for the home, by request and object. */
    readonly outbox: string;
}

/** Rows of another table referencing this table's rows, as a polymorphic reference does. */
export interface Dependent {
    /** The table with the dependent rows. */
    readonly from: () => Table;
    /** The dependent table's property referencing this table's rows. */
    readonly key: string;
    /** The values of the dependent rows, such as the referenced type. */
    readonly where?: Readonly<Record<string, Scalar>>;
    /** Cascade or restrict the deletion. */
    readonly onDelete: "cascade" | "restrict";
}

/** A table's tags and the values its children store. */
export interface TableTags {
    /** The tag names, such as its object type's traits. */
    readonly names: readonly string[];
    /** The values its children store, such as its object type. */
    readonly where: Readonly<Record<string, Scalar>>;
}

/** A tag of the tables a table's rows depend on. */
export interface Parent {
    /** The tag. */
    readonly tag: string;
    /** The property referencing the parent's rows. */
    readonly key: string;
    /** Cascade or restrict the parent's deletion. */
    readonly onDelete: "cascade" | "restrict";
    /** The tags of the tables that are no parents. */
    readonly except: readonly string[];
}

/** A tag of the tables a table's rows depend on. */
export const Parent = {
    /** Report whether a table with some tags is one of the parents. */
    matches({ tag, except }: Pick<Parent, "tag" | "except">, tags: readonly string[]): boolean {
        return tags.includes(tag) && !except.some((each) => tags.includes(each));
    },
};

/**
 * Which rows of a table a backup copies, a restore writes and an import reads from a file.
 *
 * "all": copied; a restore adds, changes and deletes them; an import reads them.
 * "missing": copied; a restore adds missing ones, those of an object with it; an import reads them.
 * "owned": copied; a restore adds and deletes them with their owner; an import adds them.
 * "history": copied; a restore adds them where all history is missing; an import moves them.
 * "none": neither copied, restored nor imported.
 */
export type TableRestore = "all" | "missing" | "owned" | "history" | "none";

/**
 * Which sensitive values of a column a space's file has.
 *
 * "all": a file has them, and an import reads them.
 * "none": a file lacks them, and an import leaves the present ones as they are.
 */
export type ColumnRestore = Extract<TableRestore, "all" | "none">;

/** Where a table's rows live. */
export type TableStorage = "table" | "log";

/** How a table logs its committed changes: an append-only table is never shared. */
export type LogOptions = {
    /** How long the log retains the changes, the window by default. */
    readonly retention?: Exclude<ChangeRetention, "none">;
    /** Whether rows are only inserted, as events are, their deletes going unlogged. */
    readonly appendOnly?: boolean;
    /** The longest the log keeps the changes, in milliseconds, the database's window by default. */
    readonly window?: number;
    /** The column counting the desired state's changes: an update leaving it is status alone. */
    readonly generation?: string;
};

/** The options of a table. */
export interface TableOptions<
    Columns,
    Constraints extends readonly TableConstraint[] = readonly TableConstraint[],
    Composites extends CompositeMap = CompositeMap,
> {
    /** The constraints and indexes. */
    readonly constraints?: (columns: Columns) => Constraints;
    /** Log committed changes under the scope column, or the database's scope without one. */
    readonly log?: LogOptions;
    /** Which rows a restore writes, all by default. */
    readonly restore?: TableRestore;
    /** The time column past which a row is deleted, like a MongoDB TTL index. */
    readonly expiry?: keyof Columns & string;
    /** The properties of a single-parent tree per scope. */
    readonly tree?: TreeColumns<keyof Columns & string>;
    /** The previous names of the table and its columns. */
    readonly moved?: {
        /** The table's previous name within its package. */
        readonly table?: string;
        /** The previous SQL column names by property. */
        readonly columns?: { readonly [Property in keyof Columns]?: string };
    };
    /** The row conversions by the edition each leads to, converting rows of earlier editions. */
    readonly convert?: Readonly<Record<number, RowConversion<Columns>>>;
    /** The rows of other tables referencing this table's rows. */
    readonly dependents?: readonly Dependent[];
    /** The table's tags. */
    readonly tags?: TableTags;
    /** The tags of the tables its rows depend on. */
    readonly parents?: readonly Parent[];
    /** The predefined rows every database has, identical everywhere and never written. */
    readonly predefined?: readonly PredefinedRow<Columns>[];
    /** The text properties a full-text index covers, in a logged table. */
    readonly fullText?: readonly (keyof Columns & string)[];
    /** The values stored over several columns, by the property records read them under. */
    readonly composites?: Composites;
    /** The global indexes over the rows, with the properties of each row's identifier and scope. */
    readonly globalIndexes?: () => readonly {
        /** The index's identity. */
        readonly name: string;
        /** The index's declaration as canonical JSON, whose change rebuilds the index. */
        readonly declaration: string;
        /** The property with each row's identifier. */
        readonly id: keyof Columns & string;
        /** The property with each row's scope. */
        readonly scope: keyof Columns & string;
        /** The outbox queueing rows for the home. */
        readonly outbox: Table;
    }[];
}

/** A predefined row: the value of every column but generated ones, by property. */
export type PredefinedRow<Columns> = {
    readonly [
        Property in keyof Columns as Columns[Property] extends Column<infer Definition>
            ? Definition extends { readonly generated: unknown }
                ? never
                : Property
            : never
    ]: Columns[Property] extends Column<infer Definition> ? ValueIn<Definition> : never;
};

/** The columns by property. */
export type ColumnMap = Record<string, Column>;

/** The column builders by property. */
export type ColumnBuilderMap = Record<string, ColumnBuilder>;

/** Attach each column's definition and table. */
export type TableColumnMap<Builders extends ColumnBuilderMap, Name extends string = string> = {
    [Property in keyof Builders]: Column<Builders[Property]["definition"], Name, Property & string>;
};

/** A table's column definitions by property. */
type Definitions<Definition extends Table> = {
    [
        Property in keyof Definition[typeof TABLE]["columns"]
    ]: Definition[typeof TABLE]["columns"][Property]["definition"];
};

/** The value a column reads, null where the column is nullable. */
type ValueIn<Definition extends ColumnDefinition> = Definition["nullable"] extends false
    ? ValueOf<Definition>
    : ValueOf<Definition> | null;

/** The selected application record. */
export type Select<Definition extends Table> = {
    [Property in keyof Definitions<Definition>]: ValueIn<Definitions<Definition>[Property]>;
};

/** The selected record of the columns the log records: every column except sensitive ones. */
export type RowImage<Definition extends Table> = Definition extends Table
    ? {
          [
              Property in keyof Definitions<Definition> as Definitions<Definition>[Property] extends {
                  readonly classification: "sensitive";
              }
                  ? never
                  : Property
          ]: ValueIn<Definitions<Definition>[Property]>;
      }
    : never;

/** The properties an insert must supply. */
type RequiredColumns<Definition extends Table> = {
    [Property in keyof Definitions<Definition>]: Definitions<Definition>[Property] extends
        | { readonly default: unknown }
        | { readonly generated: unknown }
        ? never
        : Definitions<Definition>[Property]["nullable"] extends false
          ? Property
          : never;
}[keyof Definitions<Definition>];

/** The generated properties. */
type GeneratedColumns<Definition extends Table> = {
    [Property in keyof Definitions<Definition>]: Definitions<Definition>[Property] extends {
        readonly generated: unknown;
    }
        ? Property
        : never;
}[keyof Definitions<Definition>];

/** The values of an insert. */
export type Insert<Definition extends Table> = Pick<
    Select<Definition>,
    RequiredColumns<Definition>
> &
    Partial<Omit<Select<Definition>, RequiredColumns<Definition> | GeneratedColumns<Definition>>>;

/** The values a table stores over several columns, by the property records read them under. */
export type CompositeMap = Readonly<Record<string, Stored>>;

/** The shapes a table's records take, each composite as one value. */
export interface RecordShape {
    /** A selected record. */
    readonly select: object;
    /** An inserted record. */
    readonly insert: object;
}

/** A table's selected row as records read it, each composite as one value. */
export type SelectRecord<Definition extends Table> = Definition extends {
    readonly $record?: infer Shapes extends RecordShape;
}
    ? Shapes["select"]
    : Select<Definition>;

/** A table's logged row as records read it, each composite as one value. */
export type RecordImage<Definition extends Table> = Omit<
    SelectRecord<Definition>,
    Exclude<keyof Select<Definition>, keyof RowImage<Definition>>
>;

/** The names of a table's composites, the record fields stored in no column of their own. */
export type CompositeName<Definition extends Table> = Exclude<
    keyof SelectRecord<Definition>,
    keyof Select<Definition>
>;

/** A condition on a table's records, each composite as one value. */
export type TableCondition<Definition extends Table> = Condition<
    RecordImage<Definition>,
    Readonly<Record<never, never>>,
    CompositeName<Definition>
>;

/** A table's insert as records write it, each composite as one value. */
export type InsertRecord<Definition extends Table> = Definition extends {
    readonly $record?: infer Shapes extends RecordShape;
}
    ? Shapes["insert"]
    : Insert<Definition>;

/** The shapes of a row's records: each composite's columns as its one value. */
export type CompositeShape<Selected, Inserted, Composites extends CompositeMap> = {
    readonly select: Omit<Selected, CompositeColumns<Composites>> & {
        readonly [Name in keyof Composites]: CompositeValue<Selected, Composites[Name]>;
    };
    readonly insert: Omit<Inserted, CompositeColumns<Composites>> & {
        readonly [
            Name in keyof Composites as IsOptional<Inserted, Composites[Name]> extends true
                ? Name
                : never
        ]?: CompositeValue<Selected, Composites[Name]>;
    } & {
        readonly [
            Name in keyof Composites as IsOptional<Inserted, Composites[Name]> extends true
                ? never
                : Name
        ]: CompositeValue<Selected, Composites[Name]>;
    };
};

/** The columns some composites are stored in. */
type CompositeColumns<Composites extends CompositeMap> = {
    [Name in keyof Composites]: StoredColumns<Composites[Name]>;
}[keyof Composites];

/** The columns a composite or variant is stored in. */
type StoredColumns<Value> =
    Value extends Composite<JsonObject, infer Columns>
        ? Columns
        : Value extends Variant<JsonObject, infer Columns>
          ? Columns
          : never;

/** The value a composite or variant stores. */
type StoredValue<Value> =
    Value extends Composite<infer Whole>
        ? Whole
        : Value extends Variant<infer Whole>
          ? Whole
          : never;

/** A composite's value in a row, null where every one of its columns may be. */
type CompositeValue<Columns, Value> = [StoredColumns<Value>] extends [NullableColumn<Columns>]
    ? StoredValue<Value> | null
    : StoredValue<Value>;

/** The columns of a row that may be null. */
type NullableColumn<Columns> = {
    [Column in keyof Columns]: null extends Columns[Column] ? Column : never;
}[keyof Columns];

/** Whether an insert may leave a composite out. */
type IsOptional<Inserted, Value> =
    {} extends Pick<Inserted, StoredColumns<Value> & keyof Inserted> ? true : false;

/** Declare a table. */
export function defineTable<
    Name extends string,
    Builders extends ColumnBuilderMap,
    const Constraints extends readonly TableConstraint[] = readonly [],
    const Composites extends CompositeMap = {},
>(
    name: Name,
    builders: Builders & { [Property in Extract<keyof Table, string>]?: never },
    options: TableOptions<TableColumnMap<Builders, Name>, Constraints, Composites> = {},
    module?: ModuleMetadata,
): Table<Name, TableColumnMap<Builders, Name>, Constraints> &
    TableColumnMap<Builders, Name> & {
        /** The shapes the table's records take, in types alone, as Drizzle's `$inferSelect`. */
        readonly $record?: CompositeShape<
            Select<Table<Name, TableColumnMap<Builders, Name>, Constraints>>,
            Insert<Table<Name, TableColumnMap<Builders, Name>, Constraints>>,
            Composites
        >;
    } {
    // qualify the table by its package
    const owner = ModuleMetadata.require(module, "defineTable").package;
    const sqlName = qualify(owner, name);

    // reject generated defaults and duplicate names
    const names = new Set<string>();
    for (const builder of Object.values(builders)) {
        const definition = builder.definition;
        if (definition.generated !== undefined && definition.default !== undefined) {
            throw new TypeError(
                `generated SQL column cannot define defaults: '${definition.name}'`,
            );
        }
        if (names.has(definition.name)) {
            throw new TypeError(`duplicate SQL column: '${definition.name}'`);
        }
        names.add(definition.name);
    }

    // require conversions keyed by editions
    Edition.require(options.convert ?? {}, name);

    // attach the columns in order without pinning builders in table closures
    const columns = attachColumns<Builders, Name>(sqlName, builders);
    const definition = new Table<Name, TableColumnMap<Builders, Name>, Constraints>(
        { package: owner, name, sqlName },
        columns,
        {
            constraints: deferredConstraints(options.constraints, columns),
            retention: options.log === undefined ? "none" : (options.log.retention ?? "window"),
            restore: options.restore ?? "all",
            expiry: options.expiry,
            isAppendOnly: options.log?.appendOnly === true,
            window: options.log?.window,
            generation: options.log?.generation,
            moved: options.moved ?? {},
            convert: options.convert ?? {},
            dependents: options.dependents ?? [],
            tags: options.tags,
            parents: options.parents ?? [],
            predefined: options.predefined ?? [],
            fullText: fullTextOf(name, sqlName, columns, options),
            composites: options.composites ?? {},
            globalIndexes: deferredGlobalIndexes(options.globalIndexes, columns),
        },
        options.tree === undefined ? {} : { tree: options.tree },
    );

    return Object.assign(definition, columns);
}

/** Defer a table's constraints without capturing its column builders. */
function deferredConstraints<Columns extends ColumnMap>(
    declare: ((columns: Columns) => readonly TableConstraint[]) | undefined,
    columns: Columns,
): () => readonly TableConstraint[] {
    return declare === undefined ? () => [] : () => declare(columns);
}

/** Defer a table's global index definitions without capturing its column builders. */
function deferredGlobalIndexes<Columns extends ColumnMap>(
    declare: TableOptions<Columns>["globalIndexes"],
    columns: Columns,
): () => readonly GlobalIndex[] {
    if (declare === undefined) {
        return () => [];
    }
    const map: ColumnMap = columns;

    return () =>
        declare().map((index) => ({
            ...index,
            id: present(map[index.id], index.id).definition.name,
            scope: present(map[index.scope], index.scope).definition.name,
            outbox: index.outbox[TABLE].sqlName,
        }));
}

/** The columns of a query alias. */
export type AliasColumnMap<Definition extends Table, Name extends string> = {
    [Property in keyof Definitions<Definition>]: Column<Definitions<Definition>[Property], Name>;
};

/** Reference a table under another query name. */
export function alias<Definition extends Table, Name extends string>(
    source: Definition,
    name: Name,
): Table<Name, AliasColumnMap<Definition, Name>> & AliasColumnMap<Definition, Name> {
    // qualify each column by the alias
    const columns = aliasColumns(source, name);
    const definition = new Table(
        { package: source[TABLE].package, name, sqlName: name },
        columns,
        {
            constraints: () => [],
            composites: source[TABLE].composites,
            retention: source[TABLE].retention,
            restore: source[TABLE].restore,
            expiry: source[TABLE].expiry,
            isAppendOnly: source[TABLE].isAppendOnly,
            window: source[TABLE].window,
            generation: source[TABLE].generation,
            moved: source[TABLE].moved,
            convert: source[TABLE].convert,
            dependents: source[TABLE].dependents,
            tags: source[TABLE].tags,
            parents: source[TABLE].parents,
            predefined: [],
            fullText: source[TABLE].fullText,
            globalIndexes: () => source[TABLE].globalIndexes,
        },
        { source },
    );

    return Object.assign(definition, columns);
}

/** Describe an applied table's previous column names and conversions by property. */
function describeUpgrades({
    properties,
    moved,
    conversions = {},
}: TableState): Pick<TableDeclaration, "moved" | "convert"> {
    const propertyOf = (name: string) => properties[name] ?? name;

    return {
        moved: {
            columns: Object.fromEntries(
                Object.entries(moved?.columns ?? {}).map(([name, previous]) => [
                    propertyOf(name),
                    previous,
                ]),
            ),
        },
        convert: Object.fromEntries(
            Object.entries(conversions).map(([edition, assignments]) => [
                edition,
                Object.fromEntries(
                    Object.entries(assignments).map(([name, expression]) => [
                        propertyOf(name),
                        Expression.rename(expression, propertyOf),
                    ]),
                ),
            ]),
        ),
    };
}

/** Build a table whose encrypted columns read and write their ciphertext as text. */
function ciphertextOf(table: Table): Table {
    // take the text of each encrypted column, and the others as declared
    const { sqlName, columns, ...declared } = table[TABLE];
    const read = mapValues<ColumnMap, ColumnMap>(columns, (column) => {
        const { name, nullable, restore } = column.definition;
        const opaque = {
            ...text(name).definition,
            nullable,
            classification: "sensitive" as const,
            ...(restore === undefined ? {} : { restore }),
        };

        return Column.isEncrypted(column) ? new Column(sqlName, column.property, opaque) : column;
    });

    return new Table(
        { package: declared.package, name: declared.name, sqlName },
        read,
        {
            constraints: () => [],
            composites: declared.composites,
            retention: declared.retention,
            restore: declared.restore,
            expiry: declared.expiry,
            isAppendOnly: declared.isAppendOnly,
            window: declared.window,
            generation: declared.generation,
            moved: declared.moved,
            convert: declared.convert,
            dependents: [],
            tags: undefined,
            parents: [],
            predefined: [],
            fullText: undefined,
            globalIndexes: () => [],
        },
        {},
    );
}

/** Columns whose values no two rows share, among the rows meeting a condition. */
export interface UniqueKey {
    /** The key columns' properties. */
    readonly columns: readonly string[];
    /** The condition selecting the rows the key covers, all rows when absent. */
    readonly where: Condition | undefined;
    /** Whether rows with nulls in the same columns share the key. */
    readonly isNullsNotDistinct: boolean;
}

/** Read a table's primary key properties: its key columns in declaration order. */
function keyOf(table: Table): readonly string[] {
    return Object.entries(table[TABLE].columns)
        .filter(([, column]) => column.definition.primaryKey === true)
        .map(([property]) => property);
}

/** Attach builders' columns to a table's SQL name, in property order. */
function attachColumns<Builders extends ColumnBuilderMap, Name extends string>(
    sqlName: string,
    builders: Builders,
): TableColumnMap<Builders, Name> {
    return mapValues<Builders, TableColumnMap<Builders, Name>>(
        builders,
        (builder, property) => new Column(sqlName, property, builder.definition),
    );
}

/** Qualify a table's columns by an alias, in property order. */
function aliasColumns<Definition extends Table, Name extends string>(
    source: Definition,
    name: Name,
): AliasColumnMap<Definition, Name> {
    return mapValues<ColumnMap, AliasColumnMap<Definition, Name>>(
        source[TABLE].columns,
        (column) => new Column(name, column.property, column.definition, true),
    );
}

/** Write the values a row has of some columns in JSON form, leaving out the concealed ones. */
function encodeRow(
    columns: readonly (readonly [string, Column])[],
    row: Row,
): Record<string, JsonValue> {
    const encoded: Record<string, JsonValue> = {};
    for (const [property, column] of columns) {
        // write the columns the row has
        const value = row[property];
        if (value !== undefined) {
            encoded[property] =
                value === null ||
                (Column.isPlain(column) &&
                    (typeof value === "string" ||
                        typeof value === "number" ||
                        typeof value === "boolean"))
                    ? value
                    : column.definition.toJson(value);
        }
    }

    return encoded;
}

/** Read a table's full-text index over text and JSON columns, refusing an unlogged table. */
function fullTextOf(
    name: string,
    sqlName: string,
    columns: ColumnMap,
    options: Pick<TableOptions<ColumnMap>, "fullText" | "log">,
): FullTextIndex | undefined {
    // index no text by default
    const search = options.fullText ?? [];
    if (search.length > 0 && options.log === undefined) {
        throw new TypeError(`table '${name}' searches text, so its changes must be logged`);
    }

    // require text or JSON columns
    const kinds: ReadonlySet<string | undefined> = new Set(["text", "json"]);
    const untexted = search.find((property) => !kinds.has(columns[property]?.definition.kind));
    if (untexted !== undefined) {
        throw new TypeError(
            `table '${name}' searches '${untexted}', which is neither text nor JSON`,
        );
    }

    // read a JSON column's string values
    const searched = search.map((property) => present(columns[property], property));
    const objects = searched.flatMap((column) =>
        column.definition.kind === "json" ? [column.definition.name] : [],
    );

    return search.length === 0
        ? undefined
        : new FullTextIndex(
              search,
              searched.map((column) => column.definition.name),
              sqlName,
              new Set(objects),
          );
}
