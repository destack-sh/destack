import { canonicalize, present, type Identifier } from "@destack/schema";
import { Policy } from "@destack/access";
import { Scope } from "@destack/sync";
import {
    type ColumnBuilder,
    Composite,
    type ColumnBuilderMap,
    defineTable,
    identifier,
    text,
    type Insert,
    type Select,
    type Table,
    type TableColumnMap,
    Expression,
} from "@destack/db";
import type { ModuleMetadata, PackageId } from "@destack/package";
import type { Field, FieldColumn, FieldsByColumn, RecordOf, TextField } from "../field/field.ts";
import type { RecordBuilderMap, RecordFieldMap, WriterBuilderMap } from "../trait/record.ts";
import type { ManagerColumns } from "../trait/record.ts";
import type {
    DeletionBuilderMap,
    DeletionColumns,
    DeletionFieldMap,
    DeletionFields,
} from "../trait/recoverable.ts";
import type { ArchiveBuilderMap, ArchiveColumns } from "../trait/archivable.ts";
import type { ParentFieldMap } from "../trait/nested.ts";
import type { TraitObject } from "../trait/trait.ts";
import type { SuspensionColumns } from "../trait/suspendable.ts";
import { controlled, type ApprovalColumns, type ControlledColumns } from "../trait/controlled.ts";
import { ObjectConstraint } from "./constraint.ts";
import { claimReservation } from "../claim/reservation.ts";
import { type SnakeCase, Casing } from "./name.ts";
import {
    ObjectScope,
    ObjectType,
    type TraitInstance,
    type ObjectAggregate,
    type ObjectDefinition,
    type ObjectIndex,
    type ObjectStorage,
} from "./object.ts";

/** The column builders fields create, by property name. */
type FieldBuilderMap<Fields extends Readonly<Record<string, Field>>> = {
    [
        Property in keyof Fields as Fields[Property] extends TextField ? never : Property
    ]: Fields[Property] extends Field<infer Configuration>
        ? ColumnBuilder<
              FieldColumn<
                  Configuration["value"],
                  Configuration["required"],
                  Configuration["default"],
                  Configuration["sensitive"]
              >
          >
        : never;
};

/** The column with each object's scope. */
type ScopeBuilderMap<Scope> = Scope extends "universe"
    ? { scope: ColumnBuilder<FieldColumn<string, true, true>> }
    : string extends Scope
      ? { scope: ColumnBuilder<FieldColumn<string, true, false>> }
      : Scope extends string
        ? { scope: ColumnBuilder<FieldColumn<Identifier<Scope>, true, false>> }
        : { scope: ColumnBuilder<FieldColumn<string, true, false>> };

/** The columns of a controlled object. */
type ControlledBuilderMap<Reconciled> = Reconciled extends { readonly approval: true }
    ? ControlledColumns & DeletionColumns & ApprovalColumns
    : Reconciled extends true
      ? ControlledColumns & DeletionColumns
      : {};

/** The column of a suspendable object. */
type SuspensionBuilderMap<Suspendable> = Suspendable extends undefined ? {} : SuspensionColumns;

/** Every column a trait may add. */
type TraitBuilderMap = {
    purgedAt: ColumnBuilder<FieldColumn<number, false, false>>;
    number: ColumnBuilder<FieldColumn<number, false, false>>;
} & DeletionColumns &
    ArchiveColumns &
    ControlledColumns &
    SuspensionColumns &
    ManagerColumns;

/** The record fields a definition's constraints list: each column, a reference by its name. */
export type ConstraintColumn<Fields extends Readonly<Record<string, Field>>, Storage = "durable"> =
    | (keyof RecordOf<Fields, Record<StoredColumn<Fields, Storage>, unknown>> & string)
    | "parent";

/** The columns an object stores, by property, its text fields aside. */
export type StoredColumn<Fields extends Readonly<Record<string, Field>>, Storage> = (
    | keyof RecordBuilderMap
    | keyof WriterBuilderMap<Storage>
    | "scope"
    | keyof TraitBuilderMap
    | {
          [
              Property in keyof FieldsByColumn<Fields>
          ]: FieldsByColumn<Fields>[Property] extends TextField ? never : Property;
      }[keyof FieldsByColumn<Fields>]
) &
    string;

/** The option a definition gives a trait, undefined without the trait. */
export type TraitOf<Traits, Name extends string> = Traits extends {
    readonly [Key in Name]: infer Option;
}
    ? Option
    : undefined;

/** Every field of an object: its declaration's and those its traits add. */
export type ObjectFields<
    Fields extends Readonly<Record<string, Field>>,
    Traits = {},
    Storage = "durable",
    Identity extends string = string,
