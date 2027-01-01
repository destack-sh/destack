import { present, type JsonObject, JsonValue, schema } from "@destack/schema";
import type { PolicyDescription } from "@destack/access";
import {
    type Expression,
    type InsertRecord,
    type JsonCondition,
    type SelectRecord,
    Table,
    TABLE,
} from "@destack/db";

import type { MethodCall } from "./call.ts";
import { refuseInput } from "../error/error.ts";
import { eventIterator } from "../procedure/index.ts";
import { ListPage } from "./page.ts";
import { Step } from "./step.ts";
import type * as sync from "@destack/sync";
import {
    defineMethod,
    Method,
    type MethodDefinition,
    type MethodSource,
    type MethodVisibility,
    type MethodConflict,
} from "./method.ts";
import {
    Empty,
    PageFields,
    RevisionFields,
    type CustomSchema,
    type InputShape,
    type ColumnFields,
    type WriteFields,
    type IdSchema,
    type ParentFields,
    type TemplateFields,
    type AttachedFields,
    type AnchorFields,
    type RowIdSchema,
    type RowParentFields,
    type Procedure,
    type ReplayFields,
    type ReadSchema,
    type RowSchema,
    type ScopeFields,
    type TargetFields,
    type VariantSchema,
} from "./procedure.ts";
import { type InputFields, type InputObject, type InputOf, InputSchema } from "./input.ts";
import { Casing } from "../object/name.ts";
import { EventLog } from "../query/event.ts";
import { ListFields, QueryFields, ViewFields } from "../replica/replica.ts";
import type { ObjectType, CreateField } from "../object/object.ts";

import { ObjectRecord, LabelFields } from "./record.ts";
import { BatchIds } from "./step.ts";

import type { MethodLimits } from "./limits.ts";
import { Transitions } from "../trait/transition.ts";
import type { Message } from "@destack/locale";
import { customizable } from "../trait/customizable.ts";

/** The most items one bulk creation takes, as many as one list page reads. */
export const BATCH_LIMIT = 1000;

/** The count of objects a bulk update or deletion changed. */
export const BatchPayload = schema.object({ count: schema.number().int().nonnegative() });

/** The permission a declared method requires, its kind's standard verb when absent. */
export interface PermissionOption<Permission extends string> {
    /** The permission the caller needs, the kind's standard verb when absent. */
    readonly permission?: Permission;
}

/** The column sets of a sum type, by discriminating field and then value. */
export type Variants<Fields extends string = string> = Readonly<
    Record<string, Readonly<Record<string, readonly Fields[]>>>
>;

/** How a creation method creates: its written fields, input, creator and prediction. */
export interface CreateOptions<
    Fields extends string,
    Input extends InputObject,
    Prepared extends schema.Schema,
    Visibility extends MethodVisibility,
    Sum extends Variants = Variants,
    Filled extends string = string,
    Write extends string = string,
> extends Pick<Method, "icon" | "question" | "description" | "success" | "failure" | "event"> {
    /** Who may call the creation; server-only creations take the caller fields as input. */
    readonly visibility?: Visibility;
    /** The fields the caller writes, every written field when absent. */
    readonly fields?: readonly Fields[];
    /** The written fields the handler fills where the caller leaves them out. */
    readonly filled?: readonly Filled[];
    /** The column sets of a sum-typed row, of which the caller writes one beside the fields. */
    readonly variants?: Sum;
    /** The caller-supplied values beyond fields. */
    readonly input?: Input;
    /** The external work the creation prepares before its transaction. */
    readonly prepared?: Prepared;
    /** The relation the calling principal takes to the new object. */
    readonly creator?: string;
    /** Whether clients predict the creation, by default unless its handler fills some fields. */
    readonly isPredicted?: boolean;
    /** Whether undo takes the creation back, true by default. */
    readonly isUndoable?: boolean;
    /** Whether the sync status leaves its waiting calls out, as for the tabs a window shows. */
    readonly isSilent?: boolean;
    /** The input fields each release computes from earlier input, by introducing release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** How often the method runs per key, and whose limit a call counts against. */
    readonly limits?: MethodLimits;
    /** What a creation answers when the row it writes matches an existing one on a unique key. */
    readonly onConflict?: MethodConflict<NoInfer<Write>>;
    /** The action the creation offers on its parents as people read it, none for none. */
    readonly title?: Message;
}

/** How a bulk creation creates: its written fields and creator. */
export interface CreateManyOptions<Fields extends string, Visibility extends MethodVisibility> {
    /** Who may call the creation; server-only creations take the caller fields as input. */
    readonly visibility?: Visibility;
    /** The fields the caller writes on each item. */
    readonly fields: readonly Fields[];
    /** The relation the calling principal takes to each new object. */
    readonly creator?: string;
    /** Whether undo takes the creation back through its inverse, true by default. */
    readonly isUndoable?: boolean;
}

/** How an update method updates: its written fields, input and prediction. */
export interface UpdateOptions<
    Fields extends string,
    Input extends InputObject,
    Prepared extends schema.Schema,
    Visibility extends MethodVisibility = MethodVisibility,
    Key extends string = string,
