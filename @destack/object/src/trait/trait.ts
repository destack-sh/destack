import { t } from "@destack/locale";
import {
    none,
    principal,
    self,
    through,
    union,
    type AccessExpression,
    type Policy,
    type RelationInput,
    type TableMapping,
} from "@destack/access";
import type { Column, ColumnBuilder, Table, TableConstraint, TableOptions } from "@destack/db";
import type { PackageId } from "@destack/package";
import type { Capability } from "../declare/description.ts";
import type { Field } from "../field/field.ts";
import type { Method } from "../method/method.ts";
import type { ObjectController } from "../object/controller.ts";
import type {
    ObjectDefinition,
    ObjectStorage,
    ObjectTraits,
    ObjectType,
} from "../object/object.ts";

/** The object a trait applies to while its type is assembled. */
export interface TraitObject {
    /** The object's singular name. */
    readonly name: string;
    /** The prefix of the object's identifiers. */
    readonly identity: string;
    /** The package identifying the object's policy. */
    readonly packageId: PackageId;
    /** The object's table, once derived. */
    readonly table: () => Table;
    /** The object's type, once assembled. */
    readonly type: () => ObjectType;
    /** Where the objects live. */
    readonly storage: ObjectStorage;
    /** Whether each object represents a principal, which acts on its row. */
    readonly isPrincipal: boolean;
    /** Whether the objects live only in the universe, where no code is contained. */
    readonly isUniverseOnly: boolean;
}

/** The table options a trait adds. */
export type TraitTable = Pick<TableOptions<never>, "dependents" | "parents" | "tree"> & {
    /** The text properties the table's full-text index has. */
    readonly fullText?: readonly string[];
};

/** What a trait adds to an object's policy. */
export interface TraitPolicy {
    /** The attributes of the trait's columns that policy conditions read. */
    readonly attributes?: Readonly<Record<string, "string" | "number" | "boolean">>;
    /** The relations the trait's columns store. */
    readonly relations?: Readonly<Record<string, RelationInput>>;
    /** The permissions the trait derives. */
    readonly permissions?: Readonly<Record<string, AccessExpression>>;
    /** The open relations of other policies the objects join. */
    readonly contributes?: readonly {
        readonly policy: Policy;
        readonly relation: string;
        readonly members?: string;
        /** The terms the objects add to the other policy's permissions. */
        readonly permissions?: Readonly<Record<string, AccessExpression>>;
    }[];
    /** The types of the subject sets the trait's permissions grant to their members. */
    readonly sets?: readonly Policy[];
}

/** Where access finds the relations a trait adds. */
export type TraitMapping = Pick<TableMapping, "relations"> & Partial<Pick<TableMapping, "parent">>;

/** The object permission that calls a trait's methods. */
export interface TraitPermission<Permission extends string = string> {
    /** The permission whose holders call the trait's methods. */
    readonly by: Permission;
}

/** The object permission that calls a trait's methods. */
export const TraitPermission = {
    /** Read the permission in a trait's options. */
    of(options: unknown): string | undefined {
        const by: unknown =
            typeof options === "object" && options !== null && "by" in options
                ? options.by
                : undefined;

        return typeof by === "string" ? by : undefined;
    },
};

/** The permission a gated trait's definition sets, undefined without the trait. */
export type TraitPermissionOf<Definition> =
    Definition extends TraitPermission<infer Permission> ? Permission : undefined;

/** A definition with trait-rewritten members, each typed as any definition's after it. */
export type Erasure<Definition, Keys extends keyof ObjectDefinition> = Omit<Definition, Keys> &
    Pick<ObjectDefinition, Keys>;

/** Write the tag of the tables whose types set a boolean option of a trait. */
export function traitTag(trait: string, option: string): string {
    return `${trait}.${option}`;
}

/** List the tags of the boolean options that a type sets of a trait. */
export function flagTags(trait: string, options: unknown): string[] {
    const isRecord = typeof options === "object" && options !== null;
    const entries: readonly (readonly [string, unknown])[] = isRecord
        ? Object.entries(options)
        : [];

    return entries.flatMap(([option, value]) => (value === true ? [traitTag(trait, option)] : []));
}

