import * as access from "@destack/access";
import {
    type AccessExpression,
    intersection,
    permission,
    principal,
    relation,
    resource,
    through,
    union,
    Invitation,
    LinkSecret,
    Relationship,
    type SharePermission,
} from "@destack/access";
import type { Condition } from "@destack/db";
import type { ObjectReference } from "@destack/sync";
import type * as sync from "@destack/sync";
import { schema } from "@destack/schema";
import { type Message, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import {
    GrantFields,
    GrantInput,
    InviteDetails,
    InviteInput,
    InviteRelationship,
    RelationshipFields,
    ShareFields,
    ShareLink,
} from "../access/input.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import type { InputObject } from "../method/input.ts";
import { defineMethod, Method, type MethodKind } from "../method/method.ts";
import { ListPage, Page } from "../method/page.ts";
import {
    Empty,
    type MethodProcedure,
    type ObjectSchema,
    PageFields,
    type Procedure,
    type ReplayFields,
    type Route,
    type TargetFields,
} from "../method/procedure.ts";
import { Step } from "../method/step.ts";
import { ObjectPolicy } from "../object/access.ts";
import { ObjectAppearance } from "../presentation/appearance.ts";
import {
    ObjectPermissions,
    type ObjectDefinition,
    type ObjectConfiguration,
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

/** The methods sharing derives from an object's grant permission. */
export type ShareableMethodMap<Grant> = [Grant] extends [string]
    ? {
          readonly relationships: Method<{
              kind: "relationships";
              permission: string;
              mutates: false;
          }>;
          readonly link: Method<{ kind: "link"; permission: string; mutates: false }>;
          readonly grant: Method<{ kind: "grant"; permission: string; mutates: true }>;
          readonly revoke: Method<{ kind: "revoke"; permission: string; mutates: true }>;
      }
    : {};

/** An object type that shares its objects. */
export type ShareableType = ObjectType<
    Omit<ObjectConfiguration, "methods"> & { readonly methods: ShareableMethodMap<string> }
>;

/** Sharing through the share roles: owners, editors, commenters and viewers. */
export interface ShareRoles {
    /** Whether anyone may have the roles below owner, as Drive's general access and links allow. */
    readonly isPublic?: true;
}

/** How callers share objects: through roles, or separate relations by permission, and who sees. */
export type ShareableDefinition<Permission extends string = string> = (
    | TraitPermission<Permission>
    | ShareRoles
) & {
    /** The permission whose holders see the objects' relationships, `read` by default. */
    readonly read?: Permission;
};

/** The options of the shareable trait: its permissions, and whether its objects are partitions. */
export interface ShareableOptions {
    /** The permission whose holders grant and revoke relationships. */
    readonly grant: string;
    /** The permission whose holders see the relationships. */
    readonly read: string;
    /** Whether the objects are partitions, whose access lives in their partition. */
    readonly isPartition: boolean;
}

/** The sharing permission: the definition's, `share` through roles, or undefined. */
export type SharingGateOf<Sharing> = [Sharing] extends [TraitPermission<infer Permission>]
    ? Permission
    : [Sharing] extends [ShareRoles]
      ? "share"
      : undefined;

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
            : { grant, read: definition.shareable?.read ?? "read", isPartition };
    },
    columns: () => ({}),
    constraints: () => [],
    methods: (gate) => {
        // invite to partitions only
        const { invite, ...methods } = Shareable.methods(gate);

        return gate.isPartition ? { invite } : methods;
    },
};

/** Share objects through relationships and invitations. */
export const shareable = callableTrait("shareable", shareableTrait);