> extends Pick<Method, "icon" | "question" | "description" | "success" | "failure" | "event"> {
    /** Who may call the update. */
    readonly visibility?: Visibility;
    /** The fields the caller writes, every written field when absent. */
    readonly fields?: readonly Fields[];
    /** The caller-supplied values beyond fields. */
    readonly input?: Input;
    /** The external work the update prepares before its transaction. */
    readonly prepared?: Prepared;
    /** Whether clients predict the update. */
    readonly isPredicted?: boolean;
    /** Whether undo takes the update back, true by default. */
    readonly isUndoable?: boolean;
    /** Whether the sync status leaves its waiting calls out, as for the tabs a window shows. */
    readonly isSilent?: boolean;
    /** The input fields each release computes from earlier input, by introducing release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** How often the method runs per key, and whose limit a call counts against. */
    readonly limits?: MethodLimits;
    /** The fields of a unique key the update finds its object by, in place of its identifier. */
    readonly key?: readonly Key[];
}

/** How a bulk update matches and writes objects. */
export interface UpdateManyOptions<
    Fields extends string,
    Match extends string,
    Visibility extends MethodVisibility = MethodVisibility,
> {
    /** Who may call the update. */
    readonly visibility?: Visibility;
    /** The fields the call writes on each matched object. */
    readonly fields: readonly Fields[];
    /** The fields the call matches objects by. */
    readonly match: readonly Match[];
    /** The input fields each release computes from earlier input, by introducing release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** How often the method runs per key, and whose limit a call counts against. */
    readonly limits?: MethodLimits;
}

/** How a bulk deletion matches objects. */
export interface DeleteManyOptions<Match extends string> {
    /** The fields the call matches objects by. */
    readonly match: readonly Match[];
}

/** How a deletion method deletes. */
export interface RemoveOptions<
    Prepared extends schema.Schema,
    Visibility extends MethodVisibility = MethodVisibility,
    Key extends string = string,
> extends Pick<Method, "icon" | "question" | "description" | "success" | "failure" | "event"> {
    /** Who may call the deletion. */
    readonly visibility?: Visibility;
    /** The external work the deletion prepares before its transaction. */
    readonly prepared?: Prepared;
    /** Whether clients predict the deletion. */
    readonly isPredicted?: boolean;
    /** Whether undo takes the deletion back, true by default. */
    readonly isUndoable?: boolean;
    /** The fields of a unique key the deletion finds its object by, in place of its identifier. */
    readonly key?: readonly Key[];
    /** The action the deletion offers as people read it, none for none. */
    readonly title?: Message;
}

/** Read the permission a declaration names, else its kind's standard verb. */
function permissionOf<Permission extends string>(
    options: PermissionOption<Permission>,
    standard: string,
): Permission {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the type parameter defaults to the same standard verb
    return options.permission ?? (standard as Permission);
}

/** Describe a bulk update of matching objects, or of listed objects at their revisions. */
function bulkUpdate<
    Permission extends string,
    Fields extends string,
    Match extends string,
    Itemized extends boolean,
    Visibility extends MethodVisibility,
>(
    permission: Permission,
    options: Omit<UpdateManyOptions<Fields, Match, Visibility>, "match">,
    match: readonly Match[] | undefined,
    isItemized: Itemized,
    source: MethodSource,
): MethodDefinition<{
    kind: "updateMany";
    permission: Permission;
    output: typeof BatchPayload;
    mutates: true;
    match: Match;
    fields: Fields;
    items: Itemized;
    target: "scope";
    visibility: Visibility;
}> {
    return {
        kind: "updateMany",
        source,
        permission,
        output: BatchPayload,
        mutates: true,
        ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
        ...(isItemized ? { isItemized } : {}),
        ...(options.convert === undefined ? {} : { convert: options.convert }),
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        target: "scope",
        result: "value",
        procedure: (name, schemas) => ({
            route: { method: "PATCH", path: name === "updateMany" ? "" : `/${Casing.kebab(name)}` },
            input: schemas.scope.extend(
                match === undefined
                    ? {
                          ...schemas.replay,
                          items: schema
                              .array(
                                  schema.object({
                                      id: schema.string(),
                                      revision: schema.number().int().positive(),
                                      ...schemas.written(options.fields, true),
                                  }),
                              )
                              .max(BATCH_LIMIT),
                      }
                    : {
                          ...schemas.replay,
                          where: schema.object(schemas.written(match, true)),
                          ...schemas.written(options.fields, true),
                      },
            ),
            output: BatchPayload,
        }),
        validate: (object) => {
            // refuse fields an update of many objects cannot write alike
            ObjectRecord.requireUnrecorded(object);
            ObjectRecord.requireUnguarded(object, options.fields);
            ObjectRecord.requireUnnumbered(object, options.fields);
            ObjectRecord.requireUnmoved(object, options.fields);
            ObjectRecord.requireUnpatched(object, options.fields);
        },
        handler: (context) =>
            match === undefined
                ? context.updateItems(options.fields)
                : context.updateMatching(options.fields),
    };
}

/** What a method acts on: its loaded object, its object by identifier, or its scope. */
export type MethodTarget = "object" | "id" | "scope";

/** A custom method's permission, input, output and inverse. */
export interface CustomDefinition<
    Permission extends string,
    Input extends InputSchema | InputFields,
    Output extends schema.Schema,
    Prepared extends schema.Schema,
    Visibility extends MethodVisibility = "client",
    Target extends MethodTarget = "object",
> extends Pick<
    Method,
    "icon" | "isHidden" | "question" | "description" | "success" | "failure" | "event"