/** A capability object types opt into. */
export interface TraitBehavior<Options> {
    /** The definition key enabling the trait, absent for implied traits. */
    readonly key?: keyof ObjectTraits | "attachments";
    /** The storages whose types take the trait, every storage when absent. */
    readonly storages?: readonly ObjectStorage[];
    /** Read the trait's options from an object definition. */
    readonly options: (
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
    ) => Options | undefined;
    /** Add the columns an object with the trait has, beside its fields. */
    columns(options: Options, object: TraitObject): Record<string, ColumnBuilder>;
    /** Add the fields an object with the trait has, beside its declaration's. */
    fields?(options: Options, object: TraitObject): Readonly<Record<string, Field>>;
    /** Constrain the object's derived columns. */
    constraints(
        options: Options,
        table: string,
        columns: Readonly<Record<string, Column>>,
    ): TableConstraint[];
    /** Add the dependents and tree the object's table has. */
    table?(options: Options, object: TraitObject): TraitTable;
    /** Add relations, permissions and contributions to the object's policy. */
    policy?(options: Options, object: TraitObject, permissions: readonly string[]): TraitPolicy;
    /** Locate the relations the trait adds in the object's table. */
    mapping?(options: Options, object: TraitObject): TraitMapping;
    /** Derive the methods the trait gives the object beside those declared or removed. */
    methods(
        options: Options,
        declared: Readonly<Record<string, Method | false>>,
    ): Record<string, Method>;
    /** Refuse an assembled object type the trait cannot serve. */
    validate?(options: Options, object: ObjectType): void;
    /** Declare the controllers the trait gives the object, among the types served. */
    controllers?(
        options: Options,
        object: ObjectType,
        types: readonly ObjectType[],
    ): readonly ObjectController[];
    /** Declare the capabilities the trait's kit parts need of the package showing the object. */
    capabilities?(options: Options): readonly TraitCapability[];
}

/** A capability a trait asks of the package showing its objects. */
export type TraitCapability = Capability & {
    /** The capability's name, shared by every type taking the trait. */
    readonly name: string;
};

/** The capability to list a space's members, for principal pickers and mentions. */
export const MEMBERS_CAPABILITY: TraitCapability = {
    name: "members",
    reason: t`See who is in the space`,
    on: "install",
    grants: { user: { space: [principal.space.permission("members")] } },
};

/** The type of a trait's options as an object type's declaration reads them. */
declare const OPTIONS: unique symbol;

/** The options a trait takes, as any object type's definition reads them. */
export type TraitValue<Key extends keyof ObjectTraits> = NonNullable<ObjectTraits[Key]>;

/** A trait an object type declares, with its options. */
export interface Trait<Key extends keyof ObjectTraits = keyof ObjectTraits, Options = unknown> {
    /** The definition key the trait enables. */
    readonly key: Key;
    /** The trait's options. */
    readonly options: TraitValue<Key>;
    /** The traits it requires, with their default options. */
    readonly requires?: readonly Trait[];
    /** The type of the trait's options as the declaring object type reads them. */
    readonly [OPTIONS]?: Options;
}

/** Make a trait callable with its options, or without any where it has a fallback. */
export function callableTrait<
    const Key extends keyof ObjectTraits,
    Implementation extends object,
    const Fallback extends TraitValue<Key> | undefined = undefined,
>(
    key: Key,
    implementation: Implementation,
    fallback?: Fallback,
): Implementation &
    (<const Given extends TraitValue<Key> = NonNullable<Fallback>>(
        ...options: [Fallback] extends [undefined] ? [Given] : [] | [Given]
    ) => Trait<Key, NoInfer<Given>>) {
    // declare the trait under its key, with the options given or its fallback
    const declare = (...options: readonly TraitValue<Key>[]) => {
        const [given = fallback] = options;
        if (given === undefined) {
            throw new TypeError(`trait '${key}' needs options`);
        }

        return { key, options: given };
    };

    return Object.assign(declare, implementation);
}

/** Derive the undeclared permissions a trait's methods require, for roles or selves and admins. */
export function derivePermissions(
    declared: readonly string[],
    derived: readonly string[],
    selves: readonly string[] = [],
): TraitPolicy {
    const undeclared = derived.filter((name) => !declared.includes(name));

    return {
        permissions: Object.fromEntries(
            undeclared.map((name) => [
                name,
                selves.includes(name) ? union(self(), through("scope", "manage")) : none(),
            ]),
        ),
    };
}

/** Replicate the objects into the scopes inside each object's scope, matching any condition. */
export const propagated = callableTrait("propagated", {});

/** Record the objects' reads in the audit as well as their writes. */
export const audited = callableTrait("audited", {});

/** The type of the options a trait declares. */
export type TraitOptionsOf<Use> =
    Use extends Trait<keyof ObjectTraits, infer Options> ? Options : never;
