import {
    type InsertRecord,
    type JsonOf,
    jsonShape,
    type Select,
    type SelectRecord,
    TABLE,
    type Table,
    type TableCondition,
} from "@destack/db";
import { ObjectReference, Scope, RequestId } from "@destack/sync";
import {
    type Identifier,
    type JsonValue,
    mapValues,
    type MergePatch,
    present,
    schema,
} from "@destack/schema";
import { PackageVersion } from "@destack/package";
import { ROLLUP_SCALAR } from "../field/field.ts";
import { FractionalIndex } from "../field/fractional-index.ts";
import { eventIterator, Procedure } from "../procedure/index.ts";
import { MAX_PAGE_LIMIT } from "./page.ts";
import { ParentInput } from "../trait/nested.ts";
import { TextSpan } from "../sequence/index.ts";
import type {
    FillField,
    GuardedField,
    GuardedColumn,
    ObjectType,
    SensitiveField,
    RollupValues,
    PatchedFieldName,
    TextFieldName,
    UpdateField,
    CreateField,
} from "../object/object.ts";
import type { MethodKind } from "./kind.ts";
import { Casing } from "../object/name.ts";
import { WriterId } from "../replica/replica.ts";
import { Method, type MoveParent } from "./method.ts";
import type { InputObject, InputSchema } from "./input.ts";
import type { RecordProcedures } from "./builder.ts";
import type { TrashableProcedures } from "../trait/trashable.ts";
import type { ArchivableProcedures } from "../trait/archivable.ts";
import type { MoveProcedures } from "../trait/move.ts";
import type { BindableProcedures } from "../trait/bindable.ts";
import type { TrackedProcedures } from "../trait/tracked.ts";
import type { UndoableProcedures } from "../trait/undoable.ts";
import type { TextProcedures } from "../trait/text.ts";
import type { TransitionProcedures } from "../trait/transition.ts";

/** The most spans a written text carries: 100,000 characters with a mark changing every five. */
export const TEXT_SPANS = 20_000;

/** Shared non-empty string validator for scope route parameters. */
const NON_EMPTY_STRING = schema.string().min(1);

/** Shared text spans validator for read rows. */
const TEXT_SPANS_READ = schema.array(TextSpan);

/** Shared optional text spans validator for written inputs. */
const TEXT_SPANS_WRITE = schema.exactOptional(schema.array(TextSpan).max(TEXT_SPANS));

/** Shared nullable rollup scalar validator. */
const NULLABLE_ROLLUP_SCALAR = schema.nullable(ROLLUP_SCALAR);

/** Shared integer rollup validator. */
const REQUIRED_ROLLUP_NUMBER = schema.number().int();

/** Shared nullable rollup number validator. */
const NULLABLE_ROLLUP_NUMBER = schema.nullable(schema.number());

/** Shared optional template reference validator. */
const OPTIONAL_TEMPLATE = schema.exactOptional(ObjectReference);

/** Shared optional fractional index validator. */
const OPTIONAL_POSITION = schema.exactOptional(FractionalIndex);

/** Shared optional reference fields for parent inputs. */
const OPTIONAL_PACKAGE_ID = schema.exactOptional(ObjectReference.shape.packageId);

/** Shared optional reference type for parent inputs. */
const OPTIONAL_TYPE = schema.exactOptional(ObjectReference.shape.type);

/** Shared optional reference scope for parent inputs. */
const OPTIONAL_SCOPE = schema.exactOptional(ObjectReference.shape.scope);

/** The schemas an object's procedures compose. */
export interface ObjectSchema {
    /** The object as a write leaves it. */
    readonly row: schema.Object<Record<string, schema.Schema>>;
    /** The object as reads see it: its row with its rollups. */
    readonly read: schema.Object<Record<string, schema.Schema>>;
    /** The fields selecting the scope. */
    readonly scope: InputObject;
    /** The fields selecting one object. */
    readonly target: InputObject;
    /** The identifier a creation may choose, and an event's identity and time. */
    readonly created: InputObject["shape"];
    /** The parent a created object belongs to. */
    readonly parent: InputObject["shape"];
    /** The template a creation of a templated object copies. */
    readonly template: InputObject["shape"];
    /** The objects a creation's attachments point to, by the attachments' plural. */
    readonly attached: InputObject["shape"];
    /** The parent a moved object moves to. */
    readonly destination: InputObject["shape"];
    /** The place among its siblings a moved object of an ordered type takes. */
    readonly placement: InputObject["shape"];
    /** The sibling a created object of an ordered type goes after, none for an unordered type. */
    readonly anchor: InputObject["shape"];
    /** The field identifying a mutation: its request identifier or client. */
    readonly replay: InputObject["shape"];
    /** The columns a server-only creation writes for the calling principal it records. */
    readonly callers: InputObject["shape"];
    /** Read the columns a write takes. */
    readonly written: (
        names: readonly string[] | undefined,
        isPartial: boolean,
    ) => InputObject["shape"];
    /** Read the columns a write must set to non-null, as one sum type variant writes them. */
    readonly required: (names: readonly string[]) => InputObject["shape"];
    /** Read the columns a transition records, an optional one cleared by null. */
    readonly recorded: (names: readonly string[]) => InputObject["shape"];
    /** Read the fields selecting one object: its identifier, else a unique key's fields. */
    readonly at: (key: readonly string[] | undefined) => InputObject;
}

