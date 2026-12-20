# @destack/access

Decide who may do what to each object, and share, delegate and revoke that access.

## Overview

`@destack/access` is Destack's permission model, like SpiceDB with relationships as rows in the space's own database.
You declare a policy for each object type, and each write checks it in its own transaction.

1. **Policies**: declare the relations and permissions of each object type with a `Policy`.
2. **Decisions**: check, require and explain a caller's permissions with an `Authorizer`.
3. **Sharing**: relate subjects to objects with `Relationship`s and `Invitation`s, in an `Authorization`.
4. **Roles**: bind named sets of permissions in a scope to subjects with a `Role`.
5. **Delegation**: let a delegate, such as an agent, act on someone's behalf with a `Grant`.

For example, this is how you declare a policy, share a note with Bob, then require read access.

```ts
import {
    AccessContext,
    Authorization,
    type AuthorizationEnvironment,
    Caller,
    Policy,
    principal,
    Relationship,
    relation,
    union,
} from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import type { DatabaseConnection } from "@destack/db/database";
import type { ObjectReference, Subject } from "@destack/sync";

// declare who may read and share a note
export const note = new Policy(import.meta.destack.package, {
    name: "note",
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        editor: { subjects: [principal.user] },
    },
    permissions: { read: union(relation("owner"), relation("editor")), share: relation("owner") },
    grantedBy: "share",
});

/** Share a note with Bob as Alice, then require that Alice may still read it. */
export async function shareNote(
    authorizer: Authorizer,
    database: DatabaseConnection,
    environment: AuthorizationEnvironment,
    alice: Subject,
    bob: Subject,
    target: ObjectReference,
) {
    // make Bob an editor as Alice
    const context = AccessContext.of(Caller.of(alice), Date.now());
    await Authorization.run(
        authorizer,
        database,
        () => context,
        environment,
        (authorization) =>
            Relationship.grant({ object: target, relation: "editor", subject: bob }, authorization),
    );

    // require that Alice may read
    const snapshot = database.snapshot();
    const access = await authorizer.resolve(snapshot, target.scope, context);
    await authorizer.require(snapshot, [note.permission("read")], target, access);
}
```

## Reference

### Policies

Each object type declares its access with a `Policy`: relations to subjects, and permissions as expressions over the relations.
`through` follows a relation, so a folder's readers can read its pages.

```ts
import { Policy, principal, relation, through, union } from "@destack/access";

// declare folders
export const folder = new Policy(import.meta.destack.package, {
    name: "folder",
    relations: { owner: { subjects: [principal.user], grantedBy: null } },
    permissions: { read: relation("owner"), delete: relation("owner") },
});

// declare pages in folders, deleted after a recent strong sign-in
export const page = new Policy(import.meta.destack.package, {
    name: "page",
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        parent: { subjects: [folder], grantedBy: null, onDelete: "cascade" },
    },
    permissions: {
        read: union(relation("owner"), through("parent", "read")),
        delete: relation("owner"),
    },
    elevated: { delete: { assurance: 2, maxAge: 15 * 60 * 1000 } },
});
```

`new Policy` checks the definition into a `PolicyDescription`, which goes into the manifest of the package.
The excerpt leaves out `relations` and `publishes`.

```ts excerpt src/declare/description.ts
export const PolicyDescription = schema.object({
    /** The scalar type of each object attribute that permission expressions read. */
    attributes: schema.record(AccessName, AttributeType),
    /** The scalar type of each request attribute that permission expressions read. */
    context: schema.record(AccessName, AttributeType),
    /** The named permission expressions. */
    permissions: schema.record(AccessName, AccessExpressionDescription),
    /** The permission required to bind roles on an object. */
    grantedBy: AccessName.exactOptional(),
    /** Permissions owner roles leave out, granted only by expressions and listing roles. */
    reserved: schema.array(AccessName).exactOptional(),
    /** The permissions that apply only after the authentication each requires. */
    elevated: schema.record(AccessName, Elevation.schema).exactOptional(),
    /** Permissions that stay available while the scope is suspended. */
    suspended: schema.array(AccessName).exactOptional(),
    /** Permissions that stay available while the scope moves to another machine. */
    moving: schema.array(AccessName).exactOptional(),
    /** Whether the objects are scopes. */
    scope: schema.literal(true).exactOptional(),
    /** Whether each object is a partition. */
    partition: schema.literal(true).exactOptional(),
});
```