> {
    /** The action as people read it, absent for a method people do not run. */
    readonly title?: Message;
    /** The permission the caller needs on the target. */
    readonly permission: Permission;
    /** Whether the method stays off public routes, run only by the principals' code. */
    readonly visibility?: Visibility;
    /** The caller-supplied fields, as a schema or as labeled fields. */
    readonly input?: Input;
    /** The result, the updated object when absent. */
    readonly output?: Output;
    /** The external work the method prepares before its transaction. */
    readonly prepared?: Prepared;
    /** Whether each call is audited: writes by default. */
    readonly isAudited?: boolean;
    /** Whether a query lets its caller write outside the store, as a lease to write does. */
    readonly isWriting?: boolean;
    /** The fields of the result an audited read's event records. */
    readonly audit?: { readonly details: schema.Object<Record<string, schema.Schema>> };
    /** What the method acts on: by default its target, loaded under the caller's permission. */
    readonly target?: Target;
    /** What decides a scoped method beside its scope: by default, what its input gives. */
    readonly selected?: ScopeSelection;
    /** How a scoped method is decided: on its scope, as a create of its type, or by its server. */
    readonly authorization?: "scope" | "create" | "server";
    /** The condition its target meets, offered and run only on objects that meet it. */
    readonly where?: JsonCondition;
    /** The inverse method name, or a function deriving inverse calls. */
    readonly inverse?: string | ((step: Step, now: number) => readonly sync.Call[] | undefined);
    /** Compose a step into the previous one as one call doing both, absent when apart. */
    readonly compose?: (previous: Step, next: Step) => Step | undefined;
    /** The input fields each release computes from earlier input, by introducing release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** How often the method runs per key, and whose limit a call counts against. */
    readonly limits?: MethodLimits;
    /** Whether it removes for good, which people confirm first. */
    readonly isDestructive?: boolean;
    /** Whether it takes its objects out of view, so a toast offers to undo it. */
    readonly isRemoval?: boolean;
    /** Whether clients predict the method once handled. */
    readonly isPredicted?: boolean;
    /** Whether undo takes the method back through its inverse, true by default. */
    readonly isUndoable?: boolean;
    /** Whether the sync status leaves its waiting calls out, as for the tabs a window shows. */
    readonly isSilent?: boolean;
}

/** The procedure each record method derives. */
export type RecordProcedures<Object extends ObjectType, Declaration extends Method> = {
    get: Procedure<schema.Object<TargetFields<Object> & typeof ViewFields>, ReadSchema<Object>>;
    list: Procedure<
        schema.Object<
            ScopeFields<Object> & typeof QueryFields & typeof PageFields & typeof ViewFields
        >,
        schema.Object<
            ReturnType<typeof ListPage.schema<ReadSchema<Object>>>["shape"] & typeof ListFields
        >
    >;
    create: Procedure<
        IsSum<Declaration["variants"]> extends true
            ? VariantSchema<Object, Declaration, CreateFields<Object, Declaration>>
            : schema.Object<CreateFields<Object, Declaration>>,
        RowSchema<Object>
    >;
    copy: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> &
                CreationFields<Object> &
                WriteFields<Object, Declaration, true>
        >,
        RowSchema<Object>
    >;
    createMany: Procedure<
        schema.Object<
            ScopeFields<Object> & ReplayFields<Object> & { items: ItemsSchema<Object, Declaration> }
        >,
        schema.Object<{ ids: schema.Schema<string[]> }>
    >;
    update: Procedure<
        schema.Object<
            AddressFields<Object, Declaration> &
                ReplayFields<Object> &
                typeof RevisionFields &
                WriteFields<Object, Declaration, true> &
                typeof LabelFields &
                InputShape<Declaration>
        >,
        RowSchema<Object>
    >;
    updateMany: Procedure<
        schema.Object<
            ScopeFields<Object> &
                ReplayFields<Object> &
                (NonNullable<Declaration["isItemized"]> extends true
                    ? { items: UpdatedItemsSchema<Object, Declaration> }
                    : {
                          where: schema.Object<MatchFields<Object, Declaration>>;
                      } & WriteFields<Object, Declaration, true>)
        >,
        schema.Object<{ count: schema.Schema<number> }>
    >;
    delete: Procedure<
        schema.Object<
            AddressFields<Object, Declaration> & ReplayFields<Object> & typeof RevisionFields
        >,
        schema.Object<{}>
    >;
    deleteMany: Procedure<
        schema.Object<
            ScopeFields<Object> &
                ReplayFields<Object> & { where: schema.Object<MatchFields<Object, Declaration>> }
        >,
        schema.Object<{ count: schema.Schema<number> }>
    >;
    custom: Procedure<
        CustomSchema<
            (NonNullable<Declaration["target"]> extends "scope"
                ? [NonNullable<Declaration["locate"]>] extends [never]
                    ? ScopeFields<Object>
                    : {}
                : TargetFields<Object>) &
                (Declaration["mutates"] extends false ? {} : ReplayFields<Object>),
            Declaration["input"]
        >,
        NonNullable<Declaration["isStreaming"]> extends true
            ? ReturnType<
                  typeof eventIterator<
                      schema.Input<CustomOutput<Object, Declaration>>,
                      schema.Infer<CustomOutput<Object, Declaration>>
                  >
              >
            : CustomOutput<Object, Declaration>
    >;
};

/** The output schema of a custom method: its declared output, else its object's row. */
type CustomOutput<Object extends ObjectType, Declaration extends Method> = [
    NonNullable<Declaration["output"]>,
] extends [never]
    ? RowSchema<Object>
    : NonNullable<Declaration["output"]>;