/** An HTTP method and a path below an object's collection. */
export interface Route {
    /** The HTTP method. */
    readonly method: "GET" | "POST" | "PATCH" | "DELETE";
    /** The path below the collection, empty for the collection itself. */
    readonly path: "" | `/${string}`;
}

/** How callers call one method. */
export interface MethodProcedure {
    /** The route below the object's collection. */
    readonly route: Route;
    /** The complete input: an object of fields, or one object per variant of a sum type. */
    readonly input: InputSchema;
    /** The output: a value or a stream of values. */
    readonly output: ProcedureOutput;
}

/** The fields paging a list. */
export const PageFields = {
    /** The continuation from the previous page. */
    cursor: schema.string().min(1).exactOptional(),
    /** The largest page to return. */
    limit: schema.number().int().min(1).max(MAX_PAGE_LIMIT).exactOptional(),
};

/** The revision a change requires. */
export const RevisionFields = {
    revision: schema
        .number()
        .int()
        .positive()
        .meta({ description: "Refuse the change if the object moved past this revision" })
        .exactOptional(),
};

/** The empty result of methods returning nothing. */
export const Empty = schema.object({});

/** Derive one procedure per method of an object type. */
export function objectProcedures<Object extends ObjectType>(
    object: Object,
): ObjectProcedures<Object> {
    return mapValues<
        Readonly<Record<string, Procedure<InputSchema, ProcedureOutput>>>,
        ObjectProcedures<Object>
    >(object.callable, (procedure) => procedure);
}

/** Derive one procedure per callable method of an object type, each parsing its input to JSON. */
export function callableProcedures(
    object: ObjectType,
): Readonly<Record<string, Procedure<InputSchema, ProcedureOutput>>> {
    // derive each method's procedure below its collection, in its scope's route
    const procedures: Record<string, Procedure<InputSchema, ProcedureOutput>> = {};
    for (const [name, method] of Object.entries(object.methods)) {
        if (!Method.isRouted(method)) {
            continue;
        }
        const collection: `/${string}` = `${object.route.prefix}/${Casing.kebab(object.plural)}`;
        const { route, input, output } = object.procedure(name);
        procedures[name] = ObjectProcedure.procedure(
            Procedure.of({
                package: PackageVersion.of(object.package),
                authentication: method.mutates ? "identity" : "public",
                permission: { rows: object.policy.permission(method.permission) },
                audit: false,
                convert: object.conversions(name),
            }),
            { method: route.method, path: `${collection}${route.path}` },
            input,
            method.isStreaming === true ? eventIterator(output) : output,
        );
    }

    return procedures;
}