/** The procedures sharing derives. */
export type ShareableProcedures<Object extends ObjectType> = {
    relationships: Procedure<
        schema.Object<TargetFields<Object> & typeof PageFields>,
        ReturnType<typeof ListPage.schema<typeof Relationship.schema>>
    >;
    link: Procedure<
        schema.Object<TargetFields<Object> & typeof RelationshipFields>,
        typeof ShareLink
    >;
    grant: Procedure<
        schema.Object<
            TargetFields<Object> & ReplayFields<Object> & typeof GrantFields & typeof ShareFields
        >,
        typeof Relationship.schema
    >;
    invite: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> &
                typeof InviteRelationship &
                typeof InviteDetails
        >,
        typeof Invitation.schema
    >;
    revoke: Procedure<
        schema.Object<TargetFields<Object> & ReplayFields<Object> & typeof RelationshipFields>,
        schema.Object<{}>
    >;
};

/** The signature of a sharing method, acting on one object by its identifier. */
type SharingConfiguration = {
    kind: MethodKind;
    permission: string;
    mutates: boolean;
    target: "object" | "id";
};

/** The context of a sharing method. */
type SharingContext = MethodCall<SharingConfiguration>;

/** Sharing: the share roles' fields and permissions, and the methods that share an object. */
export const Shareable = {
    /** Report whether a type shares its objects through relationships and invitations. */
    is(object: ObjectType): object is ShareableType {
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
                            relation("owner"),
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
                    relation("owner"),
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

    /** Read a grant through exactly one declared relation or role, refusing both or neither. */
    readGrant(input: unknown): schema.Infer<typeof GrantInput> {
        const grant = GrantInput.safeParse(input);
        if (!grant.success) {
            throw ObjectError.of(
                "CALL_INVALID",
                "grant is invalid: must have exactly one relation or role",
            );
        }

        return grant.data;
    },

    /** Invite a subject to a relationship on an object, titled for the invitee. */
    async invite(
        context: MethodCall,
        object: ObjectReference,
        input: unknown,
    ): Promise<Invitation> {
        // invite to the relationship on the object, in the scope it would live in
        const { relationship: offered, ...details } = InviteInput.parse(input);
        const relationship = { ...offered, object };
        await ObjectPolicy.requireScope(context, relationship);
        const { type, row } = await ObjectPolicy.requireObject(context, object, {
            deleted: "exclude",
        });

        // title it by the object's title, else the identifier people use for it
        const { title: titleField } = type.presentation;
        const stored = titleField === undefined ? undefined : row[titleField];
        const title =
            typeof stored === "string" && stored !== ""
                ? stored
                : ObjectAppearance.identifier(type, row);

        return Invitation.create({ ...details, title, relationship }, context.authorization);
    },

    /** Accept an invitation as the caller, on an object outside the trash. */
    async accept(context: MethodCall, id: string): Promise<Relationship> {
        const { relationship } = await Invitation.read(context.transaction, id);
        await ObjectPolicy.requireObject(context, relationship.object, { deleted: "exclude" });

        return Invitation.accept(id, context.authorization);
    },

    /** Declare an object's sharing methods: relationships, grants, invitations and explanations. */
    methods({ grant, read }: ShareableOptions) {
        return {
            relationships: Shareable.sharingMethod(
                "relationships",
                t.context("action")`Show access`,
                { permission: read, mutates: false },
                { method: "GET", path: "/{id}/relationships" },
                (schemas) => schemas.target.extend(PageFields),
                ListPage.schema(Relationship.schema),
                async (call) => {
                    // page the object's relationships by identifier
                    const { authorization } = call;
                    const listing = Shareable.sharingPage(call, "relationships");
                    const relationships = await authorization.authorizer.relationships(
                        authorization.snapshot,
                        call.reference(),
                        authorization.access,
                        {
                            ...(listing.after === undefined ? {} : { after: listing.after }),
                            limit: listing.limit + 1,
                        },
                    );

                    return listing.result(relationships, (relationship) => relationship.id);
                },
            ),
            link: Shareable.sharingMethod(
                "link",
                t.context("action")`Show link`,
                { permission: grant, mutates: false },
                { method: "GET", path: "/{id}/relationships/{relationshipId}/link" },
                (schemas) => schemas.target.extend(RelationshipFields),
                ShareLink,
                async (call) => {
                    // read the link's secret
                    const { relationshipId } = schema.object(RelationshipFields).parse(call.input);
                    const link = await Relationship.link(
                        call.reference(),
                        relationshipId,
                        call.authorization,
                    );
                    if (link === undefined) {
                        throw ObjectError.of(
                            "CALL_INVALID",
                            "relationship is invalid: has no link",
                        );
                    }

                    return { secret: link.secret };
                },
            ),
            grant: Shareable.sharingMethod(
                "grant",
                t.context("action")`Share`,
                { permission: grant, mutates: true },
                { method: "POST", path: "/{id}/relationships" },
                (schemas) =>
                    schemas.target.extend({ ...schemas.replay, ...GrantFields, ...ShareFields }),
                Relationship.schema,
                async (call) => {
                    // grant only on an object outside the trash
                    await ObjectPolicy.requireObject(call, call.reference(), {
                        deleted: "exclude",
                    });

                    // create a new link secret when asked
                    const { isLink, ...given } = Shareable.readGrant(call.input);
                    const link =
                        isLink === true
                            ? { link: await LinkSecret.create(call.execution.store.environment) }
                            : {};
                    const request = { ...given, ...link, object: call.reference() };

                    // find the subject's role
                    const rows = await Relationship.read(
                        call.authorization.transaction.view(),
                        request.object,
                        { subject: request.subject },
                    );
                    const role = rows.find((row) => row.roleId !== null);

                    return role === undefined
                        ? Relationship.grant(request, call.authorization)
                        : Relationship.change(role.id, request, call.authorization);
                },
            ),
            invite: Shareable.sharingMethod(
                "invite",
                t.context("action")`Invite`,
                { permission: grant, mutates: true },
                { method: "POST", path: "/{id}/invite" },
                (schemas) =>
                    schemas.target.extend({
                        ...schemas.replay,
                        ...InviteRelationship,
                        ...InviteDetails,
                    }),
                Invitation.schema,
                async (call) => {
                    // split the relationship from the invitation's purpose and lapse
                    const details = schema.object(InviteDetails).strip().parse(call.input);
                    const relationship = schema
                        .object(InviteRelationship)
                        .strip()
                        .parse(call.input);

                    return await Shareable.invite(call, call.reference(), {
                        relationship,
                        ...details,
                    });
                },
            ),
            revoke: Shareable.sharingMethod(
                "revoke",
                t.context("action")`Remove access`,
                { permission: grant, mutates: true },
                { method: "DELETE", path: "/{id}/relationships/{relationshipId}" },
                (schemas) => schemas.target.extend({ ...schemas.replay, ...RelationshipFields }),
                Empty,
                async (call) => {
                    // revoke on any object that exists, in the trash too
                    await ObjectPolicy.requireObject(call, call.reference(), {
                        deleted: "include",
                    });
                    await Relationship.revoke(
                        call.reference(),
                        schema.object(RelationshipFields).parse(call.input).relationshipId,
                        call.authorization,
                    );

                    return {};
                },
            ),
        };
    },

    /** Declare a sharing method: a listing loads its target, a change defers to its relation. */
    sharingMethod(
        kind: MethodKind,
        title: Message,
        requirement: { readonly permission: string; readonly mutates: boolean },
        route: Route,
        input: (schema: ObjectSchema) => InputObject,
        output: MethodProcedure["output"],
        handler: (context: SharingContext) => Promise<unknown>,
        inverse?: (step: Step) => readonly sync.Call[] | undefined,
    ): Method {
        return defineMethod<SharingConfiguration>({
            title,
            kind,
            permission: requirement.permission,
            mutates: requirement.mutates,
            target: requirement.mutates ? "id" : "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({ route, input: input(schemas), output }),
            handler,
            ...(inverse === undefined ? {} : { inverse }),
        });
    },

    /** Read the page a sharing listing asks for, bound to its object. */
    sharingPage(context: SharingContext, list: string) {
        return new Page(
            context.input,
            [context.object.name, context.scope, context.id, list],
            schema.string(),
        );
    },
};
