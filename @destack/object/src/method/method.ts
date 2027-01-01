import { Caller, type Creation } from "@destack/access";
import type { InputFields, InputObject, InputSchema } from "./input.ts";
import { schema, type JsonObject } from "@destack/schema";
import { type Expression, type JsonCondition, Row, type Table } from "@destack/db";
import type * as sync from "@destack/sync";
import type {
    HandleFunction,
    Handler,
    MethodOutput,
    MethodResult,
    MethodCall,
    MethodHandler,
    PreparedOf,
} from "./call.ts";
import type { ObjectType } from "../object/object.ts";
import type { MethodProcedure, ObjectSchema } from "./procedure.ts";
import type {
    CreateManyOptions,
    CreateOptions,
    CustomDefinition,
    MethodTarget,
    DeleteManyOptions,
    PermissionOption,
    RemoveOptions,
    UpdateManyOptions,
    UpdateOptions,
} from "./builder.ts";
import { CREATING_KINDS, KIND_ICONS, type MethodKind } from "./kind.ts";
import type { IconName } from "@destack/icon";
import type { Step } from "./step.ts";
import type { BranchEntry } from "../branch/entry.ts";
import type { SettlementContext } from "./settlement.ts";
import type { MethodLimits } from "./limits.ts";
import type { InputRows } from "../procedure/procedure.ts";
import type { Message } from "@destack/locale";

export { KIND_ICONS, METHOD_KINDS, type MethodKind } from "./kind.ts";

/** The brand every declared method has, through copies too. */
const METHOD: unique symbol = Symbol("method");

/** A list method's page, as a handler's next reads it. */
const LISTED = schema.looseObject({
    items: schema.array(schema.json()),
    cursor: schema.string().nullable(),
});

/** The phases a method's handler may name, in the order a call runs them. */
export const METHOD_PHASES = [
    "authorize",
    "relate",
    "expand",
    "prepare",
    "handle",
    "confirm",
    "cancel",
] as const;

/** The verbs only collections read by, which a type's own methods cannot take. */
export const COLLECTION_ONLY_READS = [
    "findMany",
    "findFirst",
    "getMany",
    "aggregate",
    "groups",
] as const;

/** The verbs only collections write by, which a type's own methods cannot take. */
export const COLLECTION_ONLY_WRITES = ["upload"] as const;

/** The verbs a collection reads by, its own and the HTTP API's get, list and check. */
export const COLLECTION_READS = [...COLLECTION_ONLY_READS, "get", "list", "check"] as const;

/** A verb a collection reads by. */
export type CollectionRead = (typeof COLLECTION_READS)[number];

/** A phase of a method's handler. */
export type MethodPhase = (typeof METHOD_PHASES)[number];

/** A method result identifying an object by its identifier. */
const IDENTIFIED = schema.looseObject({ id: schema.string() });

/** A method's signature: kind, permission, schemas and table, each absent option at its default. */
export interface MethodConfiguration {
    /** The method's kind. */
    readonly kind?: MethodKind;
    /** The permission the caller needs on the target. */
    readonly permission?: string;
    /** The caller-supplied values beyond columns. */
    readonly input?: schema.Schema;
    /** The result of a custom method. */
    readonly output?: schema.Schema;
    /** The external work the method prepares before its transaction. */
    readonly prepared?: schema.Schema;
    /** Whether the method changes state. */
    readonly mutates?: boolean;
    /** Whether the method streams values over an event iterator. */
    readonly isStreaming?: boolean;
    /** What the method acts on: its loaded object, its object by identifier, or its scope. */
    readonly target?: MethodTarget;
    /** Whether the method locates its scope from its input. */
    readonly locate?: boolean;
    /** The columns a creation, update or move writes. */
    readonly fields?: string;
    /** The written columns a creation's handler fills, which its caller cannot give. */
    readonly filled?: string;
    /** The columns a bulk update or deletion matches objects by. */
    readonly match?: string;
    /** The fields of a unique key a method finds its object by. */
    readonly key?: string;
    /** The input fields finding the object a method acts on, beside its scope. */
    readonly address?: object;
    /** The column sets of a sum type creation, by discriminating field and value. */
    readonly variants?: object;
    /** The table of the method's object type. */
    readonly table?: Table;
    /** Who may call the method: the package's code, any installation's code, or clients too. */
    readonly visibility?: MethodVisibility;
    /** Whether a bulk update takes items, each an object's identifier and revision. */
    readonly items?: boolean;
    /** Whether a move takes the parent it moves to. */
    readonly parent?: MoveParent;
}

