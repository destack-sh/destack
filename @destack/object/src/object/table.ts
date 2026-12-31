import { ObjectLifecycle } from "./lifecycle.ts";
import { canonicalize, Duration, present, type Identifier } from "@destack/schema";
import { Policy } from "@destack/access";
import { ObjectTypeReference, Scope } from "@destack/sync";
import {
    type ColumnBuilder,
    type Stored,
    type ColumnBuilderMap,
    defineTable,
    identifier,
    text,
    type Insert,
    type Select,
    type Table,
    type TableColumnMap,
    type TableRestore,
    type TableTags,
    Expression,
    type OpenCondition,
} from "@destack/db";
import type { ModuleMetadata, PackageId } from "@destack/package";
import type {
    Field,
    FieldColumn,
    FieldsByColumn,
    RecordOf,
    RollupField,
    TextField,
} from "../field/field.ts";
import type { RecordBuilderMap, RecordFieldMap, WriterBuilderMap } from "../trait/record.ts";
import type { ManagerColumns } from "../trait/record.ts";
import type {
    DeletionBuilderMap,
    DeletionColumns,
    DeletionFieldMap,
    DeletionFields,
} from "../trait/trashable.ts";
import type { ArchiveBuilderMap, ArchiveColumns } from "../trait/archivable.ts";
import type { TemplateBuilderMap } from "../trait/templated.ts";
import type { ParentFieldMap } from "../trait/nested.ts";
import type { TraitObject } from "../trait/trait.ts";
import type { SuspensionFieldMap } from "../trait/suspendable.ts";
import type { SnoozeFieldMap } from "../trait/snoozable.ts";
import type { VerificationFieldMap } from "../trait/verifiable.ts";
import {
    controlled,
    Controlled,
    type ApprovalColumns,
    type ControlledColumns,
    type ControlledDefinition,
} from "../trait/controlled.ts";
import { ObjectConstraint } from "./constraint.ts";
import { FormerKey, formerKey } from "./former.ts";
import { claimReservation } from "../claim/reservation.ts";
import { type SnakeCase, Casing } from "./name.ts";
import { StateMachine } from "../field/field.ts";
import {
    ObjectScope,
    ObjectType,
    type TraitInstance,
    type ObjectDefinition,
    type ObjectIndex,
    type ObjectStorage,
} from "./object.ts";