/** Build the schemas an object's procedures compose. */
export function objectSchema(object: ObjectType): ObjectSchema {
    // read the identifier and the fields selecting the scope
    const id = object.table[TABLE].column("id").definition.json;
    const scopeField = object.route.field;
    const selection = schema.object(
        scopeField === undefined ? {} : { [scopeField]: NON_EMPTY_STRING },
    );

    // read the written columns, and the caller columns a server-only creation writes
    const written = ObjectProcedure.writtenSchema(object);
    const target = selection.extend({ id: object.addressSchema });

    // read a unique key's fields: the parent as the creation takes it, the other columns as written
    const keyShape = (key: readonly string[]): InputObject["shape"] => {
        const { parent } = ObjectProcedure.parentShapes(object);

        return {
            ...(key.includes("parent") ? parent : {}),
            ...written(
                key.filter((each) => each !== "parent"),
                false,
            ),
        };
    };

    // read a field's value schema, a reference's as its key column is nullable
    const field = (name: string) => {
        // take a composite's schema, as nullable as its key column
        const table = object.table[TABLE];
        const composite = table.composites[name];
        const { definition } = table.column(composite?.keyColumn ?? name);

        return { json: composite?.schema ?? definition.json, isNullable: definition.nullable };
    };
    const callers = Object.entries(object.fields)
        .filter(([, declared]) => declared.fill === "caller")
        .map(([name]) => name);

    // build the row and read schemas once, reusing row when no rollups exist
    const row = ObjectProcedure.rowSchema(object);
    const read = ObjectProcedure.readSchema(object, row);
    const nullableOptionalId = schema.exactOptional(schema.nullable(id));

    return {
        row,
        read,
        written,
        required: (names) => Object.fromEntries(names.map((name) => [name, field(name).json])),
        recorded: (names) =>
            Object.fromEntries(
                names.map((name) => {
                    // take an optional field's null, which clears it
                    const { json, isNullable } = field(name);

                    return [name, isNullable ? schema.nullable(json) : json];
                }),
            ),
        callers: written(callers, false),
        at: (key) => (key === undefined ? target : selection.extend(keyShape(key))),
        scope: selection,
        target,
        created:
            object.storage === "events"
                ? { id, time: object.table[TABLE].column("time").definition.json }
                : { id: schema.exactOptional(id) },
        ...ObjectProcedure.parentShapes(object),
        template: object.lifecycle.templated === undefined ? {} : { template: OPTIONAL_TEMPLATE },
        attached: attachedShape(object),
        placement: {
            after: nullableOptionalId,
            position: OPTIONAL_POSITION,
        },
        anchor: object.ordering === undefined ? {} : { after: nullableOptionalId },
        replay:
            object.storage === "ephemeral"
                ? { writerId: WriterId }
                : { requestId: RequestId.schema },
    };
}

/** Read the lists a creation takes the objects its attachments point to by. */
function attachedShape(object: ObjectType): InputObject["shape"] {
    return Object.fromEntries(
        object.attachedReferences.map(({ attachment, field }) => {
            // take a list of what the attachment's own creation takes at the field
            const written = ObjectProcedure.writtenSchema(attachment.object)([field], false);
            const reference = present(written[field], `the schema of '${field}'`);

            return [attachment.object.plural, schema.array(reference).exactOptional()];
        }),
    );
}

/** The route prefix and input field selecting an object's scope. */
export interface ScopeRoute {
    /** The path prefix, such as /spaces/{spaceId}. */
    readonly prefix: "" | `/${string}`;
    /** The input field with the scope identifier. */
    readonly field?: string;
}

/** Derive the scope route of an object type, or of one of its methods. */
export function scopeRoute(object: ObjectType): ScopeRoute {
    // route universe objects without a scope, and put the scope in a field for several or any
    const [single, ...others] = object.scopes;
    const scopes: readonly unknown[] = [object.scope].flat();
    if (object.isGlobal) {
        return { prefix: "" };
    }
    // refuse one policy as the scope, whose route its type's plural would name but a policy lacks
    else if (!Array.isArray(object.scope) && single === undefined) {
        throw new TypeError(`object ${object.name}: list a policy scope, or scope it by its type`);
    } else if (single === undefined || others.length > 0 || scopes.includes(Scope.universe.id)) {
        return { prefix: "", field: "scope" };
    }

    // put the scope in its type's route and identifier field
    return {
        prefix: `/${Casing.kebab(single.plural)}/{${single.identity}Id}`,
        field: `${single.identity}Id`,
    };
}

/** The schema a procedure outputs: a value or a stream of values. */
export type ProcedureOutput = Parameters<ReturnType<typeof Procedure.of>["output"]>[0];

/** A derived procedure with its input and output schemas. */
export type Procedure<Input extends schema.Schema, Output extends ProcedureOutput> = ReturnType<
    typeof ObjectProcedure.procedure<Input, Output>
>;

/** The procedures an object type's methods derive, by method name. */
export type MethodProcedures<Object extends ObjectType> = {
    readonly [Name in MethodName<Object>]: MethodProcedureOf<
        Object,
        Object["methods"][Name] & Method
    >;
};

/** The procedures callers call: those of an object type's routed methods, by method name. */
export type ObjectProcedures<Object extends ObjectType> = Pick<
    MethodProcedures<Object>,
    CallableName<Object>
>;