Permissions are expressions over relations.

| Expression                                 | Permits                                                             |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `relation(name)`                           | the subjects of a relation                                          |
| `permission(name)`                         | whoever has another permission on the same object                   |
| `union(…)`, `intersection(…)`              | whoever any, or every, expression permits                           |
| `exclusion(include, exclude)`              | whoever one permits and the other does not                          |
| `through(relation, permission)`            | whoever has a permission on the related object                      |
| `contained(…)`                             | the principals inside a scope and its enclosed scopes               |
| `subjectSet(…)`                            | the members of an object's subject set, such as a group             |
| `self()`                                   | the principal the object is                                         |
| `resource(where)`, `context(where)`        | objects, or requests, whose attributes meet a condition             |
| `grantersOf(field)`, `readersOf(field, …)` | who may grant on, or sees the relationships of, a referenced object |
| `none()`                                   | nobody, so only roles grant it                                      |

### Decisions

A server decides permissions with the `Authorizer` of its database, which reads the policies and the relationships.
`Authorizer.subjects` lists the principals of a type with a permission, such as the readers of a note.

```ts
import { type PermissionReference, principal } from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import type { Snapshot } from "@destack/db/database";
import type { ObjectReference } from "@destack/sync";

/** List the first hundred users who may read a note. */
export async function readers(
    authorizer: Authorizer,
    snapshot: Snapshot,
    read: PermissionReference,
    note: ObjectReference,
) {
    // read users, by their type's reference
    const user = { packageId: principal.user.definition.packageId, type: principal.user.name };

    return await authorizer.subjects(snapshot, read, note, user, Date.now(), { limit: 100 });
}
```

`Authorizer.check` returns a `Decision` with the time it expires, and `Authorizer.explain` lists why each path failed.

```ts
import type { Access } from "@destack/access/authorizer";

/** Read why a caller may not use a permission on an object, absent when it may. */
export async function explainDenial(
    authorizer: Authorizer,
    snapshot: Snapshot,
    permission: PermissionReference,
    target: ObjectReference,
    access: Access,
) {
    // explain only a denial
    const decision = await authorizer.check(snapshot, permission, target, access);
    if (decision.isAllowed) {
        return undefined;
    }

    return await authorizer.explain(snapshot, permission, target, access);
}
```

List queries filter with `Authorizer.candidates` in SQL, and `Authorizer.require` throws for the first permission the caller lacks.

```ts excerpt src/authorizer/authorizer.ts
export class Authorizer {
    /** Resolve a caller in a scope inside its transaction: subject sets, scope chain and roles. */
    async resolve(
        snapshot: Snapshot,
        scope: string,
        context: AccessContext,
        options: ResolveOptions = {},
    ): Promise<Access>;
    /** Decide whether a caller and the agent it acts through have a permission on one object. */
    async check(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<Decision>;
    /** Require the caller to have every permission on one object, reporting the first it lacks. */
    async require(
        snapshot: Snapshot,
        permissions: readonly PermissionReference[],
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<void>;
    /** Explain a caller's permission on one object: the gate and each tuple's failure. */
    async explain(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
    ): Promise<Explanation>;
    /** Match a table's rows a caller may have a permission on: a superset `checkRows` decides. */
    candidates(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        source?: Table,
    ): Promise<SQL>;
    /** Show a permission's rows to a caller: candidates in SQL, each decided by its tuple tree. */
    async visibility(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        source?: Table,
    ): Promise<Visibility>;
    /** List a page of a type's principals with a permission on one object now, by subject key. */
    async subjects(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        type: ObjectTypeReference,
        now: number,
        page: { readonly after?: string; readonly limit: number },
    ): Promise<Subject[]>;
}
```

### Sharing

#### Authorization

`Authorization.run` runs a call as one caller in a transaction, and each change of access requires the caller's permission.

