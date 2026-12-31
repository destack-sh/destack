import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { Duration, type Identifier, present, schema } from "@destack/schema";
import {
    boolean,
    type ColumnBuilder,
    index,
    type OpenCondition,
    Parent,
    TABLE,
    uniqueIndex,
} from "@destack/db";
import { type Message, t } from "@destack/locale";
import type { ObjectTraits, ObjectType, PermissionOf } from "../object/object.ts";
import { field, type FieldOf } from "../field/field.ts";
import { type TraitBehavior, type TraitCapability, callableTrait, traitTag } from "./trait.ts";

/** The label of a nested object's parent. */
const PARENT = t.context("label")`parent`;

/** A parent as a call gives it, in the call's scope when it leaves the scope out. */
export const ParentInput = ObjectReference.extend({
    scope: ObjectReference.shape.scope.exactOptional(),
});
/** A parent as a call gives it, in the call's scope when it leaves the scope out. */
export type ParentInput = schema.Infer<typeof ParentInput>;

/** The nested objects whose parent stays in the trash, such as unsent records. */
export interface NestedBlock {
    /** The condition of the objects. */
    readonly where: OpenCondition;
    /** Why their parent stays, as a sentence for people. */
    readonly reason: Message;
}

/** The options of nesting under a parent. */
export type NestedDefinition<
    Permissions extends string = string,
    Parent extends ObjectType | "self" | "any" = ObjectType | "self" | "any",
> = {
    /** The parent type, "self" for a tree, or "any" for attachments. */
    readonly in: Parent;
    /** Whether an object may have no parent. */
    readonly optional?: boolean;
    /** Whether a parent has at most one, which extends it, such as a task extending an email. */
    readonly once?: boolean;
    /** Delete children with their parent, trash them with it, or refuse deleting it. */
    readonly delete?: "cascade" | "trash" | "restrict";
    /** The objects whose parent stays in the trash, which no purge deletes. */
    readonly block?: NestedBlock;
    /** The tag of the hosts that these objects outlive. */
    readonly except?: string;
    /** Whether changes of an object belong to the history of its parent of one type. */
    readonly history?: Parent extends ObjectType ? boolean : never;
    /** What an object is called inside its parent, such as sub-task, else its type's title. */
    readonly title?: Message;
    /** The parent permission that adds an object under it, by creating or moving it there. */
    readonly add: ParentPermission<Permissions, Parent>;
    /** The permission moving an object to another parent. */
    readonly move?: Permissions;
    /** The types a host takes with these objects, by the same permission. */
    readonly with?: readonly ObjectType[];
    /** The traits whose values make these objects on any host, deleted with it. */
    readonly from?: readonly "text"[];
    /** The capabilities a host's package needs to show and add these attachments. */
    readonly capabilities?: readonly TraitCapability[];
};

/** The boolean options of a trait. */
type FlagOf<Options> = {
    [Name in keyof Options]-?: NonNullable<Options[Name]> extends boolean ? Name : never;
}[keyof Options] &
    string;

/** The hosts an attachment goes on: those with a trait, or those of one type. */
export type AttachmentOn =
    | {
          readonly [Trait in keyof ObjectTraits]-?: {
              /** The hosts' trait. */
              readonly trait: Trait;
              /** Attach by the host's read or grant permission, else by the trait's own one. */
              readonly by?: "read" | "grant";
              /** The trait's option whose hosts take none, such as `isSilent` of tracked types. */
              readonly except?: FlagOf<NonNullable<ObjectTraits[Trait]>>;
          };
      }[keyof ObjectTraits]
    | {
          /** The hosts' type. */
          readonly object: ObjectType;
          /** Attach by the host's read or grant permission. */
          readonly by: "read" | "grant";
      };