/** The column builders fields create, by property name. */
type FieldBuilderMap<Fields extends Readonly<Record<string, Field>>> = {
    [
        Property in keyof Fields as Fields[Property] extends TextField | RollupField
            ? never
            : Property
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
    : Reconciled extends ControlledDefinition
      ? ControlledColumns & DeletionColumns
      : {};

/** Every column a trait may add. */
type TraitBuilderMap = {
    purgedAt: ColumnBuilder<FieldColumn<number, false, false>>;
    number: ColumnBuilder<FieldColumn<number, false, false>>;
} & DeletionColumns &
    ArchiveColumns &
    ControlledColumns &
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
          [Property in keyof FieldsByColumn<Fields>]: FieldsByColumn<Fields>[Property] extends
              | TextField
              | RollupField
              ? never
              : Property;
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
    DeletionFieldMap<TraitOf<Traits, "trashable">> &
    VerificationFieldMap<TraitOf<Traits, "verifiable">> &
    SnoozeFieldMap<TraitOf<Traits, "snoozable">> &
    SuspensionFieldMap<TraitOf<Traits, "suspendable">> &
    (TraitOf<Traits, "controlled"> extends ControlledDefinition ? DeletionFields : {});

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
    DeletionBuilderMap<TraitOf<Traits, "trashable">> &
    ArchiveBuilderMap<TraitOf<Traits, "archivable">> &
    TemplateBuilderMap<TraitOf<Traits, "templated">> &
    ControlledBuilderMap<TraitOf<Traits, "controlled">> &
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

    /** Read the lifecycle of a definition's objects from its traits, before its type exists. */
    lifecycle(definition: ObjectDefinition, traits: readonly TraitInstance[]): ObjectLifecycle {
        const options = traits.find((applied) => applied.trait === controlled)?.options;
        const finalizers = options === undefined ? [] : Controlled.declared(options).finalizers;

        return new ObjectLifecycle(definition, finalizers, () => {
            throw new TypeError(`the table of '${definition.name}' is unavailable: not built yet`);
        });
    },

    /** Read the partial condition of a unique key: the rows it covers, none when it covers all. */
    unique(
        definition: ObjectDefinition,
        traits: readonly TraitInstance[],
    ): { where?: OpenCondition } {
        const unique = ObjectTable.lifecycle(definition, traits).unique;

        return Object.keys(unique).length === 0 ? {} : { where: unique };
    },

    /** Describe an object to its traits: its table once derived, and its type once assembled. */
    object(
        definition: ObjectDefinition,
        packageId: PackageId,
        table: () => Table,
        self: () => ObjectType,
    ): TraitObject {
        return {
            name: definition.name,
            identity: definition.identity ?? definition.name,
            packageId,
            table,
            type: self,
            storage: ObjectType.storageKind(definition.storage),
            isPrincipal: definition.represents !== undefined,
            isUniverseOnly: ObjectType.isUniverseOnly(definition),
        };
    },

    /** Read the fields an object has: its traits', its declaration's, and its states' times. */
    fields(
        definition: ObjectDefinition,
        applied: readonly TraitInstance[],
        object: TraitObject,
    ): Readonly<Record<string, Field>> {
        // read the traits' fields and the declared ones
        const added = applied.map(({ trait, options }) => trait.fields?.(options, object) ?? {});
        const declared = definition.fields ?? {};

        // add the time each state field last changed, which the store stamps
        const times = Object.entries(declared).flatMap(([name, each]) =>
            each.machine === undefined
                ? []
                : [[StateMachine.changed(name), each.changeTime()] as const],
        );

        return Object.fromEntries([
            ...[...added, declared].flatMap((each) => Object.entries(each)),
            ...times,
        ]);
    },

    /** Read the references, structs and variants a type's rows store over several columns. */
    composites(
        fields: Readonly<Record<string, Field>>,
        columns: readonly string[],
        name: string,
    ): Record<string, Stored> {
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

    /** Read what a restore writes: only absent resources, and events in a space without any. */
    restore({ restore, provisioned }: ObjectDefinition, storage: ObjectStorage): TableRestore {
        const byStorage = storage === "events" ? "history" : "all";

        return restore ?? (provisioned === undefined ? byStorage : "missing");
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
        const object = ObjectTable.object(definition, packageId, table, self);

        // build the columns and gather the dependents and tree the traits add
        const builders = ObjectTable.columns(definition, applied, object);
        const added = applied.map(({ trait, options }) => trait.table?.(options, object) ?? {});
        const tree = added.find((traitTable) => traitTable.tree !== undefined)?.tree;
        const fullText = added
            .flatMap((traitTable) => traitTable.fullText ?? [])
            .filter((property) => Object.hasOwn(builders, property));

        // tag a durable table with its traits and its type
        const tags: TableTags | undefined =
            object.storage === "durable"
                ? {
                      names: [
                          ...applied.flatMap(({ trait, options }) => [
                              ...(trait.key === undefined ? [] : [trait.key]),
                              ...(trait.tags?.(options) ?? []),
                          ]),
                          ObjectTypeReference.key({ packageId, type: name }),
                      ],
                      where: { parentPackageId: packageId, parentType: name },
                  }
                : undefined;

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
                                      ...ObjectTable.unique(definition, applied),
                                  },
                                  table(),
                              ),
                          ]),
                ],
                // add the dependents of the traits and the former keys, and the parents
                dependents: [
                    ...added.flatMap((traitTable) => traitTable.dependents ?? []),
                    ...(FormerKey.isKept(self())
                        ? [
                              {
                                  from: () => formerKey,
                                  key: "objectId",
                                  where: { packageId, type: name },
                                  onDelete: "cascade" as const,
                              },
                          ]
                        : []),
                ],
                parents: added.flatMap((traitTable) => traitTable.parents ?? []),
                ...(tags === undefined ? {} : { tags }),
                // rename the columns of renamed fields in place and convert stored rows
                moved: { columns: ObjectTable.renames(definition, builders) },
                ...(definition.convert === undefined
                    ? {}
                    : { convert: ObjectTable.conversions(definition, builders) }),
                // record history for tracked objects, append events, and index a tree
                log: ObjectTable.readLog(definition, self(), object.storage),
                restore: ObjectTable.restore(definition, object.storage),
                ...(tree === undefined ? {} : { tree }),
                ...(fullText.length === 0 ? {} : { fullText }),
                ...(definition.predefined === undefined
                    ? {}
                    : { predefined: definition.predefined }),
                // read each reference as one value over its columns
                composites: ObjectTable.composites(self().fields, Object.keys(builders), name),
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
    readLog(definition: ObjectDefinition, type: ObjectType, storage: ObjectStorage) {
        // store events in the log alone, or append them to their table, logged until they flush
        const written = definition.storage;
        if (storage === "events" && typeof written === "object" && written.buffer === "log") {
            return { retention: "checkpoint" as const };
        } else if (storage === "events" && typeof written === "object") {
            return { appendOnly: true, window: Duration.milliseconds(written.flush.maxAge) };
        }

        // keep the history of tracked objects, of their history relations and of ones declaring it
        const isContent = Object.values(type.leaves).some((field) => field.isContent);
        const isKept =
            definition.tracked !== undefined || definition.retention === "history" || isContent;

        // tell a controlled object's observations by its generation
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
            Object.entries(object.type().fields)
                .flatMap(([name, field]) => Object.entries(field.expand(name)))
                .filter(([, field]) => field.type !== "text" && field.type !== "rollup")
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
                            ? [[columnOf(field), Expression.rename(expression, columnOf)]]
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
        const columnOf = (field: string) =>
            Object.hasOwn(columns, field) ? field : Casing.snake(field);
        const renames = Object.values(definition.convert ?? {}).flatMap((assignments) =>
            Object.entries(assignments).flatMap(([field, expression]): [string, string][] => {
                const previous = renamedFrom(columns, expression);

                return previous === undefined ? [] : [[columnOf(field), Casing.snake(previous)]];
            }),
        );

        return Object.fromEntries(renames);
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
