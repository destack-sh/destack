import * as access from "@destack/access";
import {
    type AccessExpression,
    contained,
    intersection,
    permission,
    principal,
    relation,
    resource,
    through,
    union,
    within,
    Invitation,
    Relationship,
    type SharePermission,
} from "@destack/access";
import type { Condition } from "@destack/db";
import type { ObjectReference } from "@destack/sync";
import { type Identifier, type JsonObject, schema } from "@destack/schema";
import { t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { GrantInput } from "../access/input.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import { ObjectPolicy } from "../object/access.ts";
import {
    ObjectPermissions,
    type ObjectDefinition,
    type ObjectRelationInput,
    type ObjectType,
} from "../object/object.ts";
import { type TraitPermission, type Erasure, type TraitBehavior, callableTrait } from "./trait.ts";
/** The permissions that give a role permission beside the roles: managers share. */
const IMPLIED: Readonly<Partial<Record<SharePermission, readonly SharePermission[]>>> = {
    share: ["manage"],
};

/** Whether an object takes the access of its parent and scopes, or only its own. */
const INHERITANCE = field
    .enum({
        inherit: { title: t.context("option")`Everyone with access above`, icon: "users" },
        limit: { title: t.context("option")`Only people listed here`, icon: "lock" },
    })
    .default("inherit")
    .guardWrite("manage")
    .labeled(t.context("label")`access`, "lock");

/** The objects that take only their own access. */
const LIMITED = { inheritance: { eq: "limit" } } as const;

/** The objects that take the access of their parent and scopes. */
const INHERITING = { inheritance: { eq: "inherit" } } as const;

/** The tree roots that take the access of their scopes. */
const ROOTED = { "parent-id": { isNull: true }, inheritance: { eq: "inherit" } } as const;

/** Sharing through the share roles: owners, editors, commenters and viewers. */
export interface ShareRoles {
    /** Whether anyone may have the roles below owner, as Drive's general access and links allow. */
    readonly isPublic?: true;
}

/** How callers share objects: through roles, or separate relations by permission. */
export type ShareableDefinition<Permission extends string = string> =
    | TraitPermission<Permission>
    | ShareRoles;

/** The options of the shareable trait: its permissions, and whether its objects are partitions. */
export interface ShareableOptions {
    /** The permission whose holders grant and revoke relationships. */
    readonly grant: string;
    /** The permission whose holders see the relationships. */
    readonly read: string;
    /** Whether the objects are partitions, whose access lives in their partition. */
    readonly isPartition: boolean;
}

/** The permissions the roles grant when objects are shared through them, none otherwise. */
export type SharePermissionsOf<Sharing> = [Sharing] extends [TraitPermission]
    ? never
    : [Sharing] extends [ShareRoles]
      ? SharePermission
      : never;

/** The fields the roles add to objects that are not scopes: an owner and the inheritance switch. */
export type ShareFieldsOf<Sharing, IsScope> = [SharePermissionsOf<Sharing>] extends [never]
    ? {}
    : IsScope extends true
      ? {}
      : {
            readonly owner: ReturnType<ReturnType<typeof field.subject>["caller"]>;
            readonly inheritance: typeof INHERITANCE;
        };

/** Objects callers share through relationships and invitations. */
const shareableTrait: TraitBehavior<ShareableOptions> = {
    key: "shareable",
    storages: ["durable"],
    // ask to read the relationships and invitations
    capabilities: () => [
        {
            name: "sharing",
            reason: t`See who has access and who is invited`,
            on: "install",
            grants: {
                user: {
                    space: [
                        access.relationship.permission("read"),
                        access.invitation.permission("read"),
                    ],
                },
            },
        },
    ],
    options: (definition) => {
        // derive the sharing gate where the roles give one
        const grant = Shareable.gate(definition);
        const isPartition =
            definition.partition === true || definition.represents?.definition.partition === true;

        return grant === undefined
            ? undefined
            : { grant, read: definition.relationships?.read ?? "read", isPartition };
    },
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
};

/** Share objects through relationships and invitations. */
export const shareable = callableTrait("shareable", shareableTrait);

/** Sharing: the share roles' fields and permissions, and the methods that share an object. */
export const Shareable = {
    /** Report whether a type shares its objects through relationships and invitations. */
    is(object: ObjectType): boolean {
        return object.has(shareable);
    },

    /** Read a definition's sharing roles, absent if it shares otherwise or not at all. */
    of(definition: Pick<ObjectDefinition, "shareable">): ShareRoles | undefined {
        const sharing = definition.shareable;

        return sharing === undefined || "by" in sharing ? undefined : sharing;
    },

    /** Read a definition's sharing permission: its declared one, or `share` through the roles. */
    gate(definition: Pick<ObjectDefinition, "shareable">): string | undefined {
        // share nothing without sharing
        const sharing = definition.shareable;
        if (sharing === undefined) {
            return undefined;
        }

        return "by" in sharing ? sharing.by : "share";
    },

    /** Add the owner, the roles' relations and permissions to a role-shared definition. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields" | "relations" | "permissions" | "reserved" | "attributes"> {
        // leave a definition shared otherwise
        const roles = Shareable.of(definition);
        if (roles === undefined) {
            return definition;
        }

        // refuse bare permission names
        const permissions = definition.permissions ?? {};
        if (ObjectPermissions.isList(permissions)) {
            throw new TypeError(
                `object '${definition.name}' shares through roles, so it must declare its permissions as expressions`,
            );
        }
        const declared = permissions;

        // refuse an owner field with no subject
        const owner = Object.entries(definition.fields ?? {}).find(
            ([property, candidate]) => candidate.relationAt(property) === "owner",
        )?.[1];
        if (owner !== undefined && owner.type !== "subject") {
            throw new TypeError(
                `object '${definition.name}' shares through roles and cannot declare 'owner'`,
            );
        }

        // relate a scope's owners: users, installations, agents and group members
        const subjects = [
            principal.user,
            principal.installation,
            principal.agent,
            principal.group.members("member"),
        ];
        const relations: Record<string, ObjectRelationInput> =
            definition.isScope === true ? { owner: { subjects } } : {};

        // add the switch between inherited and limited access, except on scopes, which always inherit
        const isTree = definition.nested?.in === "self";
        const isScope = definition.isScope === true;
        const inheritance = isScope ? {} : { inheritance: INHERITANCE };

        return {
            ...definition,
            fields:
                definition.isScope === true || owner !== undefined
                    ? { ...inheritance, ...definition.fields }
                    : {
                          owner: field
                              .subject()
                              .caller()
                              .labeled(t.context("label")`owner`),
                          ...inheritance,
                          ...definition.fields,
                      },
            attributes: {
                ...definition.attributes,
                ...(isScope ? {} : { inheritance: "string" }),
                ...(isTree ? { "parent-id": "string" } : {}),
            },
            relations: { ...definition.relations, ...relations },
            permissions: { ...declared, ...Shareable.permissions(definition, declared) },
            reserved: [
                ...(definition.reserved ?? []),
                ...(definition.nested?.in === "self"
                    ? access.SHARE_PERMISSIONS.map((name) => `${name}-direct`)
                    : []),
            ],
        };
    },

    /** Derive each permission: granting roles on the object, the parent's or scopes' same one. */
    permissions(
        definition: ObjectDefinition,
        declared: Readonly<Record<string, AccessExpression>>,
    ): Readonly<Record<string, AccessExpression>> {
        // grant each permission through the roles at or above its role, highest first
        const names = access.SHARE_PERMISSIONS;

        // widen each by what the definition adds
        const added = (name: SharePermission) =>
            declared[name] === undefined ? [] : [declared[name]];

        // inherit from each enclosing scope shared through the roles
        const enclosing = (name: SharePermission) =>
            Shareable.scopes(definition).map((scope) => through(scope.name, name));

        // take inherited access only where the objects match a condition
        const gated = (where: Condition, inherited: readonly AccessExpression[]) =>
            definition.isScope === true
                ? inherited
                : inherited.length === 0
                  ? []
                  : [intersection(resource(where), union(...inherited))];

        // inherit the roles of every ancestor of a tree up to a limited one, and the scopes at a root
        const parent = definition.nested?.in;
        if (parent === "self") {
            return Object.fromEntries(
                names.flatMap((name) => [
                    [
                        `${name}-direct`,
                        union(
                            Shareable.owner(definition),
                            ...added(name),
                            ...Shareable.managers(name),
                            ...gated(ROOTED, enclosing(name)),
                        ),
                    ],
                    [
                        name,
                        union(
                            permission(`${name}-direct`),
                            through("parent", `${name}-direct`, true),
                            ...(IMPLIED[name] ?? []).map((each) => permission(each)),
                        ),
                    ],
                ]),
            );
        }

        // inherit from the parent, or else from the scopes, unless limited
        const inherited = (name: SharePermission) =>
            parent !== undefined && parent !== "any" ? [through("parent", name)] : enclosing(name);

        // keep the scope's managers on every object and on a top scope
        const isManaged = definition.isScope !== true || inherited("manage").length === 0;

        return Object.fromEntries(
            names.map((name) => [
                name,
                union(
                    Shareable.owner(definition),
                    ...gated(INHERITING, inherited(name)),
                    ...added(name),
                    ...(IMPLIED[name] ?? []).map((each) => permission(each)),
                    ...(isManaged ? Shareable.managers(name) : []),
                ),
            ]),
        );
    },

    /** Read the objects of a type that take only the roles on themselves, absent for none. */
    limit(definition: ObjectDefinition): Condition | undefined {
        // limit the declared objects, and on a role-shared type but a scope, the limited ones
        const isLimiting = Shareable.of(definition) !== undefined && definition.isScope !== true;
        const limits = [
            ...(definition.limit === undefined ? [] : [definition.limit]),
            ...(isLimiting ? [LIMITED] : []),
        ];
        const [only] = limits;

        return limits.length > 1 ? { OR: limits } : only;
    },

    /** Permit an object's owner while they have a place in its scope, and a scope's always. */
    owner(definition: ObjectDefinition): AccessExpression {
        return definition.isScope === true
            ? relation("owner")
            : intersection(relation("owner"), union(within("read"), contained()));
    },

    /** List the scope's managers for manage alone, as they manage any object's sharing. */
    managers(name: SharePermission): readonly AccessExpression[] {
        return name === "manage" ? [through("scope", "manage")] : [];
    },

    /** List the scope types enclosing a definition's objects that share through the roles. */
    scopes(definition: ObjectDefinition): readonly ObjectType[] {
        return [definition.scope ?? []]
            .flat()
            .filter(
                (scope): scope is ObjectType =>
                    typeof scope !== "string" && "roles" in scope && scope.roles !== undefined,
            );
    },

    /** Read a grant through one declared relation or role, the viewer role by default. */
    readGrant(input: JsonObject) {
        // refuse both a relation and a role
        const isBound = Object.hasOwn(input, "relation") || Object.hasOwn(input, "role");
        const grant = GrantInput.safeParse(
            isBound ? input : { ...input, role: access.Role.VIEWER },
        );
        if (!grant.success) {
            throw ObjectError.of(
                "CALL_INVALID",
                "grant is invalid: must have one relation or role, not both",
            );
        }

        // bind a role by its identifier
        const { data } = grant;

        return "role" in data ? { ...data, role: Shareable.readRole(data.role) } : data;
    },

    /** Read a role reference as its identifier, refusing a reference to another type. */
    readRole(reference: ObjectReference): Identifier<"role"> {
        if (!access.role.is(reference)) {
            throw ObjectError.of("CALL_INVALID", "role is invalid: must reference a role");
        }

        return schema.identifier("role").parse(reference.id);
    },

    /** Accept an invitation as the caller, on an object outside the trash. */
    async accept(context: MethodCall, id: string): Promise<Relationship> {
        const { relationship } = await Invitation.read(context.transaction, id);
        await ObjectPolicy.requireObject(context, relationship.object, { deleted: "exclude" });

        return Invitation.accept(id, context.authorization);
    },
};
