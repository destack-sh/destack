import { principal } from "../declare/principal.ts";
import type { Identifier } from "@destack/schema";
import {
    type Row,
    type RowImage,
    type Select,
    Table,
    type RecordImage,
    type SelectRecord,
} from "@destack/db";
import type { DatabaseConnection, Transaction, Snapshot } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { ObjectReference, Scope, Subject } from "@destack/sync";

import { AccessError } from "../error/index.ts";
import { PermissionReference } from "../declare/permission.ts";

import { AccessContext } from "../context/context.ts";
import { accessRelationship } from "../relationship/table.ts";

import { accessInvitation } from "../invitation/table.ts";
import { Manager } from "../manager/manager.ts";
import { Role, RolePermission } from "../role/role.ts";
import { accessRole, accessRolePermission } from "../role/table.ts";

import type { Access } from "./access.ts";
import type { Authorizer, ResolveOptions } from "./authorizer.ts";
import type { RowAccess } from "./schema.ts";
import type { Decision } from "./decision.ts";

/** The relationship fields that authorization reads from a request, invitation or stored row. */
type RelationshipFields = {
    /** The related object. */
    readonly object: ObjectReference;
    /** The subject, absent while an offer awaits its recipient. */
    readonly subject?: Subject;
} & ({ readonly relation: string } | { readonly role: string });

/** The first relationships of a new object and the owners of a new scope. */
export interface Creation {
    /** The relationships the object starts with. */
    readonly relationships?: readonly ({ readonly subject: Subject } & (
        | { readonly relation: string }
        | { readonly role: Identifier<"role"> }
    ))[];
    /** The subject of a new scope's owner role, absent if its containing scopes' owners suffice. */
    readonly owner?: Subject;
}

/** The clock, randomness and WebCrypto an authorization creates rows and secrets with. */
export type AuthorizationEnvironment = Pick<Environment, "clock" | "crypto" | "random">;

/** The access verbs traced in a span of their own, beside resolutions and checks. */
export type AccessVerb =
    | "relationship.grant"
    | "relationship.touch"
    | "relationship.revoke"
    | "relationship.leave"
    | "relationship.link"
    | "relationship.change"
    | "relationship.declare"
    | "role.create"
    | "role.update"
    | "role.delete"
    | "role.bind"
    | "role.assign"
    | "role.declare"
    | "invitation.create"
    | "invitation.accept"
    | "invitation.withdraw"
    | "grant.create"
    | "grant.merge"
    | "grant.revoke"
    | "scope.suspend"
    | "scope.resume"
    | "scope.fence"
    | "scope.unfence";

/** A caller's authorization under a set of policies in one database. */
export class Authorization {
    /** The policies deciding the caller's access. */
    readonly authorizer: Authorizer;
    /** The transaction that reads and writes the access rows. */
    readonly transaction: Transaction;
    /** The database as its decisions read it: the transaction's view, recording each read. */
    readonly snapshot: Snapshot;
    /** The applied declaration writing its rows, null for direct access changes. */
    readonly manager: Manager | null;
    /** The clock, randomness and WebCrypto the call's new rows and secrets come from. */
    readonly environment: AuthorizationEnvironment;
    /** Read the verified caller at the time it acts. */
    readonly #context: () => AccessContext;
    /** Read the scopes the caller sits inside, none when its context places it. */
    readonly within: NonNullable<ResolveOptions["within"]>;
    /** The access it answers its scope from as resolved, until its owner authorizes again. */
    readonly held: Access | undefined;
    /** Whether the caller's grants limit its decisions, false for checks a granted call implies. */
    readonly isGranted: boolean;