```ts
import { type Authorization, Relationship } from "@destack/access";
import type { ObjectReference, Subject } from "@destack/sync";

/** Let a contractor read a project until the end of the month. */
export async function shareUntil(
    authorization: Authorization,
    project: ObjectReference,
    contractor: Subject,
    endOfMonth: number,
) {
    await Relationship.grant(
        { object: project, relation: "reader", subject: contractor, expiresAt: endOfMonth },
        authorization,
    );
}
```

#### Relationship

A `Relationship` relates a subject to an object, such as `alice` as a note's `editor`.
A relationship with `expiresAt` stops applying at that time.

```ts excerpt src/relationship/relationship.ts
declare const Relationship: {
    /** Relate a subject to an object by a relation or bound role, as the caller may grant. */
    grant(request: RelationshipRequest, authorization: Authorization): Promise<Relationship>;
    /** Revoke one relationship of an object as the caller may, its history left in the log. */
    revoke(
        object: ObjectReference,
        id: string,
        authorization: Authorization,
    ): Promise<Relationship>;
    /** Replace a selection's relationships with exactly the wanted ones, as the caller may. */
    replace(
        selection: RelationshipSelection,
        wanted: readonly RelationshipRequest[],
        authorization: Authorization,
    ): Promise<void>;
};
```

#### Invitation

An `Invitation` offers a relationship that applies once its addressee accepts it.

```ts
import { Invitation } from "@destack/access";

/** Invite Dana to edit a note, then accept as Dana. */
export async function inviteDana(
    inviter: Authorization,
    dana: Authorization,
    note: ObjectReference,
    subject: Subject,
) {
    // offer the relationship for a week
    const invitation = await Invitation.create(
        {
            title: "Plans",
            relationship: { object: note, relation: "editor", subject },
            purpose: "Review the draft",
        },
        inviter,
    );

    // accept it as the addressee
    return await Invitation.accept(invitation.id, dana);
}
```

The addressee accepts an invitation, or the inviter withdraws it.

```ts excerpt src/invitation/invitation.ts
declare const Invitation: {
    /** Invite a relationship that applies once accepted, asked by its subject or offered. */
    create(request: InvitationRequest, authorization: Authorization): Promise<Invitation>;
    /** Accept an invitation so its relationship applies. */
    accept(id: string, authorization: Authorization): Promise<Relationship>;
    /** Withdraw an invitation on an object as its inviter, addressee, or a revoking grantor. */
    withdraw(id: string, authorization: Authorization): Promise<Invitation>;
    /** List a page of an object's pending invitations by identifier, as its grantors may. */
    async list(
        request: {
            readonly object: ObjectReference;
            readonly relation?: string;
            readonly role?: string;
        },
        page: InvitationPage,
        authorization: Authorization,
    ): Promise<Invitation[]>;
};
```

### Roles

A `Role` is a named set of permissions in a scope, and grants **only permissions its creator has**.

```ts
import { type Authorization, type PermissionReference, Role } from "@destack/access";
import type { ObjectReference, Subject } from "@destack/sync";

/** Let Carol read every note in a space as its reviewer. */
export async function addReviewer(
    authorization: Authorization,
    space: ObjectReference,
    read: PermissionReference,
    carol: Subject,
) {
    // define the role, then bind it to Carol
    const request = { name: "reviewer", description: "Read every note", permissions: [read] };
    const role = await Role.create(space, request, authorization);
    await Role.assign(space, role.id, [carol], authorization);
}
```

A package declares the roles it needs with `Role.declare`, which sets a role to exactly its declaration.

```ts excerpt src/role/role.ts
declare const Role: {
    /** Define a role under a free name, granting only permissions the caller has there. */
    create(
        scope: ObjectReference,
        request: RoleRequest,
        authorization: Authorization,
    ): Promise<Role>;
    /** Change a role's name, purpose or permissions at a revision, within the caller's rights. */
    update(
        scope: ObjectReference,
        id: string,
        changes: Partial<RoleRequest> & { readonly revision: number },
        authorization: Authorization,
    ): Promise<Role>;
    /** Delete an unbound role at a revision, managed roles only through their declaration. */
    delete(
        scope: ObjectReference,
        id: string,
        revision: number,
        authorization: Authorization,
    ): Promise<Role>;
    /** Declare a role with exactly its permissions and subjects, removed once it grants none. */
    declare(
        scope: ObjectReference,
        declaration: RoleDeclaration,
        authorization: Authorization,
    ): Promise<Role | undefined>;
    /** Bind a role on an object to exactly some subjects, revoking its other bindings. */
    assign(
        object: ObjectReference,
        role: string,
        subjects: readonly Subject[],
        authorization: Authorization,
    ): Promise<Relationship[]>;
};
```