> = Fields &
    RecordFieldMap<Storage> &
    ParentFieldMap<Identity, TraitOf<Traits, "nested">> &
    DeletionFieldMap<TraitOf<Traits, "recoverable">> &
    (TraitOf<Traits, "controlled"> extends true | { readonly approval: true }
        ? DeletionFields
        : {});

/** Every column of an object's derived table. */
export type ObjectBuilderMap<
    Name extends string,
    Scope,
    Fields extends Readonly<Record<string, Field>>,
    Traits = {},
    Identity extends string = Name,
    Storage = "durable",
> = RecordBuilderMap<Identity, Storage> &
    WriterBuilderMap<Storage> &
    ScopeBuilderMap<Scope> &
    DeletionBuilderMap<TraitOf<Traits, "recoverable">> &
    ArchiveBuilderMap<TraitOf<Traits, "archivable">> &
    ControlledBuilderMap<TraitOf<Traits, "controlled">> &
    SuspensionBuilderMap<TraitOf<Traits, "suspendable">> &
    FieldBuilderMap<FieldsByColumn<ObjectFields<Fields, Traits, Storage, Identity>>>;

/** The table of any object with some traits, for code generic over a trait's columns. */
export type TraitTable<Traits> = ObjectTable<string, unknown, {}, Traits>;

/** The table of an object's name, scope, fields and traits, any object's without arguments. */
export type ObjectTable<
    Name extends string = string,
    Scope = unknown,
    Fields extends Readonly<Record<string, Field>> = {},
    Traits = {},
    Identity extends string = Name,
    Storage = "durable",
> = Table<
    SnakeCase<Name>,
    TableColumnMap<
        ObjectBuilderMap<Name, Scope, Fields, Traits, Identity, Storage>,
        SnakeCase<Name>
    >
> &
    TableColumnMap<
        ObjectBuilderMap<Name, Scope, Fields, Traits, Identity, Storage>,
        SnakeCase<Name>
    > & {
        /** The shapes the table's records take, in types alone, each reference as one value. */
        readonly $record?: {
            readonly select: RecordOf<
                ObjectFields<Fields, Traits, Storage, Identity>,
                Select<ObjectRows<Name, Scope, Fields, Traits, Identity, Storage>>
            >;
            readonly insert: RecordOf<
                ObjectFields<Fields, Traits, Storage, Identity>,
                Insert<ObjectRows<Name, Scope, Fields, Traits, Identity, Storage>>,
                "insert"
            >;
        };
    };

/** An object type's table as its columns alone. */
type ObjectRows<
    Name extends string,
    Scope,
    Fields extends Readonly<Record<string, Field>>,
    Traits,
    Identity extends string,
    Storage,
> = Table<
    SnakeCase<Name>,
    TableColumnMap<
        ObjectBuilderMap<Name, Scope, Fields, Traits, Identity, Storage>,
        SnakeCase<Name>
    >
>;