    /** Authorize one caller in a transaction, with access in some scope. */
    constructor(
        authorizer: Authorizer,
        transaction: Transaction,
        context: () => AccessContext,
        environment: AuthorizationEnvironment,
        options: {
            /** The applied declaration writing the rows. */
            readonly manager?: Manager;
            /** Whether the caller's grants limit its decisions, true by default. */
            readonly isGranted?: boolean;
            /** Read the scopes the caller sits inside, none when its context places it. */
            readonly within: NonNullable<ResolveOptions["within"]>;
            /** The access to answer its scope from as resolved, absent to resolve it each time. */
            readonly held?: Access;
        },
    ) {
        // take the declaration, the grants' limit and the environment
        const { manager = null, isGranted = true, within } = options;
        this.isGranted = isGranted;
        this.manager = manager;
        this.environment = environment;

        // take the caller in the transaction's view
        this.authorizer = authorizer;
        this.transaction = transaction;
        this.snapshot = transaction.view();
        this.#context = context;
        this.within = within;
        this.held = options.held;
    }

    /** Run a call with the authorization of one caller its context places, until commit. */
    static run<Value>(
        authorizer: Authorizer,
        database: DatabaseConnection,
        context: () => AccessContext,
        environment: AuthorizationEnvironment,
        call: (authorization: Authorization) => Promise<Value>,
    ): Promise<Value> {
        return database.commit((transaction) =>
            call(
                new Authorization(authorizer, transaction, context, environment, {
                    within: async () => [],
                }),
            ),
        );
    }

    /** Authorize the caller to apply a declaration that manages its rows. */
    applying(manager: Manager): Authorization {
        return new Authorization(
            this.authorizer,
            this.transaction,
            this.#context,
            this.environment,
            {
                manager,
                isGranted: this.isGranted,
                within: this.within,
            },
        );
    }

    /** Run an access verb, such as a grant, in its span in the call's environment. */
    trace<Value>(verb: AccessVerb, run: () => Promise<Value>): Promise<Value> {
        return this.authorizer
            .scope(this.transaction.database)
            .span(`destack.access.${verb}`, {}, run);
    }

    /** Read the verified caller as it acts now. */
    context(): AccessContext {
        return this.#context();
    }

    /** Resolve the caller's access in a scope as of a snapshot, through the cache. */
    async in(scope: string, snapshot: Snapshot = this.snapshot): Promise<Access> {
        const access = await this.resolve(scope, snapshot);

        return this.isGranted ? access : access.subject();
    }

    /** Resolve the caller in a scope at a snapshot, inside the scopes its reader places it. */
    async resolve(scope: string, snapshot = this.snapshot): Promise<Access> {
        // answer the held scope as the transaction sees it, else resolve it
        if (this.held?.scope === scope && snapshot === this.snapshot) {
            return this.held;
        }

        return await this.authorizer.resolve(snapshot, scope, this.context(), {
            within: this.within,
        });
    }

    /** Decide whether the caller has a permission on one object at a snapshot, and until when. */
    async check(
        permission: PermissionReference,
        target: ObjectReference,
        snapshot: Snapshot = this.snapshot,
    ): Promise<Decision> {
        const access = await this.in(this.authorizer.chain.governingScope(target), snapshot);

        return this.authorizer.check(snapshot, permission, target, access);
    }

    /** List the permissions, of some, the caller has on one object. */
    async granted(
        permissions: readonly PermissionReference[],
        target: ObjectReference,
    ): Promise<readonly PermissionReference[]> {
        const access = await this.in(this.authorizer.chain.governingScope(target));

        return await this.authorizer.granted(this.snapshot, permissions, target, access);
    }

    /** Require the caller to have a permission on one object. */
    async require(permission: PermissionReference, target: ObjectReference): Promise<void> {
        const access = await this.in(this.authorizer.chain.governingScope(target));
        await this.authorizer.require(this.snapshot, [permission], target, access);
    }

    /** Check a permission on a scope's rows, as of a snapshot. */
    async checkRows(
        permission: PermissionReference,
        scope: string,
        rows: readonly Row[],
        snapshot = this.snapshot,
        below?: ReadonlyMap<string, Access>,
    ): Promise<RowAccess> {
        const access = await this.in(scope, snapshot);

        return this.authorizer.checkRows(snapshot, permission, access, rows, below);
    }

    /** Resolve the caller's access in a scope's enclosed scopes as of a snapshot. */
    async descend(
        scope: string,
        below: readonly string[],
        snapshot: Snapshot = this.snapshot,
    ): Promise<Map<string, Access>> {
        // resolve the caller in each enclosed scope
        const descended = await this.authorizer.descend(snapshot, scope, below, this.context(), {
            within: this.within,
        });

        return this.isGranted
            ? descended
            : new Map([...descended].map(([enclosed, each]) => [enclosed, each.subject()]));
    }