### Delegation

A `Grant` lets a delegate, such as an agent, act for a delegator with what both may do.

```ts
import { type Authorization, Grant, type PermissionReference } from "@destack/access";
import type { Snapshot } from "@destack/db/database";
import { Identifier } from "@destack/schema";
import type { ObjectReference, Subject } from "@destack/sync";

/** Let an agent read for Alice, act once as her, then revoke it. */
export async function delegateReading(
    authorization: Authorization,
    snapshot: Snapshot,
    alice: ObjectReference,
    agent: Subject,
    read: PermissionReference,
) {
    // grant the agent Alice's read permission
    const grant = await Grant.create(
        alice,
        Identifier.create("grant", authorization.environment),
        { delegate: agent, permissions: [{ permission: read }] },
        authorization,
    );

    // act as Alice, then revoke the grant
    const caller = await Grant.act(snapshot, { delegator: alice, delegate: agent }, Date.now());
    await Grant.revoke(alice, grant.id, authorization);

    return caller;
}
```

`Grant.act` returns the caller that acts for a delegator, and `Grant.chain` follows a chain of delegates.

```ts excerpt src/grant/grant.ts
declare const Grant: {
    /** Grant a delegate some of the caller's authority in its scope, replacing an earlier grant. */
    create(
        scope: ObjectReference,
        id: Identifier<"grant">,
        input: schema.Infer<typeof grantInputSchema>,
        authorization: Authorization,
    ): Promise<Grant>;
    /** Grant a delegate more of the caller's authority in its scope, merged into its live grant. */
    merge(
        scope: ObjectReference,
        id: Identifier<"grant">,
        input: schema.Infer<typeof grantInputSchema>,
        authorization: Authorization,
    ): Promise<Grant>;
    /** Revoke a grant, as its delegator. */
    revoke(
        scope: ObjectReference,
        id: Identifier<"grant">,
        authorization: Authorization,
    ): Promise<Grant>;
    /** Act for a delegator as its delegate within the delegator's live grant. */
    act(
        reader: Pick<Snapshot, "read">,
        parties: { readonly delegator: Subject; readonly delegate: Subject },
        now: number,
    ): Promise<Caller>;
    /** Act for a subject through a chain of actors, each within the prior one's live grant. */
    async chain(
        reader: Pick<Snapshot, "read">,
        chain: { readonly subject: Subject; readonly actors: readonly Subject[] },
        now: number,
    ): Promise<Caller>;
};
```

The wildcard `"*"` asks for every permission the delegator has in a space, home or account.
A package declares it as `space: "*"`, and the grant gives it as `{ permission: "*", scope }`.

```ts
import { type GrantPermission, WILDCARD } from "@destack/access";
import type { PackageId } from "@destack/package";

/** Ask for every permission in the space and for the person's receipts at home. */
export function permissions(packageId: PackageId): GrantPermission[] {
    return [
        { permission: WILDCARD, scope: "space" },
        { permission: { packageId, type: "receipt", name: "own" }, scope: "home" },
    ];
}
```

An `agent` principal is a delegate that also holds roles of its own, like a person.
A caller whose last actor is an agent has only what its delegator may, its grant gives, and its own roles or the request's links allow.

```ts excerpt src/authorizer/access.ts
export class Access {
    /** The agent acting for the caller, whose roles or the request's links each decision needs. */
    readonly agent: Access | undefined;
}
```

## Conventions

### Permissions

Use the six standard permissions on every type.

```text
manage ── write ── read     manage includes write, write includes read

create, delete              follow write unless declared
list                        follows read unless declared
```

