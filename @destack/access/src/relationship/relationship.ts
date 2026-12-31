import { Digest, Identifier, type UuidEnvironment, Instant, schema } from "@destack/schema";
import {
    Table,
    sql,
    type Comparable,
    type SQL,
    type RecordImage,
    type SelectRecord,
    type TableCondition,
} from "@destack/db";
import { accessRole, OWNER_ROLE } from "../role/table.ts";
import type { Authorization } from "../authorizer/authorization.ts";
import { ObjectReference, type ObjectTypeReference, AccessName, Subject } from "@destack/sync";
import type { Snapshot } from "@destack/db/database";
import { TupleCondition } from "../authorizer/condition.ts";
import { AccessError } from "../error/index.ts";
import { type LinkDigest, LinkSecret } from "./link.ts";
import { Manager } from "../manager/manager.ts";
import { accessRelationship, type RelationshipColumnMap, type RoleBinding } from "./table.ts";

/** A relationship as its row encodes it, before a creator, manager and revision apply. */
type EncodedRelationship = Omit<
    SelectRecord<typeof accessRelationship>,
    | "revision"
    | "createdBy"
    | "managerInstallationId"
    | "managerPackageId"
    | "managerName"
    | "managerObject"
    | "detachedAt"
    | "detachedFields"
>;

/** A relationship apart from its relation or role, which each kind of relationship extends. */
export const relationshipBase = schema.object({
    /** The stable relationship identifier. */
    id: schema.string().min(1),
    /** The related object. */
    object: ObjectReference,
    /** The subject, subject set or wildcard related to the object. */
    subject: Subject,
    /** The creation time in Unix milliseconds. */
    createdAt: Instant,
    /** The exclusive expiry time in Unix milliseconds, or null for no expiry. */
    expiresAt: Instant.nullable(),
    /** The digest of the link secret a request must present, for a share link. */
    linkDigest: Digest.exactOptional(),
});

/** The schema of a relationship: an object related to a subject by relation or role. */
const relationshipSchema = schema.union([
    relationshipBase.extend({
        /** The declared relation. */
        relation: AccessName,
    }),
    relationshipBase.extend({
        /** The bound role. */
        role: schema.string().min(1),
    }),
]);
/** An object related to a subject through a declared relation, or a bound role. */
export type Relationship = schema.Infer<typeof relationshipSchema>;

/** A relationship to write: through a declared relation, or binding a role. */
export type RelationshipRequest = {
    /** The related object. */
    readonly object: ObjectReference;
    /** The subject, subject set or wildcard. */
    readonly subject: Subject;
    /** Optional expiry in UTC epoch milliseconds. */
    readonly expiresAt?: number;
    /** The share link, whose secret its first relationship alone stores. */
    readonly link?: LinkDigest;
} & ({ readonly relation: string } | { readonly role: string });

