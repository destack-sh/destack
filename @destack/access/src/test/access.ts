import { and, eq, Table } from "@destack/db";
import { Transaction, type DatabaseConnection } from "@destack/db/database";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { Identifier, present } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship } from "../relationship/table.ts";
import type { GrantPermission } from "../grant/permission.ts";
import { AccessContext, Caller } from "../context/context.ts";
import type { Policy } from "../declare/policy.ts";
import { Grant, type Delegation } from "../grant/grant.ts";
import { accessGrant } from "../grant/table.ts";
import { WILDCARD } from "../declare/permission.ts";
import { principal } from "../declare/principal.ts";
import { Role, type RoleRequest } from "../role/role.ts";
import { Authorization, type AuthorizationEnvironment } from "../authorizer/authorization.ts";
import { Authorizer } from "../authorizer/authorizer.ts";

/** A database storing replicas of other packages' access, for tests of packages that follow one. */
export class TestAccess {
    /** The database storing the replicas. */
    readonly database: DatabaseConnection;
    /** The clock, randomness and crypto the rows take their identifiers and digests from. */
    readonly environment: AuthorizationEnvironment;
    /** The partition whose scopes' access the database homes, none when absent. */
    readonly partition: string | undefined;

    /** Store access in a database homing a partition, identified from an environment. */
    constructor(
        database: DatabaseConnection,
        environment: AuthorizationEnvironment,
        partition?: string,
    ) {
        this.database = database;
        this.environment = environment;
        this.partition = partition;
    }

    /** Record a scope below its containing scopes, partitioned as its type's policy declares. */
    async replicateScope(scope: ObjectReference, policy: Policy): Promise<void> {
        // TODO #Architecture: rows written here bypass the chain; follow a real universe instead,
        //  a SQLite image with Authorization.create, once it costs at most 5 ms per test

        // skip a scope the fixture recorded already
        const [recorded] = await this.database
            .select({ parent: Scope.table.parent, type: Scope.table.type })
            .from(Scope.table)
            .where(eq(Scope.table.scope, scope.id));
        if (recorded !== undefined) {
            if (recorded.parent !== scope.scope || recorded.type !== scope.type) {
                throw new TypeError(`scope '${scope.id}' is invalid: recorded elsewhere`);
            }
            return;
        }

        // read the ancestry and partition of the containing scope
        const [parent] =
            scope.scope === Scope.universe.id
                ? [{ ancestors: [], partition: Scope.universe.id }]
                : await this.database
                      .select({
                          ancestors: Scope.table.ancestors,
                          partition: Scope.table.partition,
                      })
                      .from(Scope.table)
                      .where(eq(Scope.table.scope, scope.scope));
        if (parent === undefined) {
            throw AccessError.of("SCOPE_NOT_FOUND", `scope '${scope.scope}' not found`);
        }

        // record the scope below it through the log, as its home's commit does
        const row = Table.complete(Scope.table, {
            scope: scope.id,
            parent: scope.scope,
            partition: policy.definition.partition === true ? scope.id : parent.partition,
            packageId: scope.packageId,
            type: scope.type,
            ancestors: scope.scope === Scope.universe.id ? [] : [scope.scope, ...parent.ancestors],
        });
        await this.database.commit(
            async (transaction) =>
                await transaction.write({ table: Scope.table, before: null, after: row }),
        );
    }

    /** Bind the owner role on a scope to an owner, as its home does. */
    async bindOwner(
        scope: ObjectReference,
        owner: Subject,
        now = this.environment.clock.now(),
    ): Promise<void> {
        // bind the owner role as the owner, refused outside the binding's home
        const authorizer = new Authorizer(
            [],
            [],
            this.partition === undefined ? {} : { partition: this.partition },
        );
        const context = () => AccessContext.of(Caller.of(owner), now);
        await Authorization.run(
            authorizer,
            this.database,
            context,
            this.environment,
            (authorization) => Role.bind(scope, Role.OWNER.id, owner, authorization),
        );
    }