A declared `create`, `delete` or `list` replaces its default.
Descriptions, explanations and the inspector show each inclusion as a `permission(…)` branch.

| Permission | Allows                        | Such as                  |
| ---------- | ----------------------------- | ------------------------ |
| `read`     | reading one object            | `method.get()`           |
| `list`     | listing and following objects | `method.list()`, a shape |
| `create`   | creating objects              | `method.create()`        |
| `write`    | changing objects              | `method.update()`        |
| `delete`   | deleting objects              | `method.delete()`        |
| `manage`   | changing who has access       | sharing, roles           |

Declare `list` apart from `read` to leave readable objects out of listings.

```ts
import { resource } from "@destack/access";

const policy = {
    permissions: {
        read: resource({ visibility: { in: ["public", "unlisted"] } }),
        list: resource({ visibility: "public" }),
    },
};
```

### Own permissions

Declare an own permission only where no standard one fits, and call it after the act.

| Reason                                  | Such as                                  |
| --------------------------------------- | ---------------------------------------- |
| a policy of its own                     | `publish: through("account", "publish")` |
| a permission grants may leave out       | a reserved `consume`                     |
| a permission a scope offers its objects | `reveal` on a space                      |

The lint `destack/permission-name` refuses these names.

| Refused                        | Use                         |
| ------------------------------ | --------------------------- |
| `update`, `edit`, `record`     | `write`                     |
| `own`, `self`, `recipient`     | a relation, such as `owner` |
| `rotate: permission("manage")` | `manage`                    |

### Members

Give each member one relationship, with their role as its relation, such as `admin`.
Unite the member roles in a `member` permission, and refer to its members with `.members("member")`.

```ts
import { Policy, principal, relation, union } from "@destack/access";

// declare organizations with one role per member
const role = { subjects: [principal.user] };
export const organization = new Policy(import.meta.destack.package, {
    name: "organization",
    relations: { owner: role, admin: role, member: role, guest: role },
    permissions: {
        member: union(relation("owner"), relation("admin"), relation("member")),
        manage: union(relation("owner"), relation("admin")),
    },
});

// let an organization's members operate machines
export const machine = new Policy(import.meta.destack.package, {
    name: "machine",
    relations: { operator: { subjects: [organization.members("member")] } },
    permissions: { operate: relation("operator") },
});
```

### Scopes

Decide scope permissions by relationships and role bindings, since replicas decide them from synced rows.
Decide `create` on the scope, since the creator's relationship to the new object follows the create.

| Decided by                     | Decides                               | Such as                                     |
| ------------------------------ | ------------------------------------- | ------------------------------------------- |
| a relationship or role binding | any permission                        | `manage: relation("owner")`                 |
| the enclosing scope            | `create`, before the object exists    | `create: through("organization", "manage")` |
| a field of the object          | its own permissions, never on a scope | `act: relation("self")` on a user           |

## Comparison

### SpiceDB

Relations, permissions and their operators follow SpiceDB's schema language.
Relationships are rows next to the objects, so checks and list filters are SQL in the same transaction.

| SpiceDB              | `@destack/access`                               | Difference                                |
| -------------------- | ----------------------------------------------- | ----------------------------------------- |
| `definition`         | `Policy`                                        | in TypeScript, by the package of the type |
| `+`, `&`, `-`, `->`  | `union`, `intersection`, `exclusion`, `through` |                                           |
| `CheckPermission`    | `Authorizer.check`                              | also until when                           |
| `LookupResources`    | `Authorizer.candidates`                         | SQL instead of a list of ids              |
| `WriteRelationships` | `Relationship.grant`, `revoke`                  | checks the caller in the same transaction |
| caveats              | `resource(where)`, `context(where)`             |                                           |

### OAuth delegation and step-up

Grants follow the actor chains of OAuth token exchange, and elevation follows step-up authentication.

| Standard                        | `@destack/access`          | Difference                   |
| ------------------------------- | -------------------------- | ---------------------------- |
| RFC 8693 actor chains           | `Grant.act`, `Grant.chain` |                              |
| RFC 9396 authorization details  | a grant's `permissions`    | permissions on objects       |
| RFC 9470 step-up authentication | `elevated`                 | per permission in the policy |