/** The hosts an attachment goes on, by name, as their tables are tagged. */
export const AttachmentOn = {
    /** Read the tags of the hosts' tables: their trait without an option, or their type's key. */
    tags(on: AttachmentOn): Pick<Parent, "tag" | "except"> {
        // read the key of the one type
        if ("object" in on) {
            return { tag: ObjectTypeReference.key(on.object.typeReference), except: [] };
        }

        return {
            tag: on.trait,
            except: on.except === undefined ? [] : [traitTag(on.trait, on.except)],
        };
    },

    /** Report whether a type is one of the hosts, by the tags of its table. */
    matches(on: AttachmentOn, host: ObjectType): boolean {
        return Parent.matches(AttachmentOn.tags(on), host.table[TABLE].tags?.names ?? []);
    },
};

/** The permissions of a parent: its type's, the type's own in a tree, any for attachments. */
type ParentPermission<Permissions extends string, Parent> = Parent extends ObjectType
    ? PermissionOf<Parent>
    : Parent extends "self"
      ? Permissions
      : string;

/** The parent field of a nested object: a local reference to any type, its owner type or itself. */
export type ParentFieldMap<Name extends string, Parent> = Parent extends {
    readonly in: string;
    readonly optional?: boolean;
}
    ? {
          parent: Parent["in"] extends "any"
              ? FieldOf<{
                    value: string;
                    reference: "object";
                    required: IsRequired<Parent>;
                    local: true;
                }>
              : FieldOf<{
                    value: Parent["in"] extends "self"
                        ? Identifier<Name>
                        : Parent extends { readonly id: infer Id extends string }
                          ? Id
                          : Identifier<Parent["in"]>;
                    reference: "identifier";
                    required: IsRequired<Parent>;
                    local: true;
                }>;
      }
    : {};

/** Whether every object needs a parent. */
type IsRequired<Parent extends { readonly optional?: boolean }> = Parent["optional"] extends true
    ? false
    : true;

