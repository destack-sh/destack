import * as access from "@destack/access";
import {
    type AccessExpression,
    anyone,
    permission,
    principal,
    relation,
    through,
    union,
    Invitation,
    LinkSecret,
    Relationship,
    accessRelationship,
} from "@destack/access";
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
    type ObjectRelationInput,
    type ObjectType,
} from "../object/object.ts";
import { type TraitPermission, type Erasure, type TraitBehavior, callableTrait } from "./trait.ts";
/** The roles, lowest first: viewer, commenter, editor and owner. */
const ROLES = ["viewer", "commenter", "editor", "owner"] as const;

/** Report whether a relation is one of the sharing roles. */
function isRole(name: string | null): boolean {
    return ROLES.some((role) => role === name);
}

/** The title of each role. */
const ROLE_TITLES: { readonly [Name in (typeof ROLES)[number]]: Message } = {
    viewer: t.context("label")`Can view`,
    commenter: t.context("label")`Can comment`,
    editor: t.context("label")`Can edit`,
    owner: t.context("label")`Owner`,
};

/** The name of each role in a sentence, such as "shared with Ada as editor". */
const ROLE_NAMES: { readonly [Name in (typeof ROLES)[number]]: Message } = {
    viewer: t.context("label")`viewer`,
    commenter: t.context("label")`commenter`,
    editor: t.context("label")`editor`,
    owner: t.context("label")`owner`,
};

/** The permissions the roles grant. */
const ROLE_PERMISSIONS = ["member", "read", "comment", "write", "manage"] as const;

/** The roles granting each permission directly, highest first; verb nesting grants the rest. */
const HOLDERS: { readonly [Name in RolePermission]: readonly (typeof ROLES)[number][] } = {
    member: ["owner", "editor", "commenter", "viewer"],
    read: ["commenter", "viewer"],
    comment: ["owner", "editor", "commenter"],
    write: ["editor"],
    manage: ["owner"],
};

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

/** A permission the roles grant: membership, read, comment, edit or manage. */
export type RolePermission = (typeof ROLE_PERMISSIONS)[number];

/** Sharing through the roles: owners, editors, commenters and viewers, shared by `manage`. */
export interface RolesDefinition {
    /** Whether anyone may have the roles below owner, as Drive's general access and links allow. */
    readonly isPublic?: true;
}

