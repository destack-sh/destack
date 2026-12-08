import { DeclarationName } from "@destack/package";
import type { ScopeField } from "../method/procedure.ts";
import type { ObjectType } from "../object/object.ts";
import { schema } from "@destack/schema";
import { AccessName } from "@destack/sync";

/** The scopes of declared subjects: the stack's scope itself, or the one enclosing it. */
export const STACK_SCOPES = ["self", "enclosing"] as const;
/** The scope of a declared subject. */
export type StackScope = (typeof STACK_SCOPES)[number];

/** The references of records a stack declares: by name, or an existing one by identifier. */
export const StackReference = {
    /** Build the references of one kind's records. */
    of<const Kind extends string>(kind: Kind) {
        return schema.union([
            DeclarationName,
            schema.object({
                /** The existing record. */
                id: schema.identifier(kind),
            }),
        ]);
    },
};

/** An object the stack declares, or an existing one by its identifier. */
export const StackObjectReference = schema.union([
    schema.object({
        /** The object type, as its collection's object. */
        kind: AccessName,
        /** The stable key within that collection. */
        name: DeclarationName,
    }),
    schema.object({
        /** The persistent identifier with the object type as prefix. */
        id: schema.anyIdentifier(),
    }),
]);
/** An object the stack declares, or an existing one by its identifier. */
export type StackObjectReference = schema.Infer<typeof StackObjectReference>;

/** A subject a declaration relates: by identifier, as declared, as a scope, or anyone. */
export const StackSubject = schema.union([
    schema.object({
        /** The principal or record, its type read from the identifier's prefix. */
        id: schema.anyIdentifier(),
        /** A record's scope: the stack's scope itself if absent, none for a global principal. */
        scope: schema.enum(STACK_SCOPES).exactOptional(),
        /** The relation of its members, for a subject set. */
        relation: AccessName.exactOptional(),
    }),
    schema.object({
        /** The declared record's type, as its collection's object. */
        kind: AccessName,
        /** The declared record's name. */
        name: DeclarationName,
        /** The relation of its members, for a subject set. */
        relation: AccessName.exactOptional(),
    }),
    schema.object({
        /** The stack's scope or the one enclosing it. */
        scope: schema.enum(STACK_SCOPES),
        /** The relation of its members. */
        relation: AccessName,
    }),
    schema.object({
        /** Every caller, signed in or anonymous. */
        anyone: schema.literal(true),
    }),
]);
/** A subject a declaration relates. */
export type StackSubject = schema.Infer<typeof StackSubject>;

/** The create fields the stack fills for a declaration: its identity, scope and owner. */
export type StackSuppliedOf<Object extends ObjectType> =
    Object extends ObjectType<infer Configuration>
        ?
              | "id"
              | ScopeField<Object>
              | (Configuration["owner"] extends string ? Configuration["owner"] : never)
              | Configuration["supplied"]
        : never;

/** What a stack document's reference resolves to: one type's records, any object, or a subject. */
export type StackTarget = ObjectType | "object" | "subject";

/** The key of the target an input field's schema declares. */
const TARGET_KEY = "~target";

/** The target an input field's schema declares, resolved on first read. */
export class StackTargetTag<Target extends StackTarget> {
    /** Resolve the target, a type once its module has loaded. */
    readonly resolve: () => StackTarget;
    /** The target's type, as declarations read it. */
    declare readonly target?: Target;

    /** Keep how to resolve the target. */
    constructor(resolve: () => Target) {
        this.resolve = resolve;
    }
}

/** What create input fields beyond reference fields refer to, as their schemas declare it. */
export const StackTarget = {
    /** Copy an input field's outermost schema, declaring what its values refer to. */
    on<Input extends schema.Schema, const Target extends StackTarget>(
        input: Input,
        target: () => Target,
    ): Input & { readonly "~target": StackTargetTag<Target> } {
        return Object.assign(input.clone(), { [TARGET_KEY]: new StackTargetTag(target) });
    },

    /** Read what a schema declares its values refer to, through optional and nullable wrappers. */
    of(input: schema.Schema): StackTarget | undefined {
        // read the tag the schema carries, or the schema it wraps, none for an untagged one
        const tag: unknown =
            Reflect.get(input, TARGET_KEY) ?? Reflect.get(schema.unwrap(input), TARGET_KEY);

        return tag instanceof StackTargetTag ? tag.resolve() : undefined;
    },
};