    /** Bind the owner role on a replicated scope, as its parent's primary replicates it. */
    async replicateOwner(
        scope: ObjectReference,
        owner: Subject,
        now = this.environment.clock.now(),
    ): Promise<Identifier<"relationship">> {
        // TODO #Architecture: rows written here bypass the chain; follow a real universe instead,
        //  a SQLite image with Authorization.create, once it costs at most 5 ms per test
        const id = Identifier.create("relationship", this.environment);
        await this.database.transaction(
            async (transaction) =>
                await transaction.insert(accessRelationship).values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(
                            accessRelationship,
                            Relationship.encode({
                                id,
                                object: scope,
                                role: Role.OWNER.id,
                                subject: owner,
                                createdAt: now,
                                expiresAt: null,
                            }),
                        ),
                    ),
                ),
        );

        return id;
    }

    /** Define a role in a replicated scope and bind it to a subject on the scope, returning it. */
    async replicateRole(
        scope: ObjectReference,
        role: RoleRequest,
        subject: Subject,
        now = this.environment.clock.now(),
    ): Promise<string> {
        // TODO #Architecture: rows written here bypass the chain; follow a real universe instead,
        //  a SQLite image with Authorization.create, once it costs at most 5 ms per test

        // define the role with its permissions and bind it inside the scope, as the replica delivers them
        const transaction = await Transaction.open(this.database);
        const id = present(
            await Role.define(transaction, scope.id, role, now, null, this.environment),
            `the role ${role.name}`,
        );
        const relationship = Relationship.encode(
            {
                id: Identifier.create("relationship", this.environment),
                object: scope,
                role: id,
                subject,
                createdAt: now,
                expiresAt: null,
            },
            scope.id,
        );
        await transaction.write({
            table: accessRelationship,
            before: null,
            after: Table.complete(accessRelationship, relationship),
        });
        await transaction.commit();

        return id;
    }

    /** Write a relationship as a row in its scope, as declarations and replication do. */
    async relate(relationship: Relationship): Promise<void> {
        await this.database.transaction(async (transaction) => {
            const scope = await Relationship.scope(transaction.snapshot(), relationship);
            await transaction
                .insert(accessRelationship)
                .values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(accessRelationship, Relationship.encode(relationship, scope)),
                    ),
                );
        });
    }

    /** Relate a subject to an object in its scope, as a home access replica does. */
    async replicateRelationship(
        object: ObjectReference,
        relation: string,
        subject: Subject,
        now = this.environment.clock.now(),
    ): Promise<Identifier<"relationship">> {
        // TODO #Architecture: rows written here bypass the chain; follow a real universe instead,
        //  a SQLite image with Authorization.create, once it costs at most 5 ms per test
        const id = Identifier.create("relationship", this.environment);
        await this.database.transaction(
            async (transaction) =>
                await transaction.insert(accessRelationship).values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(
                            accessRelationship,
                            Relationship.encode({
                                id,
                                object,
                                relation,
                                subject,
                                createdAt: now,
                                expiresAt: null,
                            }),
                        ),
                    ),
                ),
        );

        return id;
    }

    /** Grant a delegate some of a principal's authority, as its home does, answering the grant. */
    async replicateGrant(
        delegator: Subject,
        delegate: Subject,
        permissions: readonly GrantPermission[],
        now = this.environment.clock.now(),
        id = Identifier.create("grant", this.environment),
        delegation: Delegation = "self",
    ): Promise<Grant> {
        // TODO #Architecture: rows written here bypass the chain; follow a real universe instead,
        //  a SQLite image with Authorization.create, once it costs at most 5 ms per test

        // write the grant
        const grant = Table.complete(accessGrant, {
            id,
            createdAt: now,
            scope: delegator.id,
            delegator: Subject.object(delegator),
            delegate: Subject.object(delegate),
            delegateSpaceId: Grant.spaceId(delegate),
            permissions: [...permissions],
            expiresAt: null,
            delegation,
        });

        // replace the parties' earlier grant in one transaction
        await this.database.transaction(async (transaction) => {
            await transaction
                .delete(accessGrant)
                .where(
                    and(
                        eq(accessGrant.delegatorType, delegator.type),
                        eq(accessGrant.delegatorId, delegator.id),
                        eq(accessGrant.delegateType, delegate.type),
                        eq(accessGrant.delegateId, delegate.id),
                    ),
                );
            await transaction
                .insert(accessGrant)
                .values(Table.completeRow(accessGrant, Table.values(accessGrant, grant)));
        });

        return grant;
    }

    /** Approve an installation in its space for some permissions there, as installing it does. */
    async approve(
        installation: Subject,
        permissions: readonly GrantPermission[] = [
            { permission: WILDCARD, scope: installation.scope },
        ],
    ): Promise<Grant> {
        const space = principal.space.reference(Scope.universe.id, installation.scope);

        return await this.replicateGrant(
            space,
            installation,
            permissions,
            undefined,
            undefined,
            "actors",
        );
    }

    /** Mark a replicated scope suspended or active again, as its home's suspension replicates. */
    async suspendReplica(scope: string, suspendedAt: number | null): Promise<void> {
        await this.database.transaction(
            async (transaction) =>
                await transaction
                    .update(Scope.table)
                    .set({ suspendedAt })
                    .where(eq(Scope.table.scope, scope)),
        );
    }
}