    /** Record a new object's access beside its row, before it has relationships. */
    async create(object: ObjectReference, creation: Creation): Promise<void> {
        // build a new scope's row below the scopes containing it, none below the universe
        const isScope = this.authorizer.schema.policy(object).definition.scope === true;
        const parent =
            isScope && object.scope !== Scope.universe.id
                ? await this.#parent(object.scope)
                : undefined;
        const ancestors = parent === undefined ? [] : [object.scope, ...parent.ancestors];
        const scoped = isScope ? [await this.#scope(object, ancestors, parent)] : [];

        // relate its first subjects and owner, written with its scope row
        await this.#relate(object, creation, scoped);
    }

    /** Record a scope at its home as it is born, below its containing scopes. */
    async receive(object: ObjectReference, ancestors: readonly string[]): Promise<void> {
        const row = await this.#scope(object, ancestors, undefined);
        await this.transaction.write({ table: Scope.table, before: null, after: row });
    }

    /** Forget a removed object's access: its relationships, a scope's row and inside rows. */
    async remove(object: ObjectReference): Promise<void> {
        // require the object's row and access here, in the scope containing it
        const isScope = this.authorizer.schema.policy(object).definition.scope === true;
        const view = this.transaction.view();
        await this.authorizer.chain.requireLocal(this.transaction, object);

        // read the relationships and invitations on the object, and a scope's inside access only at its home
        const on = { object };
        const related = await this.transaction.read(accessRelationship).findMany({ where: on });
        const invited = await this.transaction.read(accessInvitation).findMany({ where: on });
        const isHome = isScope && (await this.authorizer.chain.isHome(view, object.id));
        const inside = isHome
            ? await Promise.all([
                  this.transaction
                      .read(accessRelationship)
                      .findMany({ where: { scope: object.id } }),
                  this.transaction.read(accessInvitation).findMany({ where: { scope: object.id } }),
                  this.transaction.read(accessRole).findMany({ where: { scope: object.id } }),
              ])
            : undefined;
        const scope = isScope
            ? await this.transaction.read(Scope.table).findFirst({ where: { scope: object.id } })
            : undefined;

        // delete the relationships and invitations once each, then the scope's roles with their permissions
        const relationships = new Map(
            [...related, ...(inside?.[0] ?? [])].map((row) => [row.id, row]),
        );
        const invitations = new Map(
            [...invited, ...(inside?.[1] ?? [])].map((row) => [row.id, row]),
        );
        const roles = inside?.[2] ?? [];
        const permissions = await this.transaction.read(accessRolePermission).findMany({
            where: { roleId: { in: roles.map((row) => row.id) } },
        });
        await this.transaction.write(
            ...[...relationships.values()].map((row) => ({
                table: accessRelationship,
                before: row,
                after: null,
            })),
            ...[...invitations.values()].map((row) => ({
                table: accessInvitation,
                before: row,
                after: null,
            })),
            ...permissions.map((row) => ({
                table: accessRolePermission,
                before: row,
                after: null,
            })),
            ...roles.map((row) => ({ table: accessRole, before: row, after: null })),
        );

        // forget the scope's row last, which the containing scope's home stores
        if (scope !== undefined) {
            await this.transaction.write({ table: Scope.table, before: scope, after: null });
        }
    }

    /** Relate an object's first subjects and a scope's owner, written with a new scope's row. */
    async #relate(
        object: ObjectReference,
        creation: Creation,
        scoped: readonly RowImage<typeof Scope.table>[],
    ): Promise<void> {
        // refuse owners of an object that is not a scope
        const definition = this.authorizer.schema.policy(object).definition;
        if (definition.scope !== true && creation.owner !== undefined) {
            throw AccessError.of(
                "SCOPE_REQUIRED",
                "scope is required: only a scope can have owners",
            );
        }
        const context = this.context();

        // require a local object, and place the owner's and the first roles' bindings meanwhile
        const bound = [
            ...(creation.owner === undefined
                ? []
                : [{ role: Role.OWNER.id, subject: creation.owner }]),
            ...(creation.relationships ?? []).flatMap((each) => ("role" in each ? [each] : [])),
        ];
        const [, owning] = await Promise.all([
            this.authorizer.chain.requireLocal(this.transaction, object),
            Promise.all(bound.map((each) => Role.binding(object, each.role, each.subject, this))),
        ]);

        // refuse a first subject set outside the object's scope chain, as a grant refuses it
        const sets = [
            creation.owner,
            ...(creation.relationships ?? []).map((each) => each.subject),
        ].filter((subject) => subject?.relation !== undefined);
        const links = sets.length === 0 ? [] : await Scope.chain(this.snapshot, object.scope);
        for (const subject of sets) {
            await this.#requireInChain(
                object,
                subject,
                links.map((link) => link.object.id),
            );
        }