/** The names of an object type's methods. */
export type MethodName<Object extends ObjectType> = keyof Object["methods"] & string;

/** The names of an object type's routed methods. */
export type CallableName<Object extends ObjectType> = {
    [Name in keyof Object["methods"] & string]: [
        NonNullable<Object["methods"][Name]["visibility"]>,
    ] extends ["package" | "installation"]
        ? never
        : Name;
}[keyof Object["methods"] & string];

/** The procedure of a method whose kind is unknown: any input and output. */
type AnyProcedure = Procedure<
    | schema.Object<Readonly<Record<string, schema.Schema>>>
    | schema.DiscriminatedUnion<readonly schema.Object<Readonly<Record<string, schema.Schema>>>[]>,
    ProcedureOutput
>;

/** The procedure one method derives, by its kind, any procedure for a method of unknown kind. */
type MethodProcedureOf<
    Object extends ObjectType,
    Declaration extends Method,
> = MethodKind extends Declaration["kind"]
    ? AnyProcedure
    : (RecordProcedures<Object, Declaration> &
          TrashableProcedures<Object> &
          ArchivableProcedures<Object> &
          TransitionProcedures<Object, Declaration> &
          MoveProcedures<Object, Declaration> &
          BindableProcedures &
          TrackedProcedures<Object> &
          UndoableProcedures<Object> &
          TextProcedures<Object>)[Declaration["kind"]];

/** The names of an object type's mutating methods. */
export type MutationName<Object extends ObjectType> = {
    [Name in CallableName<Object>]: Object["methods"][Name] extends { mutates: true }
        ? Name
        : never;
}[CallableName<Object>];

/** The procedure one method derives. */
type ProcedureOf<
    Object extends ObjectType,
    Name extends MethodName<Object>,
> = MethodProcedures<Object>[Name] & {
    readonly "~orpc": { readonly inputSchema: schema.Schema; readonly outputSchema: schema.Schema };
};

/** The names of an object type's methods that change nothing. */
export type QueryName<Object extends ObjectType> = {
    [Name in CallableName<Object>]: Object["methods"][Name] extends { mutates: false }
        ? Name
        : never;
}[CallableName<Object>];

/** A method's input as a client gives it, without scope and request identifiers, per variant. */
export type MethodInput<Object extends ObjectType, Name extends MethodName<Object>> =
    string extends MethodName<Object>
        ? Readonly<Record<string, unknown>>
        : Conditioned<
              Object,
              Name,
              OmitEach<
                  schema.Input<ProcedureOf<Object, Name>["~orpc"]["inputSchema"]>,
                  | "requestId"
                  | (Object["storage"] extends "ephemeral" ? "writerId" : never)
                  | ScopeField<Object>
              >
          >;

/** A list method's input with its condition over the table's records, other inputs as given. */
type Conditioned<
    Object extends ObjectType,
    Name extends MethodName<Object>,
    Input,
> = Object["methods"][Name] extends { readonly kind: "list" }
    ? {
          readonly [Key in keyof Input]: Key extends "where"
              ? TableCondition<Object["table"]>
              : Input[Key];
      }
    : Input;

/** A method's input as its handler reads it, without scope and request identifiers, per variant. */
export type ParsedInput<Object extends ObjectType, Name extends MethodName<Object>> =
    string extends MethodName<Object>
        ? Readonly<Record<string, unknown>>
        : OmitEach<
              schema.Infer<ProcedureOf<Object, Name>["~orpc"]["inputSchema"]>,
              | "requestId"
              | (Object["storage"] extends "ephemeral" ? "writerId" : never)
              | ScopeField<Object>
          >;

/** A call's input: the method's input and its scope field. */
export type CallInput<Object extends ObjectType, Name extends MethodName<Object>> =
    string extends MethodName<Object>
        ? Readonly<Record<string, unknown>>
        : MethodInput<Object, Name> &
              (ScopeField<Object> extends keyof schema.Input<
                  ProcedureOf<Object, Name>["~orpc"]["inputSchema"]
              >
                  ? CallScope<Object>
                  : {});

/** The scope of a call, the running call's when absent; a store requires it. */
export type CallScope<Object extends ObjectType> = {
    readonly [Field in ScopeField<Object>]?: string;
};

/** The input placing a call in a scope: the type's scope field. */
export type ScopeInput<Object extends ObjectType> = {
    readonly [Field in ScopeField<Object>]: string;
};