/** An object related to a subject by a declared relation or bound role: schema and rows. */
export const Relationship = {
    /** The schema of a relationship. */
    schema: relationshipSchema,

    /** Write a relationship as a row in the scope it lives in, its object's by default. */
    encode(
        relationship: Relationship,
        scope = relationship.object.scope,
        link?: LinkDigest,
    ): EncodedRelationship {
        return {
            id: schema.identifier("relationship").parse(relationship.id),
            createdAt: relationship.createdAt,
            updatedAt: relationship.createdAt,
            scope,
            object: relationship.object,
            ...Relationship.viaColumns(relationship),
            subject: relationship.subject,
            expiresAt: relationship.expiresAt,
            isMemberOnly: false,
            linkDigest: relationship.linkDigest ?? null,
            linkSecret: link?.secret ?? null,
            objectKey: ObjectReference.key(relationship.object),
            subjectSetKey:
                relationship.subject.relation === undefined
                    ? null
                    : ObjectReference.key(relationship.subject),
        };
    },

    /** Read the scope a relationship lives in: a scope for its own role, else its object's. */
    async scope(
        reader: Pick<Snapshot, "read">,
        request: { readonly object: ObjectReference } & ({ relation: string } | { role: string }),
    ): Promise<string> {
        // read the bound role
        const { object } = request;
        if (!("role" in request)) {
            return Relationship.locate({ object });
        }
        const role = await reader
            .read(accessRole)
            .findFirst({ where: { id: schema.identifier("role").parse(request.role) } });
        if (role === undefined) {
            throw AccessError.of("ROLE_NOT_FOUND", "role not found");
        }

        return Relationship.locate({ object, role });
    },

    /** Locate a relationship: in the object for its own roles, else in the object's scope. */
    locate(place: {
        readonly object: ObjectReference;
        readonly role?: { readonly scope: string } | undefined;
    }): string {
        const { object, role } = place;

        return role?.scope === object.id ? object.id : object.scope;
    },

    /** Report whether a row lives inside its object, which binds the object's own role there. */
    isInside(row: Pick<RecordImage<typeof accessRelationship>, "scope" | "object">): boolean {
        return row.scope === row.object.id && row.object.scope !== row.object.id;
    },

    /** Match a row inside its object in SQL, as `isInside` decides it. */
    insideCondition(row: RelationshipColumnMap): SQL {
        return sql`(${row.scope} = ${row.objectId} AND ${row.objectScope} <> ${row.objectId})`;
    },

    /** Read a relationship from its row. */
    decode(row: RecordImage<typeof accessRelationship>): Relationship {
        return {
            id: row.id,
            object: row.object,
            ...Relationship.viaRelation(row),
            subject: row.subject,
            createdAt: row.createdAt,
            expiresAt: row.expiresAt,
            ...(row.linkDigest === null ? {} : { linkDigest: Digest.parse(row.linkDigest) }),
        };
    },

    /** Read the relationships on some objects as a snapshot shows them. */
    async readByObject(
        snapshot: Snapshot,
        objects: readonly ObjectReference[],
    ): Promise<RecordImage<typeof accessRelationship>[]> {
        const rows = await snapshot.select(
            accessRelationship,
            ["objectPackageId", "objectType", "objectScope", "objectId"],
            objects.map((object) => [object.packageId, object.type, object.scope, object.id]),
        );

        return rows.map((row) => Table.record(accessRelationship, row));
    },

    /** Read the relationships on the objects of a type in some scopes. */
    async readByObjectType(
        snapshot: Snapshot,
        type: { readonly packageId: string; readonly type: string },
        scopes: readonly string[],
    ): Promise<RecordImage<typeof accessRelationship>[]> {
        const rows = await snapshot.select(
            accessRelationship,
            ["objectPackageId", "objectType", "objectScope"],
            scopes.map((scope) => [type.packageId, type.type, scope]),
        );

        return rows.map((row) => Table.record(accessRelationship, row));
    },

    /** Read an object's relationships that match a relation or role and a subject exactly. */
    async read(
        reader: Pick<Snapshot, "read">,
        object: ObjectReference,
        match: {
            /** The declared relation, any by default. */
            readonly relation?: string;
            /** The bound role, any by default. */
            readonly role?: string;
            /** The one subject, subject set or wildcard with them, any by default. */
            readonly subject?: Subject;
        },
    ): Promise<RecordImage<typeof accessRelationship>[]> {
        // match the object, then each given field exactly
        const { relation, role, subject } = match;

        return reader.read(accessRelationship).findMany({
            where: {
                object,
                ...(relation === undefined ? {} : { relation }),
                ...(role === undefined ? {} : { roleId: schema.identifier("role").parse(role) }),
                ...(subject === undefined ? {} : { subject }),
            },
        });
    },

    /** Read some subjects' relationships: plain ones also by wildcard, sets exactly. */
    async readBySubject(
        snapshot: Snapshot,
        subjects: readonly Subject[],
    ): Promise<RecordImage<typeof accessRelationship>[]> {
        // list each possible relationship subject, with the wildcards that match plain subjects
        const wanted = new Map<string, readonly (string | null)[]>();
        for (const subject of subjects) {
            const isPlain = subject.relation === undefined;
            for (const scope of isPlain ? [subject.scope, "*"] : [subject.scope]) {
                for (const id of isPlain ? [subject.id, "*"] : [subject.id]) {
                    const tuple = [
                        subject.packageId,
                        subject.type,
                        scope,
                        id,
                        subject.relation ?? null,
                    ];
                    wanted.set(JSON.stringify(tuple), tuple);
                }
            }
        }

        // read the relationships of each wanted subject and relation
        const tuples = new Map(
            [...wanted.values()].map((tuple) => [
                JSON.stringify(tuple.slice(0, 4)),
                tuple.slice(0, 4),
            ]),
        );
        const rows = await snapshot.select(
            accessRelationship,
            ["subjectPackageId", "subjectType", "subjectScope", "subjectId"],
            [...tuples.values()],
        );

        return rows
            .filter((row) =>
                wanted.has(
                    JSON.stringify([
                        row.subjectPackageId,
                        row.subjectType,
                        row.subjectScope,
                        row.subjectId,
                        row.subjectRelation,
                    ]),
                ),
            )
            .map((row) => Table.record(accessRelationship, row));
    },

    /** Match the relationships to some subjects and their wildcards. */
    to(subjects: readonly Subject[]): TableCondition<typeof accessRelationship> {
        return {
            subject: {
                in: subjects.flatMap((subject) =>
                    subject.relation === undefined
                        ? [
                              subject,
                              { ...subject, scope: "*" },
                              { ...subject, id: "*" },
                              { ...subject, scope: "*", id: "*" },
                          ]
                        : [subject],
                ),
            },
        };
    },

    /** Match the relationships on one object, in the relationship table or one of its aliases. */
    on(object: ObjectReference, relationship: RelationshipColumnMap = accessRelationship): SQL {
        return sql`(
            ${relationship.objectPackageId} = ${object.packageId}
            AND ${relationship.objectType} = ${object.type}
            AND ${relationship.objectScope} = ${object.scope}
            AND ${relationship.objectId} = ${object.id}
        )`;
    },

    /** Match the rows with an encoded relationship's tuple, as the unique tuple compares them. */
    equal(row: EncodedRelationship): TableCondition<typeof accessRelationship> {
        return {
            object: row.object,
            relation: nullable(row.relation),
            roleId: nullable(row.roleId),
            subject: row.subject,
            linkDigest: nullable(row.linkDigest),
        };
    },

    /** Read whether a relationship row uses a relation or role, refusing neither or both. */
    viaRelation(
        row: Pick<RecordImage<typeof accessRelationship>, "relation" | "roleId"> & {
            readonly id: string;
        },
    ): { readonly relation: string } | { readonly role: string } {
        if (row.relation !== null && row.roleId === null) {
            return { relation: row.relation };
        } else if (row.roleId !== null && row.relation === null) {
            return { role: row.roleId };
        } else {
            throw new TypeError(
                `relationship '${row.id}' does not have exactly one relation or role`,
            );
        }
    },

    /** Read what a relationship relates through: its declared relation, or its bound role. */
    via(
        relationship: { readonly relation: string } | { readonly role: string },
    ): { readonly relation: string } | { readonly role: string } {
        return "relation" in relationship
            ? { relation: relationship.relation }
            : { role: relationship.role };
    },

    /** Write what a relationship relates through as its row's relation and role columns. */
    viaColumns(
        relationship: { readonly relation: string } | { readonly role: string },
    ): Pick<RecordImage<typeof accessRelationship>, "relation" | "roleId"> {
        return "relation" in relationship
            ? { relation: relationship.relation, roleId: null }
            : { relation: null, roleId: schema.identifier("role").parse(relationship.role) };
    },

    /** Decide whether a relationship binds a role. */
    isBinding(row: RecordImage<typeof accessRelationship>): row is RoleBinding {
        return row.roleId !== null;
    },

    /** Relate a subject to an object by a relation or bound role, as the caller may grant. */
    grant(request: RelationshipRequest, authorization: Authorization): Promise<Relationship> {
        return authorization.trace("relationship.grant", async () => {
            const relationship = await authorization.transaction.savepoint(async () => {
                const scope = await authorization.authorizeGrant(request);

                return Relationship.create(request, scope, authorization);
            });

            return relationship;
        });
    },

    /** Relate a subject to an object, or set the expiry of the same relationship. */
    touch(request: RelationshipRequest, authorization: Authorization): Promise<Relationship> {
        return authorization.trace("relationship.touch", async () => {
            return authorization.transaction.savepoint(async () => {
                // require a valid request and the grant
                const now = authorization.context().now;
                authorization.authorizer.validate(request, now);
                const scope = await authorization.authorizeGrant(request);

                // read the same relationship, whatever its expiry
                const expiresAt = request.expiresAt ?? null;
                const isMemberOnly = await authorization.isMemberOnly(request);
                const probe = Relationship.encode(
                    Relationship.of(request, now, authorization.environment),
                    scope,
                );
                const [existing] = await authorization.transaction
                    .read(accessRelationship)
                    .findMany({ where: Relationship.equal(probe), limit: 1 });

                // create it when missing
                if (existing === undefined) {
                    return Relationship.create(request, scope, authorization);
                }
                // keep it when its expiry and its person's membership match
                else if (
                    existing.expiresAt === expiresAt &&
                    existing.isMemberOnly === isMemberOnly
                ) {
                    return Relationship.decode(existing);
                }
                // set them otherwise, as its manager allows, advancing its revision
                else {
                    Manager.requireChangeable(existing, authorization.manager, "relationship");
                    const after = {
                        ...existing,
                        expiresAt,
                        isMemberOnly,
                        updatedAt: now,
                        revision: existing.revision + 1,
                    };
                    await authorization.transaction.write({
                        table: accessRelationship,
                        before: existing,
                        after,
                    });

                    return Relationship.decode(after);
                }
            });
        });
    },

    /** Revoke one relationship of an object as the caller may, its history left in the log. */
    revoke(
        object: ObjectReference,
        id: string,
        authorization: Authorization,
    ): Promise<Relationship> {
        return authorization.trace("relationship.revoke", async () => {
            return authorization.transaction.savepoint(async () => {
                // read the object's relationship
                const key = schema.identifier("relationship").parse(id);
                const row = await authorization.transaction.read(accessRelationship).findFirst({
                    where: {
                        object,
                        id: key,
                    },
                });
                if (!row) {
                    throw AccessError.of("RELATIONSHIP_NOT_FOUND", "relationship not found");
                }

                // require permission to revoke what it grants, and leave a required relationship
                const relationship = Relationship.decode(row);
                await authorization.authorizeRevoke(relationship, row);
                await requireReplaced(authorization, [{ row }], []);
                await authorization.transaction.write({
                    table: accessRelationship,
                    before: row,
                    after: null,
                });

                return relationship;
            });
        });
    },

    /** End the caller's own relationships with an object, through one role when given. */
    leave(
        object: ObjectReference,
        role: string | undefined,
        authorization: Authorization,
    ): Promise<readonly Relationship[]> {
        return authorization.trace("relationship.leave", async () => {
            return authorization.transaction.savepoint(async () => {
                // read the relationships naming the caller, leaving out those of its groups
                const { subject } = authorization.context();
                const rows = await Relationship.read(authorization.transaction.view(), object, {
                    subject,
                    ...(role === undefined ? {} : { role }),
                });
                if (rows.length === 0) {
                    throw AccessError.of("RELATIONSHIP_NOT_FOUND", "relationship not found");
                }

                // keep the last required one, such as the last owner's
                for (const row of rows) {
                    await authorization.authorizeLeave(Relationship.decode(row), row);
                }
                await requireReplaced(
                    authorization,
                    rows.map((row) => ({ row })),
                    [],
                );

                // end them
                for (const row of rows) {
                    await authorization.transaction.write({
                        table: accessRelationship,
                        before: row,
                        after: null,
                    });
                }

                return rows.map((row) => Relationship.decode(row));
            });
        });
    },

    /** Read a relationship's share link. */
    link(
        object: ObjectReference,
        id: string,
        authorization: Authorization,
    ): Promise<LinkSecret | undefined> {
        return authorization.trace("relationship.link", async () => {
            // read the object's relationship
            const key = schema.identifier("relationship").parse(id);
            const row = await authorization.transaction
                .read(accessRelationship)
                .findFirst({ where: { object, id: key } });
            if (!row) {
                throw AccessError.of("RELATIONSHIP_NOT_FOUND", "relationship not found");
            }

            // require the right to revoke it, as its secret opens the object
            await authorization.authorizeRevoke(Relationship.decode(row), row);

            return LinkSecret.from(row);
        });
    },

    /** Change an object's relationship in place. */
    change(
        id: string,
        request: RelationshipRequest,
        authorization: Authorization,
    ): Promise<Relationship> {
        return authorization.trace("relationship.change", async () => {
            return authorization.transaction.savepoint(async () => {
                // read the object's relationship
                const key = schema.identifier("relationship").parse(id);
                const row = await authorization.transaction
                    .read(accessRelationship)
                    .findFirst({ where: { object: request.object, id: key } });
                if (!row) {
                    throw AccessError.of("RELATIONSHIP_NOT_FOUND", "relationship not found");
                }

                // keep its link for anyone
                const kept =
                    request.link === undefined && Subject.isWildcard(request.subject)
                        ? LinkSecret.from(row)
                        : undefined;
                const changed = kept === undefined ? request : { ...request, link: kept };

                // authorize the change
                const context = authorization.context();
                authorization.authorizer.validate(changed, context.now);
                await authorization.authorizeRevoke(Relationship.decode(row), row);
                const scope = await authorization.authorizeGrant(changed);
                if (scope !== row.scope) {
                    throw AccessError.of(
                        "RELATIONSHIP_INVALID",
                        `relationship is invalid: its new role lives in '${scope}', not '${row.scope}'`,
                    );
                }
                await requireReplaced(authorization, [{ row }], [changed]);

                // update the row in place
                const relationship = {
                    ...Relationship.of(changed, context.now, authorization.environment),
                    id: row.id,
                    createdAt: row.createdAt,
                };
                await authorization.transaction.write({
                    table: accessRelationship,
                    before: row,
                    after: {
                        ...row,
                        ...Relationship.encode(relationship, scope, changed.link),
                        isMemberOnly: await authorization.isMemberOnly(changed),
                    },
                });

                return relationship;
            });
        });
    },

    /** Relate a subject to exactly the declared objects, leaving its other relationships. */
    declare(declaration: RelationshipDeclaration, authorization: Authorization): Promise<void> {
        return authorization.trace("relationship.declare", async () => {
            await authorization.transaction.savepoint(async () => {
                // read the subject's relationships
                const { scope, type, ids, relation, subject, stack } = declaration;
                const rows = await authorization.transaction.read(accessRelationship).findMany({
                    where: {
                        scope,
                        object: { packageId: type.packageId, type: type.type },
                        relation,
                        subject,
                    },
                });
                const managerOf = (id: string): Manager => ({
                    ...stack,
                    name: `${relation}/${type.type}/${id}`,
                });

                // revoke the declared ones no longer wanted
                const wanted = new Set(ids);
                for (const row of rows) {
                    const manager = managerOf(row.object.id);
                    if (!wanted.has(row.object.id) && Manager.manages(row, manager)) {
                        await Relationship.revoke(
                            row.object,
                            row.id,
                            authorization.applying(manager),
                        );
                    }
                }

                // grant the missing ones and manage the ones granted before
                for (const id of wanted) {
                    const manager = managerOf(id);
                    const applying = authorization.applying(manager);
                    const object = { ...type, scope, id };
                    const row = rows.find((each) => each.object.id === id);
                    // grant a missing one
                    if (row === undefined) {
                        await Relationship.grant({ object, relation, subject }, applying);
                    }
                    // manage one granted before, for as long as it is declared
                    else if (!Manager.manages(row, manager)) {
                        await applying.authorizeRevoke(Relationship.decode(row), row);
                        await authorization.transaction.write({
                            table: accessRelationship,
                            before: row,
                            after: {
                                ...row,
                                ...Manager.values(manager),
                                expiresAt: null,
                                updatedAt: authorization.context().now,
                                revision: row.revision + 1,
                            },
                        });
                    }
                }
            });
        });
    },

    /** Build a new relationship a request asks for, created at a time. */
    of(request: RelationshipRequest, now: number, environment: UuidEnvironment): Relationship {
        return {
            id: Identifier.create("relationship", environment),
            object: request.object,
            ...Relationship.via(request),
            subject: request.subject,
            createdAt: now,
            expiresAt: request.expiresAt ?? null,
            ...(request.link === undefined ? {} : { linkDigest: request.link.digest }),
        };
    },

    /** Read when a relationship ends, infinite for one without an expiry. */
    until({ expiresAt }: { readonly expiresAt: number | null }): number {
        return expiresAt ?? Number.POSITIVE_INFINITY;
    },

    /** Insert a valid relationship as the caller declares it, refusing a second unexpired one. */
    async create(
        request: RelationshipRequest,
        scope: string,
        authorization: Authorization,
    ): Promise<Relationship> {
        // build the relationship
        const context = authorization.context();
        authorization.authorizer.validate(request, context.now);
        const relationship = Relationship.of(request, context.now, authorization.environment);

        // refuse it while the same relationship lasts
        const row = {
            ...Relationship.encode(relationship, scope, request.link),
            createdBy: Subject.object(context.subject),
            isMemberOnly: await authorization.isMemberOnly(request),
            ...Manager.values(authorization.manager),
        };
        const [same] = await authorization.transaction
            .read(accessRelationship)
            .findMany({ where: Relationship.equal(row), limit: 1 });
        if (same !== undefined && TupleCondition.expiredAt(same, context) === undefined) {
            throw AccessError.of("RELATIONSHIP_EXISTS", "relationship already exists");
        }

        // delete the expired one
        if (same !== undefined) {
            await authorization.transaction.write({
                table: accessRelationship,
                before: same,
                after: null,
            });
        }

        // write the new one
        await authorization.transaction.write({
            table: accessRelationship,
            before: null,
            after: Table.complete(accessRelationship, row),
        });

        return relationship;
    },
};