        // write the scope row, the first subjects' relationships and the owner's binding in one write
        const relationships = this.authorizer.initialRelationships(
            object,
            creation,
            context.now,
            this.environment,
        );
        await this.transaction.write(
            ...scoped.map((after) => ({ table: Scope.table, before: null, after })),
            ...[
                ...relationships.map((row) => Table.complete(accessRelationship, row)),
                ...owning,
            ].map((after) => ({ table: accessRelationship, before: null, after })),
        );
    }

    /** Build a scope's row below its ancestors, in the scope's partition or its parent's. */
    async #scope(
        object: ObjectReference,
        ancestors: readonly string[],
        parent: RowImage<typeof Scope.table> | undefined,
    ): Promise<RowImage<typeof Scope.table>> {
        // take the scope's partition or its parent's
        const definition = this.authorizer.schema.policy(object).definition;
        const partition =
            definition.partition === true
                ? object.id
                : (parent ?? (await this.#parent(object.scope))).partition;

        return Table.complete(Scope.table, {
            scope: object.id,
            parent: object.scope,
            partition,
            packageId: object.packageId,
            type: object.type,
            ancestors: [...ancestors],
        });
    }

    /** Read the row of a new scope's parent, refusing a scope this database lacks. */
    async #parent(scope: string): Promise<RowImage<typeof Scope.table>> {
        const [row] = await Scope.read(this.snapshot, [scope]);
        if (row === undefined) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return row;
    }

    /** Suspend a scope and withhold every permission but its suspended ones until resumed. */
    async suspend(object: ObjectReference): Promise<void> {
        await this.trace("scope.suspend", () =>
            this.#mark(object, { suspendedAt: this.context().now }),
        );
    }

    /** Resume a suspended scope, as a caller with that permission. */
    async resume(object: ObjectReference): Promise<void> {
        await this.trace("scope.resume", () => this.#mark(object, { suspendedAt: null }));
    }

    /** Fence a scope and its subtree for a move to another machine. */
    async fence(object: ObjectReference, machine: string): Promise<void> {
        await this.trace("scope.fence", () =>
            this.#mark(object, { fencedAt: this.context().now, movedTo: machine }),
        );
    }

    /** Lift a scope's fence on the database storing it. */
    async unfence(object: ObjectReference): Promise<void> {
        await this.trace("scope.unfence", () =>
            this.#mark(object, { fencedAt: null, movedTo: null }),
        );
    }

    /** Require a role administration permission and the role's permissions, in a local scope. */
    async authorizeRole(
        scope: ObjectReference,
        administration: PermissionReference,
        permissions: readonly RolePermission[],
        record?: Select<typeof accessRole>,
    ): Promise<void> {
        // write only the roles of a homed scope, and refuse a managed role outside its declaration until detached
        await this.authorizer.chain.requireHome(this.transaction, scope, scope.id);
        if (record !== undefined) {
            Manager.requireChangeable(record, this.manager, "role");
        }

        // require the administration, and each permission of the role
        const access = await this.resolve(scope.id);
        await this.authorizer.require(this.snapshot, [administration], scope, access);
        await this.#requirePermissions(scope.id, permissions, scope);
    }

    /** Require the caller to have each permission it gives, at once or on approval. */
    async #requirePermissions(
        scope: string,
        permissions: readonly RolePermission[],
        object: ObjectReference,
    ): Promise<void> {
        for (const [mode, group] of Map.groupBy(permissions, (each) => each.mode ?? "allowed")) {
            const access = await this.authorizer.resolve(this.snapshot, scope, this.context(), {
                isApproved: mode === "approval",
                within: this.within,
            });
            const given = group.map((permission) => ({
                permission,
                listed: this.authorizer.schema.gives(permission, object),
            }));

            // require a permission the schema cannot list by a role or as a manager
            const unlisted = given.filter(({ listed }) => listed === undefined);
            const isManager = unlisted.length > 0 && (await this.#isManager(access));
            const missing = unlisted.find(
                ({ permission }) =>
                    !access.grantsAll(permission, object) ||
                    (!isManager && !access.includes(permission, object)),
            );
            if (missing !== undefined) {
                const reference = RolePermission.reference(missing.permission);
                throw AccessError.of(
                    "AUTHORITY_DENIED",
                    `role permission '${reference}' is forbidden: the caller does not have it in '${scope}'`,
                );
            }

            // require the listed ones on the object
            const concrete = given.flatMap(({ listed }) => listed ?? []);
            await this.authorizer.require(this.snapshot, concrete, object, access);
        }
    }

    /** Report whether the caller manages an access's scope by a relation. */
    async #isManager(access: Access): Promise<boolean> {
        // leave a scope whose type has no such permission
        const [scope] = access.scopes;
        if (scope === undefined) {
            return false;
        }
        const permission = { packageId: scope.packageId, type: scope.type, name: "manage" };
        if (!this.authorizer.schema.declares(permission)) {
            return false;
        }

        // decide it without the caller's roles
        const related = await access.related(this.snapshot);
        const decision = await this.authorizer.check(this.snapshot, permission, scope, related);

        return decision.isAllowed;
    }

    /** Refuse a subject set outside an object's scope chain, unless its rows live at this home. */
    async #requireInChain(
        object: ObjectReference,
        subject: Subject | undefined,
        chain: readonly string[],
    ): Promise<void> {
        const isOutside =
            subject?.relation !== undefined &&
            subject.scope !== "*" &&
            ![Scope.universe.id, object.scope, ...chain].includes(subject.scope);
        if (isOutside && !(await this.authorizer.chain.isHome(this.snapshot, subject.scope))) {
            throw AccessError.of(
                "SUBJECT_OUTSIDE_CHAIN_DENIED",
                `subject '${subject.type}#${subject.relation}' in '${subject.scope}' is forbidden: outside the scope chain of '${object.scope}'`,
            );
        }
    }

    /** Require the grant permission and every permission of a bound role, returning its scope. */
    async authorizeGrant(request: RelationshipFields): Promise<string> {
        // write only a relationship stored here
        const placed = await this.authorizer.requireRelationship(this.transaction, request);

        // require the relation's grant permission to grant it
        const scope = this.authorizer.chain.governingScope(request.object);
        const access = await this.resolve(scope);
        const role = "role" in request ? request.role : undefined;

        // refuse a subject set outside the object's scope chain, unless its rows live at this home
        const chain = access.scopes.map((link) => link.id);
        await this.#requireInChain(request.object, request.subject, chain);
        const relation = this.#grantPermission(request.object, Authorization.#relation(request));
        await this.authorizer.require(this.snapshot, [relation], request.object, access);

        // prevent escalation: bind only scope chain roles whose permissions the caller has at their approvals
        const grants = role === undefined ? undefined : access.grants.get(role);
        if (role !== undefined && grants === undefined) {
            throw AccessError.of("ROLE_NOT_FOUND", "role not found");
        }
        await this.#requirePermissions(scope, grants?.permissions ?? [], request.object);

        // require ownership to bind a role granting everything
        if (
            grants?.isOwner === true &&
            !(await this.authorizer.isOwner(this.snapshot, request.object, access))
        ) {
            throw AccessError.of(
                "OWNER_DENIED",
                "role granting everything is forbidden: owners only",
            );
        }

        return placed;
    }

    /** Report whether a role goes to a person who has one on the object's scope already. */
    async isMemberOnly(request: RelationshipFields): Promise<boolean> {
        // leave out relations, sets, wildcards, principals of a scope, and roles on a scope itself
        const { object, subject } = request;
        const isScope = this.authorizer.schema.policy(object).definition.scope === true;
        if (
            !("role" in request) ||
            subject === undefined ||
            subject.relation !== undefined ||
            Subject.isWildcard(subject) ||
            !principal.user.is(subject) ||
            isScope
        ) {
            return false;
        }

        // resolve the person in the object's scope
        const scope = this.authorizer.chain.governingScope(object);
        const { now } = this.context();
        const access = await this.authorizer.resolveAssured(this.snapshot, scope, subject, now);

        return access.isMember();
    }

    /** Require a local object and the grant permission of a relationship. */
    async authorizeRevoke(
        request: RelationshipFields,
        record?: RecordImage<typeof accessRelationship>,
    ): Promise<void> {
        // write only a relationship stored here, and refuse a managed one outside its declaration until detached
        await this.authorizer.requireRelationship(this.transaction, request);
        if (record !== undefined) {
            Manager.requireChangeable(record, this.manager, "relationship");
        }

        // require the relation's grant permission
        await this.requireGrant(request.object, Authorization.#relation(request));
    }

    /** Require a local relationship naming the caller, and a grant that may change sharing. */
    async authorizeLeave(
        request: RelationshipFields,
        record: RecordImage<typeof accessRelationship>,
    ): Promise<void> {
        // write only a relationship stored here, and refuse a managed one outside its declaration
        await this.authorizer.requireRelationship(this.transaction, request);
        Manager.requireChangeable(record, this.manager, "relationship");

        // refuse a delegated caller whose grant leaves out sharing the object, whose row is unread
        const permission = this.#grantPermission(request.object, Authorization.#relation(request));
        const access = await this.resolve(this.authorizer.chain.governingScope(request.object));
        if (!access.allows(permission, { ...request.object, matches: () => false })) {
            await this.authorizer.require(this.snapshot, [permission], request.object, access);
        }
    }

    /** Require the permission granting a relation, or binding roles, on an object. */
    async requireGrant(object: ObjectReference, relation: string | undefined): Promise<void> {
        const scope = this.authorizer.chain.governingScope(object);
        const access = await this.resolve(scope);
        await this.authorizer.require(
            this.snapshot,
            [this.#grantPermission(object, relation)],
            object,
            access,
        );
    }

    /** Resolve the permission granting a relation, or binding roles, on an object. */
    #grantPermission(object: ObjectReference, relation: string | undefined): PermissionReference {
        // read the relation's grant, or the type's for a role binding
        const policy = this.authorizer.schema.policy(object);
        const grant =
            relation === undefined
                ? policy.definition.grantedBy
                : this.authorizer.relation(policy, relation).grantedBy;
        if (grant === undefined) {
            throw AccessError.of(
                "UNGRANTABLE_DENIED",
                "relationship is forbidden: cannot be granted",
            );
        }

        return policy.permission(grant);
    }

    /** Write some columns of a homed scope's record. */
    async #mark(
        object: ObjectReference,
        changes: Partial<SelectRecord<typeof Scope.table>>,
    ): Promise<void> {
        // require a scope homed here
        if (this.authorizer.schema.policy(object).definition.scope !== true) {
            throw AccessError.of(
                "SCOPE_REQUIRED",
                `scope is required: ${object.type} is not a scope`,
            );
        }
        await this.authorizer.chain.requireHome(this.transaction, object, object.id);

        // mark the scope's record
        const row = await this.transaction
            .read(Scope.table)
            .findFirst({ where: { scope: object.id } });
        if (row === undefined) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${object.id}' not found`);
        }
        await this.transaction.write({
            table: Scope.table,
            before: row,
            after: { ...row, ...changes },
        });
    }

    /** Read the relation a relationship relates through, absent for a role binding. */
    static #relation(request: RelationshipFields): string | undefined {
        return "relation" in request ? request.relation : undefined;
    }
}