/** The input identifying one object as a call's target: its scope field and its identifier. */
export type TargetInput<Object extends ObjectType> = ScopeInput<Object> & {
    readonly id: string;
};

/** Leave keys out of each member of a union. */
export type OmitEach<Value, Key extends PropertyKey> = Value extends unknown
    ? Omit<Value, Key>
    : never;

/** The result a method returns. */
export type MethodOutput<Object extends ObjectType, Name extends MethodName<Object>> =
    NonNullable<Object["methods"][Name]["isStreaming"]> extends true
        ? AsyncIterable<schema.Infer<NonNullable<Object["methods"][Name]["output"]>>>
        : schema.Infer<ProcedureOf<Object, Name>["~orpc"]["outputSchema"]>;

/** The input field of an object's scope identifier. */
export type ScopeField<Object extends ObjectType> =
    Object extends ObjectType<infer Configuration>
        ? Configuration["scope"] extends "universe"
            ? never
            : string extends Configuration["scope"]
              ? "scope"
              : `${Configuration["scope"]}Id`
        : never;

/** The fields selecting an object's scope. */
export type ScopeFields<Object extends ObjectType> = {
    [Field in ScopeField<Object>]: schema.Schema<string, string>;
};

/** The fields selecting one object. */
export type TargetFields<Object extends ObjectType> = ScopeFields<Object> & {
    id: IdSchema<Object>;
};

/** The validator of an object's identifier, accepting the plain string its brand reads. */
export type IdSchema<Object extends ObjectType> = RowIdSchema<Object["table"]>;

/** The validator of a table's row identifier, accepting the plain string its brand reads. */
export type RowIdSchema<Rows extends Table> = schema.Schema<
    JsonOf<Select<Rows>["id" & keyof Select<Rows>]>,
    string
>;

/** The value a field's validator accepts: an identifier or a reference's id as a plain string. */
type Accepted<Value> =
    Value extends Identifier<string>
        ? string
        : Value extends { readonly id: Identifier<string> }
          ? Omit<Value, "id"> & { readonly id: string }
          : Value;

/** The input field with the parent, a nested object's. */
type ParentField<Rows extends Table> = "parent" extends keyof SelectRecord<Rows> ? "parent" : never;

/** The value identifying an object's parent, as its record holds it. */
export type ParentValue<Rows extends Table> = NonNullable<
    SelectRecord<Rows>["parent" & keyof SelectRecord<Rows>]
>;

/** The parent a call gives, as a write takes it, any identifier as a string. */
export type ParentAccepted<Rows extends Table> = Accepted<
    NonNullable<InsertRecord<Rows>["parent" & keyof InsertRecord<Rows>]>
>;

/** Whether an object may have no parent. */
type IsOrphanable<Rows extends Table> = null extends SelectRecord<Rows>["parent" &
    keyof SelectRecord<Rows>]
    ? true
    : false;

/** A child's parent-selecting field. */
export type ParentFields<Object extends ObjectType> = RowParentFields<Object["table"]>;

/** The template a creation of a templated object copies. */
export type TemplateFields<Object extends ObjectType> = "templateId" extends keyof SelectRecord<
    Object["table"]
>
    ? { template: schema.ExactOptional<typeof ObjectReference> }
    : {};

/** The objects a creation's attachments point to, by the attachments' plural. */
export type AttachedFields<Object extends ObjectType> = {
    [Name in AttachedOf<Object>]: schema.ExactOptional<
        schema.Schema<readonly ObjectReference[], readonly (ObjectReference | { id: string })[]>
    >;
};

/** The plurals of the attachments a creation takes, none for a wide type. */
type AttachedOf<Object extends ObjectType> =
    Object extends ObjectType<infer Configuration>
        ? string extends Configuration["attached"]
            ? never
            : Configuration["attached"]
        : never;

/** The sibling a creation of an ordered object goes after, first for null, else last. */
export type AnchorFields<Object extends ObjectType> = "position" extends keyof SelectRecord<
    Object["table"]
>
    ? {
          after: schema.ExactOptional<
              schema.Schema<schema.Output<RowIdSchema<Object["table"]>> | null, string | null>
          >;
      }
    : {};

/** A child row's parent-selecting field, by its table. */
export type RowParentFields<Rows extends Table> = "parent" extends keyof SelectRecord<Rows>
    ? {
          [Field in ParentField<Rows>]: IsOrphanable<Rows> extends true
              ? schema.ExactOptional<schema.Schema<ParentValue<Rows>, ParentAccepted<Rows>>>
              : schema.Schema<ParentValue<Rows>, ParentAccepted<Rows>>;
      }
    : {};