/** The fields of every creation: scope, identifier, parent, template, place, replay and input. */
type CreateFields<Object extends ObjectType, Declaration extends Method> = ScopeFields<Object> &
    CreationFields<Object> &
    ParentFields<Object> &
    TemplateFields<Object> &
    AttachedFields<Object> &
    AnchorFields<Object> &
    ReplayFields<Object> &
    WriteFields<Object, Declaration, false> &
    typeof LabelFields &
    InputShape<Declaration>;

/** The items of a bulk creation, each a creation's chosen identifier, parent and fields. */
type ItemsSchema<
    Object extends ObjectType,
    Declaration extends Method,
    Item extends schema.Schema = schema.Object<
        CreationFields<Object> & ParentFields<Object> & WriteFields<Object, Declaration, false>
    >,
> = schema.Schema<schema.Output<Item>[], schema.Input<Item>[]>;

/** The items of a bulk update: each object's identifier and revision with its written fields. */
type UpdatedItemsSchema<
    Object extends ObjectType,
    Declaration extends Method,
    Item extends schema.Schema = schema.Object<
        {
            id: schema.Schema<string, string>;
            revision: schema.Schema<number, number>;
        } & WriteFields<Object, Declaration, true>
    >,
> = schema.Schema<schema.Output<Item>[], schema.Input<Item>[]>;

/** Whether a method declares the column sets of a sum type. */
export type IsSum<Sum> = [NonNullable<Sum>] extends [never]
    ? false
    : object extends NonNullable<Sum>
      ? false
      : true;

/** The written values a call matches objects by, in their JSON form. */
type MatchFields<Object extends ObjectType, Declaration extends Method> = ColumnFields<
    Object,
    string extends NonNullable<Declaration["match"]>[number]
        ? CreateField<Object["fields"]>
        : NonNullable<Declaration["match"]>[number],
    true
>;

/** The fields finding the object a method acts on: its scope, and the address its builder wrote. */
type AddressFields<Object extends ObjectType, Declaration extends Method> = ScopeFields<Object> &
    NonNullable<Declaration["address"]>;

/** The field finding an object of a table by its identifier. */
export type IdAddress<Rows extends Table = Table> = { id: RowIdSchema<Rows> };

/** The fields a method finds its object by: its identifier, else its unique key's fields. */
type Address<Rows extends Table, Key extends string> = [Key] extends [never]
    ? IdAddress<Rows>
    : ("parent" extends Key ? RowParentFields<Rows> : {}) &
          ColumnFields<ObjectType, Exclude<Key, "parent">, false, never, InsertRecord<Rows>>;

/** Route a method on one object by its identifier, else by its name where a unique key finds it. */
function objectPath(name: string, key: readonly string[] | undefined): `/${string}` {
    return key === undefined ? "/{id}" : `/${Casing.kebab(name)}`;
}

/** The identifier a caller may choose for a created object, and an event's identity and time. */
type CreationFields<Object extends ObjectType> = Object["storage"] extends "events"
    ? { id: IdSchema<Object>; time: schema.Schema<number, number> }
    : { id: schema.ExactOptional<IdSchema<Object>> };

/** The method declarations of one object type, typed by its table, fields and permissions. */
export class MethodBuilder<
    Definition extends Table = Table,
    Create extends string = string,
    Granted extends string = string,
    Update extends string = string,
    Write extends string = string,