/** An object type's table: derived from its traits, scope and fields. */
export const ObjectTable = {
    /** Read the column of a definition's key, absent without a key. */
    keyColumn(key: ObjectDefinition["key"]): string | undefined {
        return typeof key === "object" ? key.on : key;
    },

    /** Decide whether deleting a type's objects first records it, for a trash or controller. */
    defersDeletion(
        definition: { readonly recoverable?: unknown },
        traits: readonly TraitInstance[],
    ): boolean {
        return (
            definition.recoverable !== undefined ||
            traits.some((applied) => applied.trait === controlled)
        );
    },

    /** Read the fields an object has: its traits' and its declaration's, by name. */
    fields(
        definition: ObjectDefinition,
        applied: readonly TraitInstance[],
        object: TraitObject,
    ): Readonly<Record<string, Field>> {
        const added = applied.map(({ trait, options }) => trait.fields?.(options, object) ?? {});

        return Object.fromEntries(
            [...added, definition.fields ?? {}].flatMap((each) => Object.entries(each)),
        );
    },

    /** Read the references a type's rows store over several columns, each as one value. */
    composites(
        fields: Readonly<Record<string, Field>>,
        columns: readonly string[],
        name: string,
    ): Record<string, Composite> {
        // take each reference field's composite under its name
        const composites = Object.entries(fields).flatMap(([property, field]) => {
            const composite = field.composite(property);

            return composite === undefined ? [] : [[property, composite] as const];
        });

        // refuse a reference whose one value would hide a column of the same name
        const names = new Set(columns);
        const hidden = composites.find(([property]) => names.has(property));
        if (hidden !== undefined) {
            throw new TypeError(
                `reference '${hidden[0]}' of '${name}' is invalid: a column has its name`,
            );
        }

        return Object.fromEntries(composites);
    },

    /** Derive an object's table from its traits, scope and fields. */
    derive(
        definition: ObjectDefinition,
        applied: readonly TraitInstance[],
        packageId: PackageId,
        module: ModuleMetadata | undefined,
        self: () => ObjectType,
    ): Table {
        // describe the object to its traits, whose table exists once derived and type once assembled
        const name = definition.name;
        const keyColumn = ObjectTable.keyColumn(definition.key);
        let derived: Table | undefined;
        const table = () => present(derived, `the table of ${name}`);
        const object: TraitObject = {
            name,
            identity: definition.identity ?? name,
            packageId,
            table,
            type: self,
            storage: ObjectType.storageKind(definition.storage),
            isPrincipal: definition.represents !== undefined,
            isUniverseOnly: ObjectType.isUniverseOnly(definition),
        };

        // build the columns and gather the dependents, aggregates and tree the traits add
        const builders = ObjectTable.columns(definition, applied, object);
        const added = applied.map(({ trait, options }) => trait.table?.(options, object) ?? {});
        const tree = added.find((traitTable) => traitTable.tree !== undefined)?.tree;
        const fullText = added
            .flatMap((traitTable) => traitTable.fullText ?? [])
            .filter((property) => Object.hasOwn(builders, property));

        // define the table
        const tableName = Casing.snake(name);
        const defined = defineTable(
            tableName,
            builders,
            {
                constraints: (built) => [
                    ...applied.flatMap(({ trait, options }) =>
                        trait.constraints(options, tableName, built),
                    ),
                    ...Object.entries(definition.constraints ?? {}).map(([constraint, declared]) =>
                        ObjectConstraint.build(constraint, declared, table()),
                    ),
                    // make each key unique among the live objects of its scope
                    ...(keyColumn === undefined
                        ? []
                        : [
                              ObjectConstraint.build(
                                  "unique_key",
                                  {
                                      kind: "index",
                                      on: ["scope", keyColumn],
                                      unique: true,
                                      ...(ObjectTable.defersDeletion(definition, applied)
                                          ? { where: { deletedAt: { isNull: true } } }
                                          : {}),
                                  },
                                  table(),
                              ),
                          ]),
                ],
                // maintain the aggregates of these objects and of their attachments
                aggregates: [
                    ...ObjectTable.declaredAggregates(definition, table),
                    ...added.flatMap((traitTable) => traitTable.aggregates ?? []),
                ],
                // add the traits' dependents
                dependents: added.flatMap((traitTable) => traitTable.dependents ?? []),
                // rename the columns of renamed fields in place and convert stored rows
                moved: { columns: ObjectTable.renames(definition, builders) },
                ...(definition.convert === undefined
                    ? {}
                    : { convert: ObjectTable.conversions(definition, builders) }),
                // record history for tracked objects, append events, and index a tree
                log: ObjectTable.readLog(definition, object.storage),
                ...(tree === undefined ? {} : { tree }),
                ...(fullText.length === 0 ? {} : { fullText }),
                ...(definition.predefined === undefined
                    ? {}
                    : { predefined: definition.predefined }),
                // read each reference as one value over its columns
                composites: ObjectTable.composites(
                    ObjectTable.fields(definition, applied, object),
                    Object.keys(builders),
                    name,
                ),
                // index the objects' names at the claim home across databases
                globalIndexes: () =>
                    Object.entries(definition.indexes ?? {}).map(([indexName, declared]) => ({
                        name: ObjectTable.indexName(packageId, name, indexName, declared),
                        declaration: canonicalize({
                            on: declared.on,
                            across: declared.across().name,
                            fold: declared.fold ?? null,
                        }),
                        id: "id",
                        scope: "scope",
                        outbox: claimReservation,
                    })),
            },
            module,
        );
        derived = defined;

        return defined;
    },

    /** Read the identity of a type's index: its shared namespace, or the type's own index. */
    indexName(
        packageId: PackageId,
        typeName: string,
        indexName: string,
        declared: ObjectIndex,
    ): string {
        return declared.namespace ?? `${packageId}/${typeName}/${indexName}`;
    },

    /** Log a table's changes: tracked history, event appends, a controlled generation. */
    readLog(definition: ObjectDefinition, storage: ObjectStorage) {
        // append only events
        if (storage === "events") {
            return { appendOnly: true };
        }

        // keep the history of tracked objects and of ones declaring it, and tell a controlled object's observations by its generation
        const isKept = definition.tracked !== undefined || definition.retention === "history";

        return {
            ...(isKept ? { retention: "history" as const } : {}),
            ...(definition.controlled === undefined ? {} : { generation: "generation" }),
        };
    },

    /** Build an object's columns: the record trait's, the scope, other traits' and the fields'. */
    columns(
        definition: ObjectDefinition,
        applied: readonly TraitInstance[],
        object: TraitObject,
    ): ColumnBuilderMap {
        // require the record trait first
        const [record, ...others] = applied;
        if (record === undefined) {
            throw new TypeError(`object '${definition.name}' has no record trait`);
        }

        // build the field columns, the traits' fields among them, with text in chunks
        const fields = Object.fromEntries(
            Object.entries(ObjectTable.fields(definition, applied, object))
                .flatMap(([name, field]) => Object.entries(field.expand(name)))
                .filter(([, field]) => field.type !== "text")
                .map(([property, field]) => [
                    property,
                    field.column(Casing.snake(property), object.identity, object.storage),
                ]),
        );

        return {
            ...record.trait.columns(record.options, object),
            scope: ObjectTable.scopeColumn(definition.scope ?? []),
            ...Object.fromEntries(
                others.flatMap(({ trait, options }) =>
                    Object.entries(trait.columns(options, object)),
                ),
            ),
            ...fields,
        };
    },

    /** List the aggregates a definition declares, skipping an attachment's parent aggregates. */
    declaredAggregates(definition: ObjectDefinition, table: () => Table) {
        const isAttachment = definition.nested?.in === "any";

        return Object.entries(definition.aggregates ?? {})
            .filter(([, aggregate]) => !(aggregate.via === undefined && isAttachment))
            .map(([column, aggregate]) => ({
                into: () => ObjectTable.findHolder(definition, aggregate, table()),
                column,
                key: aggregate.via ?? "parentId",
                ...(aggregate.function === "count"
                    ? { function: aggregate.function }
                    : { function: aggregate.function, value: aggregate.value }),
                ...(aggregate.where === undefined ? {} : { where: aggregate.where }),
            }));
    },

    /** Read a definition's row conversions apart from renames, a removed field by its column. */
    conversions(
        definition: Pick<ObjectDefinition, "convert">,
        columns: Readonly<Record<string, unknown>>,
    ): Readonly<Record<string, Readonly<Record<string, Expression>>>> {
        // read a field the table still has by its name, and a removed one by the column storing it
        const columnOf = (field: string) =>
            Object.hasOwn(columns, field) ? field : Casing.snake(field);

        return Object.fromEntries(
            Object.entries(definition.convert ?? {}).map(([release, assignments]) => [
                release,
                Object.fromEntries(
                    Object.entries(assignments).flatMap(([field, expression]) =>
                        renamedFrom(columns, expression) === undefined
                            ? [[field, Expression.rename(expression, columnOf)]]
                            : [],
                    ),
                ),
            ]),
        );
    },

    /** Map each renamed field to its previous column, as its conversion states it. */
    renames(
        definition: ObjectDefinition,
        columns: Readonly<Record<string, unknown>>,
    ): Record<string, string> {
        // take each conversion copying a column the table no longer has as that field's rename
        const renames = Object.values(definition.convert ?? {}).flatMap((assignments) =>
            Object.entries(assignments).flatMap(([field, expression]): [string, string][] => {
                const previous = renamedFrom(columns, expression);

                return previous === undefined ? [] : [[field, Casing.snake(previous)]];
            }),
        );

        return Object.fromEntries(renames);
    },

    /** Find the table with an aggregate. */
    findHolder(definition: ObjectDefinition, aggregate: ObjectAggregate, fallback: Table): Table {
        // follow the reference field or the parent
        const field = aggregate.via === undefined ? undefined : definition.fields?.[aggregate.via];
        const parent = definition.nested?.in;
        const holder = field?.target?.() ?? (typeof parent === "string" ? undefined : parent);
        if (aggregate.via !== undefined && field?.target === undefined) {
            throw new TypeError(
                `aggregate of '${definition.name}' has no reference '${aggregate.via}'`,
            );
        }
        if (aggregate.via === undefined && definition.nested === undefined) {
            throw new TypeError(`aggregate of '${definition.name}' needs a parent or a reference`);
        }

        return holder?.table ?? fallback;
    },

    /** Declare the objects' scope column: any scope, the universe, or one scope type's ids. */
    scopeColumn(declared: ObjectScope | readonly ObjectScope[]) {
        // take any scope of several types
        if (ObjectScope.isList(declared)) {
            return text("scope").notNull();
        }
        // default to the universe
        else if (declared === Scope.universe.id) {
            return text("scope").notNull().default(Scope.universe.id);
        }
        // take one principal's identifiers, such as a space's
        else if (declared instanceof Policy) {
            return identifier("scope", declared.name).notNull();
        }
        // take one scope type's identifiers
        else {
            return identifier("scope", declared.identity).notNull();
        }
    },
};

/** Read the column a conversion renames from: one the table no longer has. */
function renamedFrom(
    columns: Readonly<Record<string, unknown>>,
    expression: Expression,
): string | undefined {
    return expression.kind === "column" && !Object.hasOwn(columns, expression.name)
        ? expression.name
        : undefined;
}