/** The parent a moved object moves to, null where it may have none. */
type DestinationSchema<Object extends ObjectType> =
    IsOrphanable<Object["table"]> extends true
        ? schema.Schema<ParentValue<Object["table"]> | null, ParentAccepted<Object["table"]> | null>
        : schema.Schema<ParentValue<Object["table"]>, ParentAccepted<Object["table"]>>;

/** The parent a moved object moves to, optional where a move may keep the parent. */
export type DestinationFields<
    Object extends ObjectType,
    Parent extends MoveParent,
> = Parent extends "required"
    ? { [Field in ParentField<Object["table"]>]: DestinationSchema<Object> }
    : Parent extends "optional"
      ? { [Field in ParentField<Object["table"]>]: schema.ExactOptional<DestinationSchema<Object>> }
      : {};

/** The place among its siblings a moved object takes: after one, first for null, else last. */
export type PlacementFields<
    Object extends ObjectType,
    Parent extends MoveParent,
> = Parent extends "required"
    ? {}
    : {
          after: schema.ExactOptional<
              schema.Schema<schema.Output<RowIdSchema<Object["table"]>> | null, string | null>
          >;
          position: schema.ExactOptional<typeof FractionalIndex>;
      };

/** The field identifying a mutation: its request identifier or writer. */
export type ReplayFields<Object extends ObjectType = ObjectType> =
    Object["storage"] extends "ephemeral"
        ? { writerId: typeof WriterId }
        : { requestId: typeof RequestId.schema };

/** The keys a record may omit. */
type OptionalKeys<Record> = {
    [Key in keyof Record]-?: {} extends Pick<Record, Key> ? Key : never;
}[keyof Record];

/** The columns a creation or update writes. */
type WrittenName<Object extends ObjectType, Declaration extends Method> =
    | (string extends NonNullable<Declaration["fields"]>[number]
          ? Declaration extends { readonly kind: "create" | "createMany" }
              ? CreateField<Object["fields"]>
              : UpdateField<Object["fields"]>
          : NonNullable<Declaration["fields"]>[number])
    | (Declaration extends { readonly kind: "create" | "createMany" }
          ? [Exclude<NonNullable<Declaration["visibility"]>, "client">] extends [never]
              ? never
              : FillField<Object["fields"], "caller">
          : never);

/** The JSON validators of the columns a creation or update writes. */
export type WriteFields<
    Object extends ObjectType,
    Declaration extends Method,
    IsPartial extends boolean,
> = ColumnFields<Object, WrittenName<Object, Declaration>, IsPartial, FilledName<Declaration>> &
    (IsPartial extends true ? {} : TextFields<Object, WrittenName<Object, Declaration>>);

/** The text fields a creation writes first, each as the spans it starts with. */
type TextFields<Object extends ObjectType, Written extends string> = {
    readonly [Name in Extract<Written, TextFieldName<Object["fields"]>>]-?: schema.ExactOptional<
        schema.Schema<readonly TextSpan[]>
    >;
};

/** The columns a creation's handler fills, which its caller cannot give. */
type FilledName<Declaration extends Method> = NonNullable<
    Declaration["filled"]
>[number] extends infer Name extends string
    ? string extends Name
        ? never
        : Name
    : never;

/** One object per creation variant: the shared fields, its columns and its literal. */
export type VariantSchema<
    Object extends ObjectType,
    Declaration extends Method,
    Fields,
    Variants = NonNullable<Declaration["variants"]>,
> = schema.DiscriminatedUnion<
    {
        [Field in keyof Variants & string]: {
            [Value in keyof Variants[Field] & string]: schema.Object<
                Fields & { [Key in Field]: schema.Schema<Value, Value> } & ValueFields<
                        Object,
                        VariantField<Variants[Field][Value]>,
                        null
                    >
            >;
        }[keyof Variants[Field] & string];
    }[keyof Variants & string][]
>;

/** The JSON validators of the columns a write gives a value, refusing some values, such as null. */
export type ValueFields<
    Object extends ObjectType,
    Written extends string,
    Refused = never,
    Row = InsertRecord<Object["table"]>,
> = {
    [Key in Extract<Written, keyof Row>]-?: schema.Schema<
        JsonOf<Exclude<Row[Key], undefined | Refused>>,
        Accepted<JsonOf<Exclude<Row[Key], undefined | Refused>>>
    >;
};