> {
    /** Read the owning type's row schema, once the type is declared. */
    readonly #row?: () => schema.Schema;

    /** Build methods for an object type, optionally reading its row schema lazily. */
    constructor(row?: () => schema.Schema) {
        if (row !== undefined) {
            this.#row = row;
        }
    }

    /** The schema of one row of this object type, for custom outputs that carry it. */
    get row(): schema.Schema<SelectRecord<Definition>> {
        const read = present(this.#row, "the object type's row schema");

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- ObjectSchema.row parses rows of Definition
        return schema.lazy(read) as schema.Schema<SelectRecord<Definition>>;
    }

    /** Read one object. */
    get<const Permission extends Granted = "read" & Granted>(
        options: PermissionOption<Permission> = {},
    ) {
        // require the read permission unless the declaration names another
        const permission = permissionOf(options, "read");

        return defineMethod<{
            kind: "get";
            target: "object";
            permission: Permission;
            mutates: false;
            table: Definition;
        }>({
            kind: "get",
            source: { builder: "get", arguments: [options] },
            permission,
            mutates: false,
            target: "object",
            result: "object",
            procedure: (_name, schemas) => ({
                route: { method: "GET", path: "/{id}" },
                input: schemas.target.extend(ViewFields),
                output: schemas.read,
            }),
            handler: (context) => context.execution.store.get(context),
        });
    }

    /** Copy an object with its children, the given fields over its own. */
    copy<const Permission extends Granted = "read" & Granted>(
        options: PermissionOption<Permission> = {},
    ) {
        // require reading the source by default, and creating the copy
        const permission = permissionOf(options, "read");

        return defineMethod<{
            kind: "copy";
            target: "object";
            permission: Permission;
            mutates: true;
            table: Definition;
        }>({
            kind: "copy",
            source: { builder: "copy", arguments: [options] },
            permission,
            mutates: true,
            target: "object",
            result: "object",
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/copy" },
                input: schemas.target.extend({
                    ...schemas.replay,
                    ...schemas.created,
                    ...schemas.written(undefined, true),
                }),
                output: schemas.row,
            }),
            handler: (context) => context.copyObject(),
            inverse: (step) => {
                // delete the copy, its children with it
                const copy = schema.looseObject({ id: schema.string().min(1) }).parse(step.result);
                const call = Step.call(step, "delete", Step.reference(step, copy.id));

                return call === undefined ? undefined : [call];
            },
        });
    }

    /** Read a page of a scope's objects or aggregate groups, under the type's list permission. */
    list(
        this: "list" extends Granted ? MethodBuilder<Definition, Create, Granted, Update> : never,
    ) {
        return defineMethod<{
            kind: "list";
            permission: "list";
            mutates: false;
            table: Definition;
            target: "scope";
        }>({
            kind: "list",
            source: { builder: "list", arguments: [] },
            permission: "list",
            mutates: false,
            target: "scope",
            result: "page",
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/query" },
                input: schemas.scope.extend({ ...QueryFields, ...PageFields, ...ViewFields }),
                output: ListPage.schema(schemas.read).extend(ListFields),
            }),
            handler: (context) => context.execution.store.list(context),
        });
    }

    /** Create an object from the fields the caller writes. */
    create<
        const Permission extends Granted = "create" & Granted,
        const Fields extends Create = Create,
        Input extends InputObject = never,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Sum extends Variants = never,
        const Filled extends Fields = never,
    >(
        this: MethodBuilder<Definition, string, string, string, Write>,
        options: CreateOptions<Fields, Input, Prepared, Visibility, Sum, Filled, Write> &
            PermissionOption<Permission> = {},
    ) {
        // relate the creation's creator, and answer the object its unique key matches on a conflict
        const { creator, onConflict, permission: _permission, ...declared } = options;
        const permission = permissionOf(options, "create");

        return defineMethod<{
            kind: "create";
            permission: Permission;
            input: NoInfer<Input>;
            prepared: NoInfer<Prepared>;
            mutates: true;
            fields: NoInfer<Fields>;
            filled: NoInfer<Filled>;
            variants: NoInfer<Sum>;
            table: Definition;
            visibility: NoInfer<Visibility>;
            target: "scope";
        }>({
            kind: "create",
            source: { builder: "create", arguments: [options] },
            permission,
            mutates: true,
            // leave a creation whose fields its home fills to the home, unless declared otherwise
            isPredicted: options.filled === undefined,
            ...declared,
            target: "scope",
            result: "object",
            procedure: (name, schemas) => ObjectRecord.createProcedure(name, schemas, options),
            ...(creator === undefined ? {} : { relate: ObjectRecord.relateCreator(creator) }),
            ...(onConflict === undefined ? {} : { onConflict }),
            handler: (context) => context.createObject(onConflict),
            authorize: (context) => context.authorizeCreate(),
            inverse: (step) => {
                // restore an existing object a conflict updated, else delete the created one
                if (step.before !== undefined) {
                    return ObjectRecord.restoreConflict(step, onConflict?.update ?? []);
                }
                const call = Step.call(step, "delete", Step.target(step));

                return call === undefined ? undefined : [call];
            },
            async execute(context) {
                // refuse a state no transition reaches from its initial one
                Transitions.starts(context);

                // predict the creation under the identifier its home takes
                if (context.isPredicted) {
                    const id = await context.createdId();

                    return Method.handle(this, context.identify(id));
                }

                // append an events type's object to the event log
                if (context.object.storage === "events") {
                    const row = Table.complete(context.object.table, await context.build());
                    await EventLog.append(context, [row]);

                    return row;
                }

                // insert under an unused identifier and record its access
                const { row } = await context.insertAuthorized((inserted) =>
                    Method.handle(this, inserted),
                );

                return row;
            },
        });
    }

    /** Create one object per item from the fields the caller writes. */
    createMany<
        const Permission extends Granted = "create" & Granted,
        const Fields extends Create = Create,
        const Visibility extends MethodVisibility = "client",
    >(options: CreateManyOptions<Fields, Visibility> & PermissionOption<Permission>) {
        // relate the creation's creator
        const { creator, permission: _permission, ...declared } = options;
        const permission = permissionOf(options, "create");

        return defineMethod<{
            kind: "createMany";
            permission: Permission;
            output: typeof BatchIds;
            mutates: true;
            fields: NoInfer<Fields>;
            table: Definition;
            visibility: NoInfer<Visibility>;
            target: "scope";
        }>({
            kind: "createMany",
            source: { builder: "createMany", arguments: [options] },
            permission,
            output: BatchIds,
            mutates: true,
            ...declared,
            target: "scope",
            result: "value",
            procedure: (name, schemas) => ({
                route: { method: "POST", path: `/${Casing.kebab(name)}` },
                input: schemas.scope.extend({
                    ...schemas.replay,
                    items: schema
                        .array(
                            schema.object({
                                ...schemas.created,
                                ...schemas.parent,
                                ...schemas.written(options.fields, false),
                                ...(options.visibility !== undefined &&
                                options.visibility !== "client"
                                    ? schemas.callers
                                    : {}),
                            }),
                        )
                        .max(BATCH_LIMIT),
                }),
                output: BatchIds,
            }),
            validate: (object) => ObjectRecord.requireUnrecorded(object),
            ...(creator === undefined ? {} : { relate: ObjectRecord.relateCreator(creator) }),
            handler: (context) => context.createItems(),
            authorize: (context) => context.authorizeItems(),
            inverse: (step) => ObjectRecord.deleteCreated(step),
        });
    }

    /** Update an object's fields written after creation, its states through their transitions. */
    update<
        const Permission extends Granted = "write" & Granted,
        const Fields extends Update = Update,
        Input extends InputObject = never,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Key extends string = never,
    >(
        options: UpdateOptions<Fields, Input, Prepared, Visibility, Key> &
            PermissionOption<Permission> = {},
    ) {
        // require the write permission unless the declaration names another
        const permission = permissionOf(options, "write");

        return defineMethod<{
            kind: "update";
            target: "object";
            permission: Permission;
            input: NoInfer<Input>;
            prepared: NoInfer<Prepared>;
            mutates: true;
            fields: NoInfer<Fields>;
            key: NoInfer<Key>;
            address: Address<Definition, Key>;
            table: Definition;
            visibility: NoInfer<Visibility>;
        }>({
            kind: "update",
            source: { builder: "update", arguments: [options] },
            mutates: true,
            ...options,
            permission,
            target: "object",
            result: "object",
            procedure: (name, schemas) => ({
                route: { method: "PATCH", path: objectPath(name, options.key) },
                input: schemas.at(options.key).extend({
                    ...schemas.replay,
                    ...RevisionFields,
                    ...schemas.written(options.fields, true),
                    ...LabelFields,
                    ...ObjectRecord.fields(options.input),
                }),
                output: schemas.row,
            }),
            handler: (context) => {
                // merge each patched field into its stored value
                const { fields } = context.object;
                const input: JsonObject = context.input;
                const target: Readonly<Record<string, unknown>> = context.target;
                const patched = JsonValue.entries(input).map(
                    ([name, value]): [string, JsonValue] => {
                        // write a whole value as given
                        const field = fields[name];
                        if (field?.patch === undefined || value === null) {
                            return [name, value];
                        }

                        // refuse a merged value the field rejects, as input it rejects
                        const merged = field.merge(
                            schema.json().parse(target[name] ?? null),
                            value,
                        );
                        const checked = field.input.safeParse(merged);
                        if (!checked.success) {
                            const issues = checked.error.issues.map((issue) => ({
                                ...issue,
                                path: [name, ...issue.path],
                            }));
                            throw refuseInput(input, issues);
                        }

                        return [name, merged];
                    },
                );

                // read the written fields from JSON, each reference as one value
                const table: Table = context.object.table;
                const decoded = Table.parse(table, Object.fromEntries(patched));
                const recorded: MethodCall<{ readonly table: Table }, unknown> = context;

                return recorded.update(table[TABLE].record(decoded));
            },
            inverse: (step) => ObjectRecord.restoreUpdated(step),
            compose: (previous, next) => Step.compose(previous, next),
            async execute(context) {
                // refuse changing managed fields and unwritable fields
                const input: JsonObject = context.input;
                const changed = Object.keys(input).filter((name) =>
                    Object.hasOwn(context.object.fields, name),
                );
                context.requireUnmanagedFields(changed);
                if (!context.isPredicted) {
                    await context.authorization.requireWritable(context, context.id);
                }

                // require the property values the call changes to fit their properties
                const isCustomized =
                    context.object.has(customizable) && input["properties"] !== undefined;
                if (isCustomized && !context.isPredicted) {
                    await context.requireProperties();
                }

                // move each state the call changes only as a transition between the two states does
                await Transitions.requireChanged(context, changed);

                return Method.handle(this, context);
            },
        });
    }

    /** Update every matching object the caller may change, returning the count. */
    updateMany<
        const Permission extends Granted = "write" & Granted,
        const Fields extends Update = Update,
        const Match extends string = string,
        const Visibility extends MethodVisibility = "client",
    >(options: UpdateManyOptions<Fields, Match, Visibility> & PermissionOption<Permission>) {
        return defineMethod<{
            kind: "updateMany";
            permission: Permission;
            output: typeof BatchPayload;
            mutates: true;
            match: NoInfer<Match>;
            fields: NoInfer<Fields>;
            items: false;
            table: Definition;
            target: "scope";
            visibility: NoInfer<Visibility>;
        }>(
            bulkUpdate(permissionOf(options, "write"), options, options.match, false, {
                builder: "updateMany",
                arguments: [options],
            }),
        );
    }

    /** Update each listed object at its revision, all or none, returning the count. */
    updateItems<
        const Permission extends Granted = "write" & Granted,
        const Fields extends Update = Update,
        const Visibility extends MethodVisibility = "client",
    >(
        options: Omit<UpdateManyOptions<Fields, never, Visibility>, "match"> &
            PermissionOption<Permission>,
    ) {
        return defineMethod<{
            kind: "updateMany";
            permission: Permission;
            output: typeof BatchPayload;
            mutates: true;
            match: never;
            items: true;
            fields: NoInfer<Fields>;
            table: Definition;
            target: "scope";
            visibility: NoInfer<Visibility>;
        }>(
            bulkUpdate(permissionOf(options, "write"), options, undefined, true, {
                builder: "updateItems",
                arguments: [options],
            }),
        );
    }
    /** Delete an object. */
    delete<
        const Permission extends Granted = "delete" & Granted,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Key extends string = never,
    >(options: RemoveOptions<Prepared, Visibility, Key> & PermissionOption<Permission> = {}) {
        // require the delete permission unless the declaration names another
        const permission = permissionOf(options, "delete");

        return defineMethod<{
            kind: "delete";
            target: "object";
            permission: Permission;
            output: typeof Empty;
            prepared: NoInfer<Prepared>;
            mutates: true;
            key: NoInfer<Key>;
            address: Address<Definition, Key>;
            table: Definition;
            visibility: NoInfer<Visibility>;
        }>({
            kind: "delete",
            source: { builder: "delete", arguments: [options] },
            output: Empty,
            mutates: true,
            ...options,
            permission,
            target: "object",
            result: "value",
            procedure: (name, schemas) => {
                // find the object by its identifier, else by its unique key's fields
                const { key } = options;
                const input = schemas
                    .at(key)
                    .extend({ ...schemas.replay, ...(key === undefined ? RevisionFields : {}) });

                return {
                    route: { method: "DELETE", path: objectPath(name, key) },
                    input,
                    output: Empty,
                };
            },
            handler: (context) => context.deleteObject(),
            inverse: (step) => {
                // restore from the trash, or create a removed row again from its key
                const call =
                    step.object.lifecycle.trashable !== undefined
                        ? Step.call(step, "restore", Step.target(step))
                        : step.object.isRestorable(step.name)
                          ? Step.call(step, "create", Step.keyed(step))
                          : undefined;

                return call === undefined ? undefined : [call];
            },
            async execute(context) {
                // refuse managed objects
                context.requireUnmanaged();

                return Method.handle(this, context);
            },
        });
    }

    /** Delete every matching object the caller may delete, returning the count. */
    deleteMany<
        const Permission extends Granted = "delete" & Granted,
        const Match extends string = string,
    >(options: DeleteManyOptions<Match> & PermissionOption<Permission>) {
        // require the delete permission unless the declaration names another
        const permission = permissionOf(options, "delete");

        return defineMethod<{
            kind: "deleteMany";
            permission: Permission;
            output: typeof BatchPayload;
            mutates: true;
            match: NoInfer<Match>;
            table: Definition;
            target: "scope";
        }>({
            kind: "deleteMany",
            source: { builder: "deleteMany", arguments: [options] },
            permission,
            output: BatchPayload,
            mutates: true,
            target: "scope",
            result: "value",
            procedure: (name, schemas) => ({
                route: {
                    method: "DELETE",
                    path: name === "deleteMany" ? "" : `/${Casing.kebab(name)}`,
                },
                input: schemas.scope.extend({
                    ...schemas.replay,
                    where: schema.object(schemas.written(options.match, true)),
                }),
                output: BatchPayload,
            }),
            validate: (object) => ObjectRecord.requireUnrecorded(object),
            handler: (context) => context.deleteMatching(),
        });
    }

    /** Declare a method reading one object, as tRPC's `query`. */
    query<
        const Permission extends Granted,
        Input extends InputSchema | InputFields = never,
        Output extends schema.Schema = never,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Target extends MethodTarget = "object",
    >(definition: CustomDefinition<Permission, Input, Output, Prepared, Visibility, Target>) {
        return defineMethod<{
            kind: "custom";
            permission: Permission;
            input: NoInfer<InputOf<Input>>;
            output: NoInfer<Output>;
            prepared: NoInfer<Prepared>;
            mutates: false;
            isStreaming: false;
            table: Definition;
            visibility: NoInfer<Visibility>;
            target: NoInfer<Target>;
        }>(this.#custom(definition, false, false));
    }

    /** Declare a method changing one object, as tRPC's `mutation`. */
    mutation<
        const Permission extends Granted,
        Input extends InputSchema | InputFields = never,
        Output extends schema.Schema = never,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Target extends MethodTarget = "object",
    >(definition: CustomDefinition<Permission, Input, Output, Prepared, Visibility, Target>) {
        return defineMethod<{
            kind: "custom";
            permission: Permission;
            input: NoInfer<InputOf<Input>>;
            output: NoInfer<Output>;
            prepared: NoInfer<Prepared>;
            mutates: true;
            isStreaming: false;
            table: Definition;
            visibility: NoInfer<Visibility>;
            target: NoInfer<Target>;
        }>(this.#custom(definition, true, false));
    }

    /** Declare a method streaming values from one object or scope over an event iterator. */
    stream<
        const Permission extends Granted,
        Input extends InputSchema | InputFields = never,
        Output extends schema.Schema = never,
        Prepared extends schema.Schema = never,
        const Visibility extends MethodVisibility = "client",
        const Target extends MethodTarget = "object",
    >(definition: CustomDefinition<Permission, Input, Output, Prepared, Visibility, Target>) {
        return defineMethod<{
            kind: "custom";
            permission: Permission;
            input: NoInfer<InputOf<Input>>;
            output: NoInfer<Output>;
            prepared: NoInfer<Prepared>;
            mutates: false;
            isStreaming: true;
            table: Definition;
            visibility: NoInfer<Visibility>;
            target: NoInfer<Target>;
        }>(this.#custom(definition, false, true));
    }

    /** Describe a custom method on one object, reading, streaming or changing it. */
    #custom<
        const Permission extends string,
        Input extends InputSchema | InputFields,
        Output extends schema.Schema,
        Prepared extends schema.Schema,
        const Mutates extends boolean,
        const Streaming extends boolean,
        const Visibility extends MethodVisibility,
        const Target extends MethodTarget,
    >(
        definition: CustomDefinition<Permission, Input, Output, Prepared, Visibility, Target>,
        mutates: Mutates,
        isStreaming: Streaming,
    ): MethodDefinition<{
        kind: "custom";
        permission: Permission;
        input: InputOf<Input>;
        output: Output;
        prepared: Prepared;
        mutates: Mutates;
        isStreaming: Streaming;
        table: Definition;
        visibility: Visibility;
        target: Target;
    }> {
        // act in the scope for a method without a target
        const { inverse, selected, input, authorization, ...declared } = definition;
        const isScoped = definition.target === "scope";
        const builder = isStreaming ? "stream" : mutates ? "mutation" : "query";
        refuseAddress(builder, input, authorization === "create");

        return {
            kind: "custom",
            source: { builder, arguments: [definition] },
            ...declared,
            // derive the schema of an input of fields, which the method's type states
            ...(input === undefined
                ? {}
                : {
                      // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each field's schema is the one InputOf states
                      input: InputSchema.of(input) as InputOf<Input>,
                      inputFields: InputSchema.fieldsOf(input),
                  }),
            ...(isScoped && authorization === "create"
                ? {
                      // decide it as a creation of the type, under its create permission
                      authorization,
                      authorize: (context: MethodCall) => context.authorizeCreate(),
                  }
                : isScoped && authorization === "server"
                  ? {
                        // refuse every call until a server decides it
                        authorization,
                        authorize: () =>
                            Promise.reject(
                                new TypeError(
                                    "a method that its server authorizes needs an authorize phase",
                                ),
                            ),
                    }
                  : isScoped
                    ? {
                          authorize: (context: MethodCall) => context.authorizeScoped(selected),
                          // decide a plain query on its scope, else on the columns it writes or selects
                          validate: (object: ObjectType) => {
                              // refuse a field that the type or the input lacks
                              const listed = typeof selected === "object" ? selected : [];
                              const given =
                                  input === undefined
                                      ? {}
                                      : InputSchema.fields(InputSchema.of(input)).shape;
                              const unknown = listed.find(
                                  (name) =>
                                      object.fields[name] === undefined ||
                                      !Object.hasOwn(given, name),
                              );
                              if (unknown !== undefined) {
                                  throw new TypeError(
                                      `object '${object.name}' scoped method is invalid: selects the unknown field '${unknown}'`,
                                  );
                              }
                              requireScoped(
                                  object,
                                  definition.permission,
                                  mutates || selected !== undefined ? "columns" : "scope",
                              );
                          },
                      }
                    : {}),
            ...(inverse === undefined
                ? {}
                : {
                      inverse:
                          typeof inverse === "string"
                              ? (step: Step) => [Step.record(step, inverse, step.input)]
                              : inverse,
                  }),
            mutates,
            isStreaming,
            isPredicted: false,
            ...(definition.target === undefined ? {} : { target: definition.target }),
            result: definition.output === undefined ? "object" : "value",
            procedure: (name, schemas) => {
                // select the target, else the scope
                const selection = isScoped ? schemas.scope : schemas.target;

                return {
                    route: {
                        method: "POST",
                        path: isScoped ? `/${Casing.kebab(name)}` : `/{id}/${Casing.kebab(name)}`,
                    },
                    input: InputSchema.map(
                        input === undefined ? schema.object({}) : InputSchema.of(input),
                        (object) =>
                            selection.extend({
                                ...(mutates ? schemas.replay : {}),
                                ...object.shape,
                            }),
                    ),
                    output: definition.output ?? schemas.row,
                };
            },
        };
    }
}

/** The method builder of object types whose table its callers' types state. */
export const method = new MethodBuilder();

/** What a scoped method is decided on beside its scope. */
export type ScopeSelection = readonly string[] | ((input: JsonObject) => JsonCondition);

/** Refuse the target's address as input: its id, except of a new object, and its revision. */
function refuseAddress(
    builder: "query" | "mutation" | "stream",
    input: InputSchema | InputFields | undefined,
    isCreation: boolean,
): void {
    // find a field of the address, which every call reads apart from its input
    const fields = input === undefined ? {} : InputSchema.fields(InputSchema.of(input)).shape;
    const address = isCreation ? ["revision"] : ["id", "revision"];
    const name = address.find((each) => Object.hasOwn(fields, each));
    if (name !== undefined) {
        throw new TypeError(
            `input of a '${builder}' is invalid: '${name}' is the address of the target`,
        );
    }
}

/** Refuse a scoped method whose permission reads more than its scope, or its written columns. */
function requireScoped(object: ObjectType, permission: string, reads: "scope" | "columns"): void {
    // follow named permissions, allowing the scope, request attributes and, for columns, the row's fields
    const { permissions } = object.policy.definition;
    const isField = (relation: string) =>
        relation === "scope" ||
        (reads === "columns" && object.mapping.relations[relation] !== undefined);
    const seen = new Set<string>();
    const unscoped = (expression: PolicyDescription["permissions"][string]): string | undefined => {
        // decide the expression by its kind
        switch (expression.kind) {
            case "none":
            case "context":
            case "contained":
            case "member":
                return undefined;
            case "permission":
                return named(expression.name);
            case "union":
            case "intersection":
                return expression.expressions.map(unscoped).find((found) => found !== undefined);
            case "exclusion":
                return unscoped(expression.include) ?? unscoped(expression.exclude);
            case "through":
                return isField(expression.relation) ? undefined : `through ${expression.relation}`;
            case "relation":
                return isField(expression.name) ? undefined : `relation ${expression.name}`;
            case "resource":
                return reads === "columns" ? undefined : expression.kind;
            case "granters":
            case "readers":
            case "subjectSet":
            case "assignee":
            case "self":
                return expression.kind;
        }
    };
    const named = (name: string): string | undefined => {
        // decide a named permission once, a role-only one by its roles
        if (seen.has(name)) {
            return undefined;
        }
        seen.add(name);
        const expression = permissions[name];

        return expression === undefined ? undefined : unscoped(expression);
    };

    // refuse the first part reading more than the scope
    const found = named(permission);
    if (found !== undefined) {
        throw new TypeError(
            `object '${object.name}' scoped method permission '${permission}' is invalid: reads '${found}', not only its '${reads}'`,
        );
    }
}