/** Objects nested under a parent, or under an object of their type in a tree. */
const nestedTrait: TraitBehavior<NestedDefinition & { readonly on?: readonly AttachmentOn[] }> = {
    key: "nested",
    options: (definition) =>
        definition.nested && {
            ...definition.nested,
            ...(definition.on === undefined ? {} : { on: definition.on }),
        },
    capabilities: (options) => options.capabilities ?? [],
    fields: (options, object) => {
        // refer to a parent of any type
        const isOptional = options.optional === true;
        if (options.in === "any") {
            return {
                parent: isOptional
                    ? field.reference().local().optional().labeled(PARENT, "corner-left-up")
                    : field.reference().local().labeled(PARENT, "corner-left-up"),
            };
        }

        // refer to the owner type by its title, or to the type itself in a tree,
        //  cascading a purge of the parent unless restricted
        const target = options.in === "self" ? object.type : options.in;
        const label =
            options.in === "self" ? PARENT : { ...options.in.declared.title, values: { count: 1 } };
        const action = {
            delete: options.delete === "restrict" ? "restrict" : "cascade",
            ...(options.history === undefined ? {} : { history: options.history }),
        } as const;

        return {
            parent: isOptional
                ? field
                      .reference(target, action)
                      .local()
                      .optional()
                      .labeled(label, "corner-left-up")
                : field.reference(target, action).local().labeled(label, "corner-left-up"),
        };
    },
    columns: (options): Record<string, ColumnBuilder> =>
        // mark the children their parent's deletion moved to the trash, which its restore brings back
        options.delete === "trash"
            ? { isTrashedWithParent: boolean("is_trashed_with_parent").notNull().default(false) }
            : {},
    // index the parent by its identifier
    constraints: (options, table, columns) => {
        const parent = present(columns["parentId"], "the parent column");
        const name = `${table}_parent`;

        return options.in === "any" && options.once === true
            ? [
                  uniqueIndex(name).on(
                      parent,
                      present(columns["parentType"], "the parent type column"),
                      present(columns["parentPackageId"], "the parent package column"),
                  ),
              ]
            : options.in === "self"
              ? [index(name).on(parent, present(columns["scope"], "the scope column"))]
              : [index(name).on(parent)];
    },
    // declare a tree over the parent column
    table: (options) => {
        // read the tags of the hosts it depends on
        const hosts = [
            ...(options.on ?? []).map((on) => AttachmentOn.tags(on)),
            ...(options.from ?? []).map((tag) => ({ tag, except: [] })),
        ];

        // index a tree in its own type
        if (options.in === "self") {
            return { tree: { id: "id", scope: "scope", parent: "parentId" } };
        }
        // depend on every host with a trait they attach to or come from
        else if (hosts.length > 0) {
            if (options.delete === "trash") {
                throw new TypeError(`attachments on '${hosts[0]?.tag}' cannot move to the trash`);
            }
            const onDelete = options.delete ?? "cascade";
            const outlived = options.except === undefined ? [] : [options.except];

            return {
                parents: hosts.map(({ tag, except }) => ({
                    tag,
                    key: "parentId",
                    onDelete,
                    except: [...except, ...outlived],
                })),
            };
        }
        // depend on nothing else
        else {
            return {};
        }
    },
    policy: (options, object) => {
        // relate objects to a parent of any type through an open relation
        if (options.in === "any") {
            return { relations: { parent: { grantedBy: null, subjects: [], open: true } } };
        }

        // relate objects to a parent of one type
        const subject =
            options.in === "self"
                ? { packageId: object.packageId, type: object.name }
                : options.in.typeReference;

        return { relations: { parent: { grantedBy: null, subjects: [subject] } } };
    },
    mapping: (options) => {
        // find a parent of any type by its package, type and identifier
        if (options.in === "any") {
            return {
                relations: {
                    parent: {
                        column: "parentId",
                        subject: {
                            packageId: "parentPackageId",
                            type: "parentType",
                            scope: "scope",
                        },
                    },
                },
            };
        }

        // find a parent of one type, whose relation access walks as a tree when the type nests in itself
        return { relations: { parent: { column: "parentId" } }, parent: "parent" };
    },
    methods: () => ({}),
    validate: (options, object) => {
        // require ephemeral objects to attach to any type
        if (object.storage === "ephemeral" && options.in !== "any") {
            throw new TypeError(
                `ephemeral object ${object.name} must attach to a parent of any type`,
            );
        }

        // require trees to have roots
        if (options.in === "self" && options.optional !== true) {
            throw new TypeError(`${object.name} is a tree, so its parent must be optional`);
        }

        // require a trash on both a child trashed with its parent and the parent
        const parent = options.in === "self" ? object : options.in;
        if (
            options.delete === "trash" &&
            (parent === "any" || !parent.defersDeletion() || !object.defersDeletion())
        ) {
            throw new TypeError(
                `object ${object.name} moves to the trash with its parent, so both must have a trash`,
            );
        }

        // require a child trashed with its parent to stay restorable as long as the parent
        const child = object.lifecycle.trashable;
        const held = parent === "any" ? undefined : parent.lifecycle.trashable;
        if (options.delete === "trash" && child !== undefined && held !== undefined) {
            if (Duration.milliseconds(child.within) < Duration.milliseconds(held.within)) {
                throw new TypeError(
                    `object ${object.name} moves to the trash with its parent, so it must stay restorable as long as its parent`,
                );
            }
        }

        // require a copied child of a templated parent to be templated, which marks the copies
        const isUntemplated = object.isCopyable && object.lifecycle.templated === undefined;
        if (parent !== "any" && parent.lifecycle.templated !== undefined && isUntemplated) {
            throw new TypeError(
                `object '${object.name}' must be templated like its parent '${parent.name}'`,
            );
        }

        // require the receive permission on the parent type
        if (parent !== "any" && !parent.permissions.includes(options.add)) {
            throw new TypeError(
                `object ${object.name} has parents without permission '${options.add}'`,
            );
        }
    },
};

/** Nest objects under a parent, or under an object of their type in a tree. */
export const nested = callableTrait("nested", nestedTrait);