/** The objects of a type a stack relates a subject to through a relation. */
export interface RelationshipDeclaration {
    /** The scope the relationships live in. */
    readonly scope: string;
    /** The type of the objects. */
    readonly type: ObjectTypeReference;
    /** The objects' identifiers. */
    readonly ids: readonly string[];
    /** The declared relation. */
    readonly relation: string;
    /** The subject of the relationships. */
    readonly subject: Subject;
    /** The installation and package declaring them. */
    readonly stack: Omit<Manager, "name">;
}

/** Refuse a replacement whose final set leaves an object without a required relationship. */
async function requireReplaced(
    authorization: Authorization,
    stale: readonly { readonly row: RecordImage<typeof accessRelationship> }[],
    added: readonly RelationshipRequest[],
): Promise<void> {
    const removed = new Set(stale.map(({ row }) => row.id));
    for (const { row } of stale) {
        // skip the relationships an object may lose
        const relationship = Relationship.decode(row);
        if (!authorization.authorizer.isRequired(relationship)) {
            continue;
        }

        // count what stays of the same relation or role, and what the replacement adds
        const via = row.relation === null ? { role: OWNER_ROLE.id } : { relation: row.relation };
        const kept = (
            await Relationship.read(authorization.transaction.view(), relationship.object, via)
        ).filter((same) => !removed.has(same.id));
        const key = ObjectReference.key(relationship.object);
        const replaced = added.filter(
            (request) =>
                ObjectReference.key(request.object) === key &&
                ("role" in request ? request.role === via.role : request.relation === via.relation),
        );

        // refuse leaving none
        if (kept.length === 0 && replaced.length === 0) {
            const name = row.relation ?? "owner";
            throw AccessError.of(
                "RELATIONSHIP_BLOCKED",
                `cannot remove '${name}' of ${relationship.object.type} '${relationship.object.id}': the last one`,
            );
        }
    }
}

/** Match a value, or a missing one for null. */
function nullable<Value extends Comparable>(
    value: Value | null,
): Value | { readonly isNull: true } {
    return value === null ? { isNull: true } : value;
}