/** Whether a move takes the parent it moves to: always, only to change it, or never. */
export type MoveParent = "required" | "optional" | "none";

/** Who may call a method: the declaring package's code, any installation's code, or clients too. */
export type MethodVisibility = "package" | "installation" | "client";

/** One type a method declares: its type, or the default when it declares none. */
export type OptionOf<
    Configuration extends MethodConfiguration,
    Key extends keyof MethodConfiguration,
    Absent,
> = Configuration extends { readonly [Name in Key]: infer Value }
    ? Value
    : Configuration extends { readonly [Name in Key]?: infer Value }
      ? unknown extends Value
          ? Absent
          : Value
      : Absent;

/** The builder call of a declared method: the builder's name and its arguments as written. */
export type MethodSource =
    | { readonly builder: "get"; readonly arguments: readonly [options: PermissionOption<string>] }
    | { readonly builder: "list"; readonly arguments: readonly [] }
    | {
          readonly builder: "create";
          readonly arguments: readonly [
              options: CreateOptions<string, InputObject, schema.Schema, MethodVisibility> &
                  PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "copy";
          readonly arguments: readonly [options: PermissionOption<string>];
      }
    | {
          readonly builder: "createMany";
          readonly arguments: readonly [
              options: CreateManyOptions<string, MethodVisibility> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "update";
          readonly arguments: readonly [
              options: UpdateOptions<string, InputObject, schema.Schema> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "updateMany";
          readonly arguments: readonly [
              options: UpdateManyOptions<string, string> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "updateItems";
          readonly arguments: readonly [
              options: Omit<UpdateManyOptions<string, never>, "match"> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "delete";
          readonly arguments: readonly [
              options: RemoveOptions<schema.Schema> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "deleteMany";
          readonly arguments: readonly [
              options: DeleteManyOptions<string> & PermissionOption<string>,
          ];
      }
    | {
          readonly builder: "query" | "mutation" | "stream";
          readonly arguments: readonly [
              definition: CustomDefinition<
                  string,
                  InputSchema | InputFields,
                  schema.Schema,
                  schema.Schema,
                  MethodVisibility,
                  MethodTarget
              >,
          ];
      };

/** What a creation answers when the row it writes matches an existing one on a unique key. */
export interface MethodConflict<Field extends string = string> {
    /** The unique key, `id` or a unique constraint, the written row is matched on. */
    readonly key: string;
    /** The fields the existing row takes from the written row, none to answer it unchanged. */
    readonly update?: readonly Field[];
}

/** A named operation on an object type, typed by its input, output and prepared work. */
export interface Method<Configuration extends MethodConfiguration = MethodConfiguration> {
    /** The brand marking a declared method. */
    readonly [METHOD]: true;
    /** The method's kind. */
    readonly kind: OptionOf<Configuration, "kind", MethodKind>;
    /** The method's action as people read it, such as in a menu or an audit log. */
    readonly title?: Message;
    /** The icon of the method's action, its kind's by default. */
    readonly icon?: IconName;
    /** Whether menus leave it out. */
    readonly isHidden?: true;
    /** The question before it runs over `objects`, its kind's by default. */
    readonly question?: Message;
    /** The text below its question, "You cannot undo this." by default. */
    readonly description?: Message;
    /** What it did to `objects`, which a toast shows, its kind's by default. */
    readonly success?: Message;
    /** What it failed to do to `objects`, its kind's by default. */
    readonly failure?: Message;
    /** What a person did to `objects`, after their name in activity, its kind's by default. */
    readonly event?: Message;
    /** Whether it removes for good, which people confirm first, its kind's by default. */
    readonly isDestructive?: boolean;
    /** Whether it takes its objects out of view, its kind's by default. */
    readonly isRemoval?: boolean;
    /** Whether the sync status leaves its waiting calls out, as for the tabs a window shows. */
    readonly isSilent?: boolean;
    /** The permission the caller needs on the target. */
    readonly permission: OptionOf<Configuration, "permission", string>;
    /** Whether the method changes state. */
    readonly mutates: OptionOf<Configuration, "mutates", boolean>;
    /** Whether the method streams values over an event iterator. */
    readonly isStreaming?: OptionOf<Configuration, "isStreaming", false>;
    /** Whether each call is audited: writes by default. */
    readonly isAudited?: boolean;
    /** Whether a query lets its caller write outside the store, as a lease to write does. */
    readonly isWriting?: boolean;
    /** The columns a creation, update or move writes, every written field when absent. */
    readonly fields?: readonly OptionOf<Configuration, "fields", string>[];
    /** The written columns a creation's handler fills where the caller leaves them out. */
    readonly filled?: readonly OptionOf<Configuration, "filled", string>[];
    /** Whether a move takes the parent it moves to, never when absent. */
    readonly parent?: OptionOf<Configuration, "parent", MoveParent>;
    /** The columns a bulk update or deletion matches objects by. */
    readonly match?: readonly OptionOf<Configuration, "match", string>[];
    /** The fields of a unique key a method finds its object by, in place of its identifier. */
    readonly key?: readonly OptionOf<Configuration, "key", never>[];
    /** The input fields finding the object beside its scope, as a type only, never set. */
    readonly address?: OptionOf<Configuration, "address", never>;
    /** The column sets of a sum type a creation writes, one beside the shared fields. */
    readonly variants?: OptionOf<Configuration, "variants", never>;
    /** The caller-supplied values beyond columns. */
    readonly input?: OptionOf<Configuration, "input", never>;
    /** The fields of the input, which label what people give, none for an input of a schema. */
    readonly inputFields?: InputFields;
    /** The input fields each release computes from earlier input, by introducing release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** How often the method runs per key, and whose limit a call counts against. */
    readonly limits?: MethodLimits;
    /** The result of a custom method. */
    readonly output?: OptionOf<Configuration, "output", never>;
    /** The external work the method prepares before its transaction, stored until it settles. */
    readonly prepared?: OptionOf<Configuration, "prepared", never>;
    /** The state change a transition makes. */
    readonly transition?: {
        readonly field: string;
        readonly from: readonly string[];
        readonly to: string;
    };
    /** What the method acts on, its loaded target when absent. */
    readonly target?: OptionOf<Configuration, "target", "object">;
    /** Locate a call's scope from its input. */
    readonly locate?: LocateOf<OptionOf<Configuration, "locate", false>>;
    /** The condition its target meets, offered and run only on objects that meet it. */
    readonly where?: JsonCondition;
    /** What the method returns. */
    readonly result: "object" | "page" | "value";
    /** Whether clients predict the method. */
    readonly isPredicted: boolean;
    /** The fields of the result an audited read's event records. */
    readonly audit?: { readonly details: schema.Object<Record<string, schema.Schema>> };
    /** Derive the method's procedure under a name. */
    readonly procedure: (name: string, schema: ObjectSchema) => MethodProcedure;
    /** Change rows where a call executes, absent for a custom method nothing here handles. */
    readonly handler?: (context: MethodCall) => Promise<unknown> | AsyncIterable<unknown>;
    /** Execute a call around the handler where it executes. */
    readonly execute: (this: Method, context: MethodCall) => Promise<unknown>;
    /** Authorize a call before its external work, where it executes. */
    readonly authorize?: (context: MethodCall) => Promise<void>;
    /** How a custom method is decided: as a create of its type, or by a phase it still lacks. */
    readonly authorization?: "create" | "server";
    /** Relate a new object to its owner and the subjects it starts with, for creations. */
    readonly relate?: (
        context: MethodCall,
        object: sync.ObjectReference,
    ) => Creation | Promise<Creation>;
    /** List the calls a mutation runs before this one as their callers, before the transaction. */
    readonly expand?: (context: MethodCall) => Promise<readonly BranchEntry[]>;
    /** Do external work before the transaction, on the server only. */
    readonly prepare?: (
        context: MethodCall & {
            /** The key the work runs under, the same across the call's retries. */
            readonly idempotencyKey: string;
        },
    ) => Promise<unknown>;
    /** The builder call a declared method came from, absent for a method a trait derives. */
    readonly source?: MethodSource;
    /** Confirm the prepared work once the transaction committed, at least once. */
    readonly confirm?: (context: SettlementContext, prepared: unknown) => Promise<void>;
    /** Cancel the prepared work once the transaction failed, at least once. */
    readonly cancel?: (context: SettlementContext, prepared: unknown) => Promise<void>;
    /** Who may call the method: its package's code, any installation's, or clients when absent. */
    readonly visibility?: OptionOf<Configuration, "visibility", MethodVisibility>;
    /** Whether a bulk update takes items, each an object's identifier and revision. */
    readonly isItemized?: OptionOf<Configuration, "items", boolean>;
    /** Refuse an object type the method cannot serve. */
    readonly validate?: (object: ObjectType) => void;
    /** Derive the calls undoing a step at a time. */
    readonly inverse?: (step: Step, now: number) => readonly sync.Call[] | undefined;
    /** What a creation answers when the row it writes matches an existing one on a unique key. */
    readonly onConflict?: MethodConflict;
    /** Compose a step into the previous one as one call doing both, absent when apart. */
    readonly compose?: (previous: Step, next: Step) => Step | undefined;
    /** The code its object type's handler attaches, without the declared behaviour it wraps. */
    readonly phases?: MethodHandler;
}

/** A method as its builder declares it, which an object's handler can wrap. */
export interface MethodDeclaration<
    Configuration extends MethodConfiguration = MethodConfiguration,
> extends Method<Configuration> {
    /** Attach a trait's code to the method, by phase or as its handle phase. */
    handle(handler: Handler<Configuration>): MethodDeclaration<Configuration>;
    /** Replace the method's behaviour by a handler, leaving it no builder call source. */
    replace(
        handler: (context: MethodCall<Configuration>) => Promise<MethodResult<Configuration>>,
    ): MethodDeclaration<Configuration>;
}

/** A method as a trait declares it. */
export type MethodDefinition<Configuration extends MethodConfiguration> = Omit<
    Method<Configuration>,
    typeof METHOD | "execute" | "isPredicted" | "handler" | "authorize"
> & {
    /** Whether undo takes the method back through its inverse, true by default. */
    readonly isUndoable?: boolean;
    /** Authorize a call as the method types it before its external work, where it executes. */
    readonly authorize?: (
        context: MethodCall<Configuration, PreparedOf<Configuration> | undefined>,
    ) => Promise<void>;
    /** Change rows for a call as the method types it, absent for an unimplemented custom method. */
    readonly handler?: (context: MethodCall<Configuration>) => Promise<unknown>;
    /** Whether clients predict the method, true by default. */
    readonly isPredicted?: boolean;
    /** Execute a call as the method types it around `this.handler`. */
    readonly execute?: (this: Method, context: MethodCall<Configuration>) => Promise<unknown>;
};

/** The type of `Method.locate` for a method's `locate` option. */
type LocateOf<Locates> = Locates extends true
    ? (input: JsonObject) => string
    : Locates extends false
      ? undefined
      : ((input: JsonObject) => string) | undefined;

/** What every method can report about itself. */
export const Method = {
    /** Read the icon of a method's action: its own, else its kind's, none for a custom method. */
    icon(method: Method): IconName | undefined {
        return method.icon ?? (method.kind === "custom" ? undefined : KIND_ICONS[method.kind]);
    },

    /** Run a method's handler on a call, returning its promise or stream. */
    invoke(method: Method, context: MethodCall): Promise<unknown> | AsyncIterable<unknown> {
        if (method.handler === undefined) {
            throw new TypeError(
                `object ${context.object.name} does not have a handler for '${context.name}'`,
            );
        }

        return method.handler(context);
    },

    /** Run a non-streaming method's handler on a call, refusing a stream or absent handler. */
    handle(method: Method, context: MethodCall): Promise<unknown> {
        const answer = Method.invoke(method, context);
        if (!(answer instanceof Promise)) {
            throw new TypeError(
                `object ${context.object.name} method '${context.name}' returned a stream instead of a promise`,
            );
        }

        return answer;
    },

    /** Read where a method's input has rows of its type. */
    rows(method: Method): InputRows {
        // take the whole row a creation writes
        if (method.kind === "create") {
            return { input: "whole" };
        }
        // take the whole rows a batch writes
        else if (method.kind === "createMany") {
            return { items: "whole" };
        }
        // take the changes of each listed object
        else if (method.kind === "updateMany" && method.isItemized === true) {
            return { items: "partial" };
        }
        // take the changes, and the fields objects match by
        else if (method.kind === "updateMany") {
            return { input: "partial", where: "partial" };
        }
        // take the fields objects match by
        else if (method.kind === "deleteMany") {
            return { where: "partial" };
        }

        return { input: "partial" };
    },

    /** Decide whether a method creates the object it returns. */
    creates(method: Method): boolean {
        return CREATING_KINDS.includes(method.kind);
    },

    /** Read the identifier of the object a method returned. */
    resultId(result: unknown): string | undefined {
        const parsed = IDENTIFIED.safeParse(result);

        return parsed.success ? parsed.data.id : undefined;
    },

    /** Decide whether a value is a declared method. */
    is(value: unknown): value is Method {
        return typeof value === "object" && value !== null && METHOD in value;
    },

    /** Decide whether a method loads its target before it runs. */
    loads(declared: Method): boolean {
        return declared.target === undefined || declared.target === "object";
    },

    /** Decide whether a method confirms or cancels its prepared work. */
    settles(declared: Method): boolean {
        return declared.confirm !== undefined || declared.cancel !== undefined;
    },

    /** List the phases with code attached to a method, in the order a call runs them. */
    phases(declared: Method): MethodPhase[] {
        const { phases } = declared;

        return phases === undefined
            ? []
            : METHOD_PHASES.filter((phase) => phases[phase] !== undefined);
    },

    /** Mark a trait's method code as declared behaviour, which every store runs itself. */
    declared<Configuration extends MethodConfiguration>(
        method: Method<Configuration>,
    ): MethodDeclaration<Configuration> {
        const { phases: _phases, ...declared } = method;

        return Method.declaration(declared);
    },

    /** Report whether undo takes a method back, a creation only where the methods delete. */
    isUndoable(declared: Method, methods: Readonly<Record<string, Method>>): boolean {
        // allow a creation that restores the existing row it updates
        const isCreation =
            Method.creates(declared) && (declared.onConflict?.update ?? []).length === 0;
        const isDeletable = Object.values(methods).some(({ kind }) => kind === "delete");

        return declared.inverse !== undefined && (!isCreation || isDeletable);
    },

    /** Report whether clients may call a method, which public routes then answer. */
    isRouted(method: Pick<Method, "visibility">): boolean {
        return method.visibility === undefined || method.visibility === "client";
    },

    /** Let a method take an object's handler or phases. */
    declaration<Configuration extends MethodConfiguration>(
        method: Method<Configuration>,
    ): MethodDeclaration<Configuration> {
        return {
            ...method,
            handle: (handler) => Method.handled(method, handler),
            replace: (handler) => Method.replaced(method, handler),
        };
    },

    /** Replace a method's behaviour by a handler, which reads where a call executes. */
    replaced<Configuration extends MethodConfiguration>(
        method: Method<Configuration>,
        handler: (context: MethodCall<Configuration>) => Promise<MethodResult<Configuration>>,
    ): MethodDeclaration<Configuration> {
        const { source: _source, ...unsourced } = method;

        return Method.declaration({
            ...unsourced,
            handler: (context: MethodCall) => handler(Method.requirePrepared(unsourced, context)),
        });
    },

    /** Decide whether a context is one of a method: its target loaded, its caller identified. */
    isContext<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
    ): context is MethodCall<Configuration, PreparedOf<Configuration> | undefined> {
        // require the target a targeted method loads and the caller a mutation tells apart
        const isTargeted = !Method.loads(declared) || context.target !== undefined;
        const isIdentified = !declared.mutates || Caller.isIdentified(context.caller);

        // require prepared work the method's schema reads, absent before it is done
        const prepared = declared.prepared;
        const isReady =
            context.prepared === undefined ||
            (prepared !== undefined && prepared.safeParse(context.prepared).success);

        return isTargeted && isIdentified && isReady;
    },

    /** Decide whether a context is one of a method in its transaction, with its prepared work. */
    isPrepared<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
    ): context is MethodCall<Configuration> {
        return (
            Method.isContext(declared, context) &&
            (declared.prepared === undefined || context.prepared !== undefined)
        );
    },

    /** Decide whether a value is the prepared work a method declares. */
    isPreparedWork<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        value: unknown,
    ): value is PreparedOf<Configuration> {
        const { prepared } = declared;

        return prepared !== undefined && prepared.safeParse(value).success;
    },

    /** Decide whether an answer matches a method's output shape: stream or promise. */
    isOutput<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        answer: unknown,
    ): answer is MethodOutput<Configuration> {
        return declared.isStreaming === true
            ? typeof answer === "object" && answer !== null && Symbol.asyncIterator in answer
            : answer instanceof Promise;
    },

    /** Read a handler's next answer as a method types it, validating non-streaming results. */
    requireOutput<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
        answer: Promise<unknown> | AsyncIterable<unknown>,
    ): MethodOutput<Configuration> {
        // guard a non-streaming promise result and pass a stream through for per-item parsing
        const checked =
            declared.isStreaming === true
                ? answer
                : answer instanceof Promise
                  ? answer.then((value) => Method.requireResult(declared, context, value))
                  : answer;
        if (!Method.isOutput(declared, checked)) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' returned the wrong output shape`,
            );
        }

        return checked;
    },

    /** Decide whether a value is what a method returns: its output, a page, else a row. */
    isResult<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        value: unknown,
    ): value is MethodResult<Configuration> {
        // read the declared output, a listing's page, else the changed row
        if (declared.output !== undefined) {
            return declared.output.safeParse(value).success;
        } else if (declared.kind === "list") {
            return LISTED.safeParse(value).success;
        } else {
            return Row.safeParse(value).success;
        }
    },

    /** Read a call as a method types it before its prepared work, refusing one it cannot take. */
    requireContext<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
    ): MethodCall<Configuration, PreparedOf<Configuration> | undefined> {
        // refuse a call missing its target or its signer
        if (!Method.isContext(declared, context)) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' got a call without a target or signer`,
            );
        }

        return context;
    },

    /** Read a call as a method types it in its transaction, refusing one it cannot take. */
    requirePrepared<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
    ): MethodCall<Configuration> {
        // refuse a call missing its target, its signer or its prepared work
        if (!Method.isPrepared(declared, context)) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' got a call without a target or signer`,
            );
        }

        return context;
    },

    /** Read a prepare phase's context with the key its work runs under, refusing one without. */
    requireKeyed<Context extends MethodCall>(
        context: Context,
    ): Context & { readonly idempotencyKey: string } {
        // refuse a prepare outside a reserved settlement, which keys every prepare
        if (!Method.isKeyed(context)) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' prepares without an idempotency key`,
            );
        }

        return context;
    },

    /** Decide whether a call runs under an idempotency key. */
    isKeyed<Context extends MethodCall>(
        context: Context,
    ): context is Context & { readonly idempotencyKey: string } {
        return context.idempotencyKey !== undefined;
    },

    /** Read a result as a method types it, refusing one the method does not return. */
    requireResult<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        context: MethodCall,
        value: unknown,
    ): MethodResult<Configuration> {
        // refuse a result off the method's output
        if (!Method.isResult(declared, value)) {
            throw new TypeError(
                `'${context.object.name}.${context.name}' returned a result that does not match its output`,
            );
        }

        return value;
    },

    /** Read prepared work as a method types it, refusing work off the method's schema. */
    requirePreparedWork<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        value: unknown,
    ): PreparedOf<Configuration> {
        // refuse prepared work off the method's schema
        if (!Method.isPreparedWork(declared, value)) {
            throw new TypeError("prepared work does not match the method's declared prepared work");
        }

        return value;
    },

    /** Wrap a method in an object's handler or phases. */
    handled<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        handler: HandleFunction<Configuration> | MethodHandler<Configuration>,
    ): MethodDeclaration<Configuration> {
        // normalize the handler, refusing other keys than phases
        const typed: MethodHandler<Configuration> =
            typeof handler === "function" ? { handle: handler } : handler;
        const unknown = Object.keys(typed).find(
            (key) => !METHOD_PHASES.some((phase) => phase === key),
        );
        if (unknown !== undefined) {
            throw new TypeError(`a method's handler has no phase '${unknown}'`);
        }
        if (
            (typed.confirm !== undefined || typed.cancel !== undefined) &&
            typed.prepare === undefined
        ) {
            throw new TypeError("a method confirming or cancelling work needs a prepare phase");
        } else if (typed.prepare !== undefined && declared.prepared === undefined) {
            throw new TypeError("a method with a prepare phase must declare prepared work");
        } else if (declared.authorization === "server" && typed.authorize === undefined) {
            throw new TypeError("a method that its server authorizes needs an authorize phase");
        }

        // run each phase on the call as the method types it
        const handling = Method.guarded(declared, typed);

        // authorize by the method's authorization first, then by the handler's
        const wrapped = handling.handle;
        const outer = handling.authorize;
        const first = declared.authorization === "server" ? undefined : declared.authorize;
        const authorize =
            first === undefined && outer === undefined
                ? undefined
                : async (context: MethodCall) => {
                      await first?.(context);
                      await outer?.(context);
                  };
        // relate the creator, then the handler's subjects
        const inner = handling.relate;
        const relate =
            declared.relate === undefined || inner === undefined
                ? (inner ?? declared.relate)
                : async (context: MethodCall, object: sync.ObjectReference) =>
                      Method.creation(
                          await declared.relate?.(context, object),
                          await inner(context, object),
                      );
        const { source, authorization, ...unsourced } = declared;
        const wrapping: Method<Configuration> = {
            ...unsourced,
            ...(authorization === "create" ? { authorization } : {}),
            phases:
                declared.phases === undefined
                    ? handling
                    : Method.layered(declared.phases, handling),
            ...(wrapped === undefined
                ? {}
                : {
                      handler: (context: MethodCall) =>
                          wrapped(context, (changed = context) => Method.invoke(declared, changed)),
                      // predict a handled custom method its declaration leaves predicted
                      ...(source?.builder === "query" || source?.builder === "mutation"
                          ? { isPredicted: source.arguments[0].isPredicted !== false }
                          : {}),
                  }),
            ...(handling.prepare === undefined
                ? {}
                : { prepare: handling.prepare, isPredicted: false }),
            ...(handling.confirm === undefined ? {} : { confirm: handling.confirm }),
            ...(handling.cancel === undefined ? {} : { cancel: handling.cancel }),
            ...(handling.expand === undefined ? {} : { expand: handling.expand }),
            ...(relate === undefined ? {} : { relate }),
            ...(authorize === undefined ? {} : { authorize }),
        };

        return Method.declaration(wrapping);
    },

    /** Join two creations: both relationship lists, and either owner. */
    creation(first: Creation | undefined, second: Creation): Creation {
        const owner = first?.owner ?? second.owner;

        return {
            relationships: [...(first?.relationships ?? []), ...(second.relationships ?? [])],
            ...(owner === undefined ? {} : { owner }),
        };
    },

    /** Run a handler's phases on any call, each reading the call as its method types it. */
    guarded<Configuration extends MethodConfiguration>(
        declared: Method<Configuration>,
        handler: MethodHandler<Configuration>,
    ): MethodHandler {
        const { authorize, relate, expand, prepare, handle, confirm, cancel } = handler;
        const before = (context: MethodCall) => Method.requireContext(declared, context);

        return {
            ...(authorize === undefined
                ? {}
                : { authorize: (context) => authorize(before(context)) }),
            ...(relate === undefined
                ? {}
                : { relate: (context, object) => relate(before(context), object) }),
            ...(expand === undefined ? {} : { expand: (context) => expand(before(context)) }),
            ...(prepare === undefined
                ? {}
                : { prepare: (context) => prepare(Method.requireKeyed(before(context))) }),
            ...(handle === undefined
                ? {}
                : {
                      handle: (context, next) =>
                          handle(Method.requirePrepared(declared, context), (changed) =>
                              Method.requireOutput(declared, context, next(changed)),
                          ),
                  }),
            ...(confirm === undefined
                ? {}
                : {
                      confirm: (context, prepared) =>
                          confirm(context, Method.requirePreparedWork(declared, prepared)),
                  }),
            ...(cancel === undefined
                ? {}
                : {
                      cancel: (context, prepared) =>
                          cancel(
                              context,
                              prepared === undefined
                                  ? undefined
                                  : Method.requirePreparedWork(declared, prepared),
                          ),
                  }),
        };
    },

    /** Layer wrapping phases over wrapped ones: handle wraps, authorize runs the wrapped first. */
    layered(base: MethodHandler, layer: MethodHandler): MethodHandler {
        // wrap the wrapped handle and authorize, and let the wrapping phases replace the others
        const handle = layer.handle;
        const authorize = layer.authorize;
        const wrapped = base.handle;

        return {
            ...base,
            ...layer,
            ...(handle === undefined || wrapped === undefined
                ? {}
                : {
                      handle: (
                          context: MethodCall,
                          next: (context?: MethodCall) => Promise<unknown> | AsyncIterable<unknown>,
                      ) => handle(context, (changed = context) => wrapped(changed, next)),
                  }),
            ...(authorize === undefined || base.authorize === undefined
                ? {}
                : {
                      authorize: async (context: MethodCall) => {
                          await base.authorize?.(context);
                          await authorize(context);
                      },
                  }),
        };
    },
};

/** Complete a method a trait declares. */
export function defineMethod<Configuration extends MethodConfiguration>(
    definition: MethodDefinition<Configuration>,
): MethodDeclaration<Configuration> {
    // drop the inverse of a method undo leaves alone
    const { handler, execute, authorize, isUndoable, inverse, ...shared } = definition;
    const undone = isUndoable === false || inverse === undefined ? {} : { inverse };

    // hand the handler each call as the method types it, refused once here where it is not
    const declared: MethodDeclaration<Configuration> = Method.declaration({
        ...shared,
        ...undone,
        [METHOD]: true,
        isPredicted: definition.isPredicted ?? true,
        ...(handler === undefined
            ? {}
            : {
                  handler: (context: MethodCall) =>
                      handler(Method.requirePrepared(declared, context)),
              }),
        ...(authorize === undefined
            ? {}
            : {
                  authorize: (context: MethodCall) =>
                      authorize(Method.requireContext(declared, context)),
              }),
        execute(this: Method, context: MethodCall) {
            return execute === undefined
                ? Method.handle(this, context)
                : execute.call(this, Method.requirePrepared(declared, context));
        },
    });

    return declared;
}