/** The columns one variant writes. */
type VariantField<Fields> = Fields extends readonly (infer Field extends string)[] ? Field : never;

/** The JSON validators of the given columns, each optional to a partial write. */
export type ColumnFields<
    Object extends ObjectType,
    Written extends string,
    IsPartial extends boolean,
    Filled extends string = never,
    Row = InsertRecord<Object["table"]>,
    Name extends keyof Row = Extract<Written, keyof Row>,
> = {
    [
        Key in Exclude<Name, Filled> as IsPartial extends true
            ? never
            : Key extends OptionalKeys<Row>
              ? never
              : Key
    ]-?: schema.Schema<JsonOf<Row[Key]>, Accepted<JsonOf<Row[Key]>>>;
} & {
    [
        Key in Exclude<Name, Filled> as IsPartial extends true
            ? Key
            : Key extends OptionalKeys<Row>
              ? Key
              : never
    ]-?: schema.ExactOptional<
        schema.Schema<
            JsonOf<Exclude<Row[Key], undefined>>,
            IsPartial extends true
                ? Key extends PatchedFieldName<Object["fields"]>
                    ? MergePatch<Accepted<JsonOf<Exclude<Row[Key], undefined>>>>
                    : Accepted<JsonOf<Exclude<Row[Key], undefined>>>
                : Accepted<JsonOf<Exclude<Row[Key], undefined>>>
        >
    >;
};

/** A method's input fields. */
export type InputShape<Declaration extends Method> = [NonNullable<Declaration["input"]>] extends [
    never,
]
    ? {}
    : NonNullable<Declaration["input"]> extends schema.Object<infer Fields>
      ? Fields
      : {};

/** A custom method's schema: routing fields joined to its input, per variant for sum types. */
export type CustomSchema<Fields extends Readonly<Record<string, schema.Schema>>, Input> = [
    NonNullable<Input>,
] extends [never]
    ? schema.Object<Fields>
    : NonNullable<Input> extends schema.DiscriminatedUnion<infer Options>
      ? schema.DiscriminatedUnion<
            (Options[number] extends infer Option
                ? Option extends schema.Object<infer Extra>
                    ? schema.Object<Fields & Extra>
                    : never
                : never)[]
        >
      : schema.Object<
            Fields & (NonNullable<Input> extends schema.Object<infer Extra> ? Extra : {})
        >;

/** One object as callers see it, in its JSON form. */
export type RowSchema<Object extends ObjectType> = schema.Object<
    RowFields<
        JsonFields<Omit<SelectRecord<Object["table"]>, SensitiveField<Object["fields"]>>>,
        GuardedField<Object["fields"]> | GuardedColumn<Object>
    > &
        RowFields<
            { [Name in TextFieldName<Object["fields"]>]: readonly TextSpan[] },
            GuardedField<Object["fields"]>
        >
>;

/** One object as reads see it, in its JSON form: its row with its rollups. */
export type ReadSchema<Object extends ObjectType> = schema.Object<
    RowSchema<Object>["shape"] & {
        [Name in keyof RollupValues<Object["fields"]>]: schema.Schema<
            RollupValues<Object["fields"]>[Name]
        >;
    }
>;

/** Fields, each in its JSON form. */
type JsonFields<Row> = { [Name in keyof Row]: JsonOf<Row[Name]> };

/** The validators of a row's fields, the guarded ones accepting omission. */
type RowFields<Row, Guarded> = {
    [Name in Exclude<keyof Row, Guarded>]: schema.Schema<Row[Name]>;
} & {
    [Name in Extract<keyof Row, Guarded>]: schema.ExactOptional<schema.Schema<Row[Name]>>;
};