/** How callers share objects: through roles, or separate relations by permission, and who sees. */
export type ShareableDefinition<Permission extends string = string> = (
    | TraitPermission<Permission>
    | RolesDefinition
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

/** The sharing permission: the definition's, `manage` through roles, or undefined. */
export type SharingGateOf<Sharing> = [Sharing] extends [TraitPermission<infer Permission>]
    ? Permission
    : [Sharing] extends [RolesDefinition]
      ? "manage"
      : undefined;

/** The permissions the roles grant when objects are shared through them, none otherwise. */
export type RolePermissionsOf<Sharing> = [Sharing] extends [TraitPermission]
    ? never
    : [Sharing] extends [RolesDefinition]
      ? RolePermission
      : never;

/** The owner field the roles add to objects that are not scopes, none otherwise. */
export type RoleFieldsOf<Sharing, IsScope> = [RolePermissionsOf<Sharing>] extends [never]
    ? {}
    : IsScope extends true
      ? {}
      : { readonly owner: ReturnType<ReturnType<typeof field.subject>["caller"]> };

/** The object roles: owners, editors, commenters and viewers, each with lower roles' rights. */
export const Roles = {
    /** Read a definition's sharing roles, absent if it shares otherwise or not at all. */
    of(definition: Pick<ObjectDefinition, "shareable">): RolesDefinition | undefined {
        const sharing = definition.shareable;

        return sharing === undefined || "by" in sharing ? undefined : sharing;
    },

    /** Read a definition's sharing permission: its declared one, or `manage` through the roles. */
    gate(definition: Pick<ObjectDefinition, "shareable">): string | undefined {
        // share nothing without sharing
        const sharing = definition.shareable;
        if (sharing === undefined) {
            return undefined;
        }

        return "by" in sharing ? sharing.by : "manage";
    },

    /** Add the owner, the roles' relations and permissions to a role-shared definition. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields" | "relations" | "permissions"> {
        // leave a definition shared otherwise
        const roles = Roles.of(definition);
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

        // refuse the relations the roles define, and an owner field with no subject
        const owner = Object.entries(definition.fields ?? {}).find(
            ([property, candidate]) => candidate.relationAt(property) === "owner",
        )?.[1];
        const taken = [
            ...(owner !== undefined && owner.type !== "subject" ? ["owner"] : []),
            ...ROLES.filter((name) => Object.hasOwn(definition.relations ?? {}, name)),
        ];
        if (taken.length > 0) {
            throw new TypeError(
                `object '${definition.name}' shares through roles and cannot declare '${taken.join(", ")}'`,
            );
        }

        // relate users, installations, agents and group members through the roles
        const subjects = [
            principal.user,
            principal.installation,
            principal.agent,
            principal.group.members("member"),
        ];

        // add email contacts below owner, and anyone on a public type
        const contacted = [...subjects, principal.contact];
        const shared = roles.isPublic === true ? [...contacted, anyone.all()] : contacted;
        const relations: Record<string, ObjectRelationInput> = {
            ...(definition.isScope === true ? { owner: { subjects } } : {}),
            editor: { subjects: shared },
            commenter: { subjects: shared },
            viewer: { subjects: shared },
        };

        return {
            ...definition,
            fields:
                definition.isScope === true || owner !== undefined
                    ? (definition.fields ?? {})
                    : {
                          owner: field
                              .subject()
                              .caller()
                              .labeled(t.context("label")`owner`),
                          ...definition.fields,
                      },
            relations: { ...definition.relations, ...relations },
            permissions: { ...declared, ...Roles.permissions(definition, declared) },
        };
    },

    /** Derive each permission: granting roles on the object, the parent's or scopes' same one. */
    permissions(
        definition: ObjectDefinition,
        declared: Readonly<Record<string, AccessExpression>>,
    ): Readonly<Record<string, AccessExpression>> {
        // grant each permission through the roles at or above its role, highest first
        const names = ROLE_PERMISSIONS;

        // widen each by what the definition adds
        const added = (name: RolePermission) =>
            declared[name] === undefined ? [] : [declared[name]];

        // inherit from each enclosing scope shared through the roles
        const enclosing = (name: RolePermission) =>
            Roles.scopes(definition).map((scope) => through(scope.name, name));

        // inherit the roles of every ancestor of a tree and of the enclosing scopes
        const parent = definition.nested?.in;
        if (parent === "self") {
            return Object.fromEntries(
                names.flatMap((name) => [
                    [
                        `${name}-direct`,
                        union(...Roles.holders(name), ...added(name), ...Roles.managers(name)),
                    ],
                    [
                        name,
                        union(
                            permission(`${name}-direct`),
                            through("parent", `${name}-direct`, true),
                            ...enclosing(name),
                        ),
                    ],
                ]),
            );
        }

        // inherit from the parent, or else from the scopes
        const inherited = (name: RolePermission) =>
            parent !== undefined && parent !== "any" ? [through("parent", name)] : enclosing(name);

        // add the scope's managers at the top type
        return Object.fromEntries(
            names.map((name) => [
                name,
                union(
                    ...Roles.holders(name),
                    ...inherited(name),
                    ...added(name),
                    ...(inherited(name).length === 0 ? Roles.managers(name) : []),
                ),
            ]),
        );
    },

    /** List the relations of the roles granting a permission, highest first. */
    holders(name: RolePermission): readonly AccessExpression[] {
        return HOLDERS[name].map((role) => relation(role));
    },

    /** List the scope's managers for manage alone, as they manage any object's sharing. */
    managers(name: RolePermission): readonly AccessExpression[] {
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
        const grant = Roles.gate(definition);
        const isPartition =
            definition.partition === true || definition.represents?.definition.partition === true;

        return grant === undefined
            ? undefined
            : { grant, read: definition.shareable?.read ?? "read", isPartition };
    },
    columns: () => ({}),
    constraints: () => [],
    methods: (gate) => {
        // offer a partition only invitations, as its access lives in its partition
        const methods = Shareable.methods(gate);

        return gate.isPartition ? { invite: methods.invite } : methods;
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
/** The shareable methods' handlers: sharing an object and paging its relationships. */
export const Shareable = {
    /** Report whether a type shares its objects through relationships and invitations. */
    is(object: ObjectType): boolean {
        return object.has(shareable);
    },

    /** The roles an object is shared through, lowest first. */
    roles: ROLES,
    /** The title of each role. */
    titles: ROLE_TITLES,
    /** The name of each role in a sentence. */
    names: ROLE_NAMES,

    /** Decide whether a relation is one of the roles. */
    isRole(name: string): name is (typeof ROLES)[number] {
        return ROLES.some((role) => role === name);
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

                    // create a link when asked
                    const { isLink, replaces, ...given } = Shareable.readGrant(call.input);
                    const link =
                        isLink === true
                            ? { link: await LinkSecret.create(call.execution.store.environment) }
                            : {};
                    const request = { ...given, ...link, object: call.reference() };

                    // find the role the subject holds, as each subject holds one
                    const rows = await call.authorization.transaction
                        .read(accessRelationship)
                        .findMany({ where: { object: request.object, subject: request.subject } });
                    const held = rows.find(
                        (row) => row.link === null && (row.roleId !== null || isRole(row.relation)),
                    );

                    // change the relationship it replaces or the role held, else grant anew
                    const changed = replaces ?? (isLink === true ? undefined : held?.id);

                    return changed === undefined
                        ? Relationship.grant(request, call.authorization)
                        : Relationship.change(changed, request, call.authorization);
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