/** The procedures of an object's methods: their routes and input and output schemas. */
const ObjectProcedure = {
    /** Build an object's row as callers see it. */
    rowSchema(object: ObjectType): ObjectSchema["row"] {
        // leave out the sensitive fields, a composite one by any of its columns
        const definition = object.table[TABLE];
        const isAmong = (name: string, columns: readonly string[]) =>
            definition.stored([name]).some((column) => columns.includes(column));
        const readable = Object.entries(jsonShape(definition, "select")).filter(
            ([name]) => !isAmong(name, object.sensitive),
        );

        // make guarded fields optional and read text fields as spans
        return schema.object({
            ...Object.fromEntries(
                readable.map(([name, column]) => [
                    name,
                    isAmong(name, Object.keys(object.guards))
                        ? schema.exactOptional(column)
                        : column,
                ]),
            ),
            ...Object.fromEntries(
                object.text.map((name) => [
                    name,
                    Object.hasOwn(object.guards, name)
                        ? schema.exactOptional(TEXT_SPANS_READ)
                        : TEXT_SPANS_READ,
                ]),
            ),
        });
    },

    /** Build the schema of an object's read rows. */
    readSchema(object: ObjectType, row: ObjectSchema["row"]): ObjectSchema["read"] {
        const rollupNames = Object.keys(object.rollups);
        if (rollupNames.length === 0) {
            return row;
        }

        return row.extend(
            Object.fromEntries(
                rollupNames.map((name) => {
                    // type each rollup's value
                    // TODO #Incomplete: type a value rollup as its measured field through RelationGraph
                    const field = present(object.fields[name], `the field of rollup '${name}'`);
                    if (field.valueRollup !== undefined) {
                        return [name, NULLABLE_ROLLUP_SCALAR];
                    } else if (field.required) {
                        return [name, REQUIRED_ROLLUP_NUMBER];
                    } else {
                        return [name, NULLABLE_ROLLUP_NUMBER];
                    }
                }),
            ),
        );
    },

    /** Build the reader of the written columns' schemas. */
    writtenSchema(object: ObjectType): ObjectSchema["written"] {
        // read the written columns' JSON schemas
        const inserted = jsonShape(object.table[TABLE], "insert");

        return (names, isPartial) =>
            Object.fromEntries(
                (names ?? (isPartial ? object.updated : object.created)).map(
                    (name): [string, schema.Schema<JsonValue>] => {
                        // take a text field's spans, which its chunks store
                        const field = object.fields[name];
                        if (field?.type === "text") {
                            return [name, TEXT_SPANS_WRITE];
                        }

                        // take an update's merge patch of a JSON object, null clearing an optional one
                        const patch = isPartial ? field?.patch : undefined;
                        if (patch !== undefined) {
                            return [
                                name,
                                schema.exactOptional(
                                    field?.required === true ? patch : schema.nullable(patch),
                                ),
                            ];
                        }

                        // take each written column's schema
                        const value = object.table[TABLE].columns[name]?.definition.json;
                        const isRequired =
                            field?.required === true && field.access?.read !== undefined;

                        // require a guarded field its nullable column would leave optional
                        const required =
                            field?.initial === undefined || value === undefined
                                ? value
                                : schema.exactOptional(value);
                        const declared = isRequired ? required : inserted[name];
                        if (declared === undefined) {
                            throw new TypeError(`${object.name} has no writable column '${name}'`);
                        }

                        return [name, isPartial ? schema.exactOptional(declared) : declared];
                    },
                ),
            );
    },

    /** Build the parent a created object belongs to and the parent a moved object moves to. */
    parentShapes(object: ObjectType): Pick<ObjectSchema, "parent" | "destination"> {
        // read the parent columns of a nested object
        const nesting = object.parent;
        const parent = nesting && ObjectProcedure.parentSchema(nesting.object);

        return {
            parent: Object.fromEntries(
                Object.entries(parent ?? {}).map(([name, column]) => [
                    name,
                    nesting?.optional === true ? schema.exactOptional(column) : column,
                ]),
            ),
            destination: Object.fromEntries(
                Object.entries(parent ?? {}).map(([name, column]) => {
                    // clear an optional parent by null, and let an ordered object keep its parent
                    const moved = nesting?.optional === true ? schema.nullable(column) : column;

                    return [
                        name,
                        object.ordering === undefined ? moved : schema.exactOptional(moved),
                    ];
                }),
            ),
        };
    },

    /** Build the schema identifying an object's parent. */
    parentSchema(parent: ObjectType | "any"): InputObject["shape"] {
        return {
            parent:
                parent === "any"
                    ? ParentInput
                    : schema.object({
                          packageId: OPTIONAL_PACKAGE_ID,
                          type: OPTIONAL_TYPE,
                          scope: OPTIONAL_SCOPE,
                          id: parent.addressSchema,
                      }),
        };
    },

    /** Declare one derived procedure with its access, route, input and output. */
    procedure<Input extends schema.Schema, Output extends ProcedureOutput>(
        access: ReturnType<typeof Procedure.of>,
        route: { readonly method: Route["method"]; readonly path: `/${string}` },
        input: Input,
        output: Output,
    ) {
        return access.route(route).input(input).output(output);
    },
};
