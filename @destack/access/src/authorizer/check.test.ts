import { TestDatabase } from "@destack/db/test";
import { Digest, found, nth, present, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { Scope, type Subject } from "@destack/sync";
import { asc, eq, type Row, sql, Table, type SQL } from "@destack/db";
import { ReadSet, type Snapshot } from "@destack/db/database";
import {
    anyone,
    principal,
    AccessContext,
    type PermissionReference,
    ANONYMOUS,
    ACCESS_PACKAGE_ID,
    Caller,
    Policy,
    resource,
    Contact,
    Relationship,
    accessRelationship,
    accessRole,
    accessRolePermission,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import {
    cell,
    entity,
    group,
    privateCell,
    privateNode,
    item,
    mappings,
    module3,
    node,
    policies,
    space,
    team,
    teamTable,
} from "../test/fixture.ts";
import { openFixture, sessionCredential } from "../test/database.ts";
import { TestAccess } from "../test/access.ts";
import { Check } from "./check.ts";
import { TupleCondition } from "./condition.ts";
import type { Access } from "./access.ts";
import { DECISIONS } from "../test/decisions.ts";
import { TableMapping } from "./mapping.ts";
import { relationship } from "../declare/principal.ts";
import { isListed, listRows } from "../test/listing.ts";

/** The number of random access models each dialect checks. */
const MODELS = 12;

/** The time every generated request happens at. */
const NOW = 1000;

/** Draw numbers from a seeded sequence. */
function random(seed: number) {
    let state = seed;

    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

/** Reference a user in the universe. */
function user(id: string): Subject {
    return principal.user.reference("universe", id);
}

/** Place a relationship's expiry after its creation, as the table requires. */
function lifetime(createdAt: number, expiresAt: number | null) {
    return {
        createdAt,
        expiresAt: expiresAt !== null && expiresAt <= createdAt ? null : expiresAt,
    };
}

/** Create a user scope row below a parent. */
function scopeRow(scope: string, parent: string, ancestors: string[], suspendedAt: number | null) {
    return Table.complete(Scope.table, {
        scope,
        parent,
        partition: Scope.universe.id,
        packageId: ACCESS_PACKAGE_ID,
        type: principal.user.name,
        ancestors,
        suspendedAt,
    });
}

/** Share a relationship through a link with this secret's digest, or directly. */
function linkSecretOf(linkDigest: Digest | null) {
    return linkDigest === null ? {} : { linkDigest };
}

/** Flag each row by whether it meets some conditions, a digit for each. */
function flags(conditions: readonly SQL[]): SQL<string> {
    const digits = conditions.map((each) => sql`CASE WHEN ${each} THEN '1' ELSE '0' END`);

    return sql<string>`${sql.join(digits, sql` || `)}`;
}

/** Decide some rows by their explanations. */
async function explained(
    authorizer: Authorizer,
    snapshot: Snapshot,
    permission: PermissionReference,
    access: Access,
    rows: readonly Row[],
): Promise<{ readonly permitted: ReadonlySet<number> }> {
    const mapping = authorizer.schema.requireMapping(permission);
    const explanations = await Promise.all(
        rows.map((row) =>
            authorizer.explain(
                snapshot,
                permission,
                mapping.policy.reference(
                    TableMapping.scope(mapping, row),
                    TableMapping.text(row, mapping.id),
                ),
                access,
            ),
        ),
    );

    return {
        permitted: new Set(
            explanations.flatMap(({ isAllowed }, position) => (isAllowed ? [position] : [])),
        ),
    };
}

test.each(
    (["rows", "a tree", "a private tree", "private cells"] as const).flatMap((over) =>
        Array.from({ length: MODELS }, (_, model) => [over, model] as const),
    ),
)("decide like permission queries over %s, model %i", async (over, model) => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, environment } = fixture;
    const snapshot = database.snapshot();

    // map the four models
    const inTree = mappings.map((mapping) =>
        mapping.policy === node ? { ...mapping, parent: "parent" } : mapping,
    );
    const inPrivateTree = inTree.map((mapping) =>
        mapping.policy === node
            ? { ...mapping, policy: privateNode, attributes: { protected: "protected" } }
            : mapping,
    );
    const inPrivateCells = mappings.map((mapping) =>
        mapping.policy === cell
            ? {
                  ...mapping,
                  policy: privateCell,
                  attributes: { protected: "protected" },
                  relations: { ...mapping.relations, parent: { column: "parent" } },
              }
            : mapping,
    );
    const authorizers = {
        rows: () => fixture.authorizer,
        "a tree": () => new Authorizer(policies, inTree),
        "a private tree": () =>
            new Authorizer(
                policies.map((policy) => (policy === node ? privateNode : policy)),
                inPrivateTree,
            ),
        "private cells": () =>
            new Authorizer(
                policies.map((policy) => (policy === cell ? privateCell : policy)),
                inPrivateCells,
            ),
    };
    const authorizer = authorizers[over]();

    // define a role that reads and edits nodes and reads cells across types
    const roleId = schema.identifier("role").parse("role-01996ab0-0000-7000-8000-000000000101");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRole).values({
                id: roleId,
                createdAt: 1,
                updatedAt: 1,
                scope: "personal",
                name: "editor",
                description: "Edits nodes",
            }),
    );
    const granted = [node.permission("read"), node.permission("write"), cell.permission("read")];
    for (const [position, permission] of granted.entries()) {
        await database.transaction(
            async (transaction) =>
                await transaction.insert(accessRolePermission).values({
                    id: schema
                        .identifier("role-permission")
                        .parse(`role-permission-01996ab0-0000-7000-8000-00000000020${position}`),
                    roleId,
                    scope: "personal",
                    ...permission,
                }),
        );
    }
    await database.insert(teamTable).values({ id: "t1", scope: "personal", member: "bob" });

    // add a node in the organization
    await database.insert(item).values({
        id: "o",
        scope: "org",
        owner: "alice",
        parent: null,
        row: 1,
        column: 1,
        locked: 0,
        team: 1,
        protected: 0,
    });

    // relate subjects through every relation shape, with and without a share link
    const subjects: Subject[] = [
        user("bob"),
        user("carol"),
        { ...principal.user.reference("*", "*") },
        { ...group.reference("personal", "g1"), relation: "member" },
        { ...team.reference("personal", "t1"), relation: "member" },
        Contact.subject(Contact.email("bob@example.test")),
        anyone.reference("*", "*"),
    ];
    const linkSecrets: (Digest | null)[] = [null, null, Digest.parse("c".repeat(64))];

    // call with the request attributes the policies' conditions read
    const attributes = {
        "first-row": 1,
        "last-row": 2,
        "first-column": 1,
        "last-column": 2,
        team: 1,
        phase: "write",
    };

    // call as users, members, anonymous callers, presenters of link secrets and actors under grants
    const agent = principal.installation.reference("personal", "agent");
    const client = principal.client.reference(Scope.universe.id, "client-bob");
    const granting = new TestAccess(database, environment);
    const toAgent = await granting.replicateGrant(
        user("bob"),
        agent,
        [{ permission: node.permission("write"), scope: "personal" }],
        1,
    );
    const toClient = await granting.replicateGrant(
        user("bob"),
        client,
        [{ permission: node.permission("read"), scope: "personal", objectId: "b" }],
        1,
    );
    const toOwner = await granting.replicateGrant(
        user("alice"),
        client,
        [{ permission: node.permission("read"), scope: "personal", objectId: "c" }],
        1,
    );
    const contexts: AccessContext[] = [
        {
            grants: [],
            permissions: [],
            subject: user("alice"),
            groups: [],
            now: NOW,
            attributes,
            actors: [],
            contacts: [],
            linkSecrets: [],
        },
        {
            grants: [],
            permissions: [],
            subject: user("bob"),
            groups: [],
            now: NOW,
            attributes,
            actors: [],
            contacts: [],
            linkSecrets: [],
        },
        {
            grants: [],
            permissions: [],
            subject: user("carol"),
            groups: [],
            now: NOW,
            attributes,
            actors: [],
            contacts: [],
            linkSecrets: [],
        },
        {
            grants: [],
            permissions: [],
            subject: ANONYMOUS,
            groups: [],
            now: NOW,
            attributes,
            actors: [],
            contacts: [],
            linkSecrets: [],
        },
        {
            grants: [],
            permissions: [],
            subject: ANONYMOUS,
            groups: [],
            now: NOW,
            attributes,
            actors: [],
            contacts: [],
            linkSecrets: ["c".repeat(64)],
        },
        {
            grants: [],
            permissions: [],
            subject: user("bob"),
            groups: [],
            now: NOW,
            attributes,
            request: "request-1",
            credential: {
                ...sessionCredential("1", NOW),
                assurance: { level: 2, authenticatedAt: NOW - 50 },
            },
            actors: [],
            contacts: [],
            linkSecrets: [],
        },
        {
            groups: [],
            subject: user("bob"),
            actors: [agent],
            grants: [toAgent.id],
            permissions: toAgent.permissions,
            now: NOW,
            attributes,
            contacts: [Contact.email("bob@example.test")],
            linkSecrets: [],
        },
        {
            groups: [],
            subject: user("bob"),
            actors: [client],
            now: NOW,
            attributes,
            grants: [toClient.id],
            permissions: toClient.permissions,
            contacts: [],
            linkSecrets: [],
        },
    ];

    // call as an owner whose client may read one node, and as a viewer of one by a subject set
    const narrow: AccessContext[] = [
        {
            groups: [],
            subject: user("alice"),
            actors: [client],
            now: NOW,
            attributes,
            grants: [toOwner.id],
            permissions: toOwner.permissions,
            contacts: [],
            linkSecrets: [],
        },
        {
            groups: [{ ...node.reference("personal", "c"), relation: "viewer" }],
            subject: user("bob"),
            actors: [],
            now: NOW,
            attributes,
            grants: [],
            permissions: [],
            contacts: [],
            linkSecrets: [],
        },
    ];
    const permissions: PermissionReference[] = [
        ...(["read", "write", "manage", "write-descendant"] as const).map((name) =>
            node.permission(name),
        ),
        cell.permission("read"),
        cell.permission("write"),
        entity.permission("write"),
        entity.permission("enter"),
        entity.permission("keep"),
    ];
    const assigned = [node.permission("visit"), node.permission("archive")];

    // compare the random model's grants with the permission queries
    const differing = new Map<string, number>();
    const draw = random(model + 1);
    const pick = <Value>(values: readonly Value[]) =>
        nth(values, Math.floor(draw() * values.length));
    await database.transaction(async (transaction) => await transaction.delete(accessRelationship));

    // place and maybe suspend the scope
    const isDeep = draw() < 0.5;
    const suspended = pick([null, null, "personal", "org"]);
    const suspendedAt = (scope: string) => (suspended === scope ? 1 : null);
    await database.transaction(async (transaction) => {
        await transaction.delete(Scope.table);
        await transaction
            .insert(Scope.table)
            .values(
                isDeep
                    ? [
                          scopeRow("org", Scope.universe.id, [], suspendedAt("org")),
                          scopeRow("personal", "org", ["org"], suspendedAt("personal")),
                          scopeRow("work", Scope.universe.id, [], null),
                      ]
                    : [
                          scopeRow("org", Scope.universe.id, [], suspendedAt("org")),
                          scopeRow("personal", Scope.universe.id, [], suspendedAt("personal")),
                          scopeRow("work", Scope.universe.id, [], null),
                      ],
            );
    });

    // bind roles anywhere on the chain
    const chain = await fixture.authorizer.resolve(snapshot, "personal", nth(contexts, 1));
    const bindable = [
        ...["a", "b", "c"].map((id) => node.reference("personal", id)),
        ...chain.scopes,
        Scope.universe,
    ];

    // relate random subjects to random nodes, groups and roles in one insert, skipping repeated tuples
    const related = Array.from({ length: 10 }, (_, position) => {
        const isBinding = draw() < 0.25;
        const isMembership = !isBinding && draw() < 0.2;

        const encoded = Relationship.encode({
            id: `relationship-01996ab0-0000-7000-8000-0000000003${String(position).padStart(2, "0")}`,
            object: isMembership
                ? group.reference("personal", "g1")
                : isBinding
                  ? pick(bindable)
                  : node.reference("personal", pick(["a", "b", "c"])),
            ...(isBinding
                ? { role: roleId }
                : {
                      relation: isMembership
                          ? "member"
                          : pick(["viewer", "editor", "subtree-editor"]),
                  }),
            subject: isMembership ? pick([user("bob"), user("carol"), agent]) : pick(subjects),
            ...lifetime(pick([1, 1, 1, NOW + 1]), pick([null, null, NOW, NOW + 1000])),
            ...(isMembership ? {} : linkSecretOf(pick(linkSecrets))),
        });

        // let half the roles people have on nodes count only while they are members
        const isShared = encoded.roleId !== null && encoded.object.type === node.definition.name;
        const isPerson = principal.user.is(encoded.subject) && encoded.subject.id !== "*";

        return { ...encoded, isMemberOnly: isShared && isPerson && draw() < 0.5 };
    });

    // open every other space to anyone by a role
    if (model % 2 === 1) {
        const open = {
            id: "relationship-01996ab0-0000-7000-8000-000000000399",
            object: nth(chain.scopes, 0),
            role: roleId,
            subject: anyone.reference("*", "*"),
            ...lifetime(1, null),
        };
        related.push({ ...Relationship.encode(open), isMemberOnly: false });
    }
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(accessRelationship)
                .values(
                    related.map((each) =>
                        Table.completeRow(
                            accessRelationship,
                            Table.values(accessRelationship, each),
                        ),
                    ),
                )
                .onConflictDoNothing(),
    );

    // decide rows with an equal one together as each alone
    const expectAlike = async (
        permission: PermissionReference,
        access: Access,
        rows: readonly (Row & { readonly id: string })[],
    ) => {
        const alike = rows.flatMap((row) => [row, { ...row, id: `${row.id}-2` }]);
        const decide = async (some: readonly Row[]) =>
            await new Check(authorizer, snapshot, access).decide(permission, some);
        const together = await decide(alike);
        const alone = await Promise.all(alike.map((row) => decide([row])));
        expect(alike.map((_, position) => together.permitted.has(position))).toEqual(
            alone.map(({ permitted }) => permitted.has(0)),
        );
    };

    // allow through grants what the queries allow, for each caller at once and permission
    const items = await database.select().from(item).orderBy(asc(item.id));
    const local = items.filter((row) => row.scope === "personal");
    const stored = await database
        .select()
        .from(accessRelationship)
        .orderBy(asc(accessRelationship.id));

    await Promise.all(
        contexts.map(async (context) => {
            const lists: string[] = [];
            const access = await authorizer.resolve(snapshot, "personal", context);

            // read each permission's candidates, and those for sure, in one query, every other caller's in the scope alone
            const linked = new Set(access.scopes.map((scope) => scope.id));
            const chained = items.filter((row) => linked.has(row.scope));
            const isHome = contexts.indexOf(context) % 2 === 1;
            const options = { source: item, isHome };
            const conditions = await Promise.all(
                (["some", "all"] as const).map((extent) =>
                    Promise.all(
                        permissions.map((permission) =>
                            authorizer.candidates(snapshot, [permission], access, extent, options),
                        ),
                    ),
                ),
            );

            const flagged = await database
                .select({
                    id: item.id,
                    scope: item.scope,
                    some: flags(nth(conditions, 0)),
                    all: flags(nth(conditions, 1)),
                })
                .from(item)
                .orderBy(asc(item.id));

            // compare the rows that each permission allows with its candidates
            for (const [index, permission] of permissions.entries()) {
                // decide the rows of the chain, and explain them for one permission of each model
                const { permitted: inHand } = await new Check(authorizer, snapshot, access).decide(
                    permission,
                    chained,
                );
                const { permitted } =
                    permission === permissions[model % permissions.length]
                        ? await explained(authorizer, snapshot, permission, access, chained)
                        : { permitted: inHand };

                // decide equal rows together as each alone, for one permission of each model
                if (permission === permissions[model % permissions.length]) {
                    await expectAlike(permission, access, chained);
                }

                const names = chained
                    .filter((row, position) => inHand.has(position) && row.scope === "personal")
                    .map((row) => row.id);
                for (const [position, row] of chained.entries()) {
                    const isMatched = inHand.has(position);
                    const listed = nth(flagged, items.indexOf(row));
                    const isWrong = isMatched
                        ? listed.some[index] !== "1"
                        : listed.all[index] === "1";
                    if ((!isHome || row.scope === "personal") && isWrong) {
                        differing.set(`listed ${permission.type}.${permission.name}`, 1);
                    }
                    const isPermitted = permitted.has(position);
                    if (isMatched !== isPermitted) {
                        const caller = contexts.indexOf(context);
                        const key = `${isMatched ? "too many" : "too few"} ${permission.type}.${permission.name} caller ${caller}`;
                        differing.set(key, (differing.get(key) ?? 0) + 1);
                    }
                }

                lists.push(names.join(""));
                // decide each object by key in memory as the listing query allows it, one node permission per model
                if (TestDatabase.target() === "sqlite" && permission === permissions[model % 4]) {
                    const decided = [];
                    for (const row of local) {
                        const target = node.reference("personal", row.id);
                        const decision = await authorizer.check(
                            snapshot,
                            permission,
                            target,
                            access,
                        );
                        if (decision.isAllowed) {
                            decided.push(row.id);
                        }

                        // check each decision just before its expiry
                        if (decision.until !== undefined) {
                            const before = { ...context, now: decision.until - 1 };
                            const later = await authorizer.resolve(snapshot, "personal", before);
                            const isEarlier = await isListed(
                                authorizer,
                                snapshot,
                                permission,
                                later,
                                item,
                                row.id,
                            );
                            expect({
                                model,
                                context,
                                permission,
                                row: row.id,
                                until: isEarlier,
                            }).toEqual({
                                model,
                                context,
                                permission,
                                row: row.id,
                                until: decision.isAllowed,
                            });
                        }
                    }
                    expect({ model, context, permission, decided }).toEqual({
                        model,
                        context,
                        permission,
                        decided: names,
                    });
                }
            }

            // allow visiting to whoever has a role on a node
            const [visited, archived] = await Promise.all(
                assigned.map(async (permission) => {
                    const { permitted } = await new Check(authorizer, snapshot, access).decide(
                        permission,
                        local,
                    );
                    const listed = await listRows(authorizer, snapshot, permission, access, item);
                    const ids = local
                        .filter((_, index) => permitted.has(index))
                        .map(({ id }) => id);
                    const own = listed.filter((row) => row["scope"] === "personal");
                    expect({ model, context, permission, ids }).toEqual({
                        model,
                        context,
                        permission,
                        ids: own.map((row) => row["id"]),
                    });

                    return new Set(ids);
                }),
            );
            const bound = new Set(
                stored.flatMap((row) =>
                    context.grants.length === 0 &&
                    row.roleId !== null &&
                    row.objectType === node.definition.name &&
                    row.subjectId !== "*" &&
                    (!row.isMemberOnly || access.isMember()) &&
                    access.authority.matches(Table.record(accessRelationship, row).subject) &&
                    new TupleCondition(Table.record(accessRelationship, row)).failure(
                        access.context,
                    ) === undefined
                        ? [row.objectId]
                        : [],
                ),
            );
            expect({ model, context, visited }).toEqual({
                model,
                context,
                visited: new Set(
                    local
                        .map(({ id }) => id)
                        .filter((id) => archived?.has(id) === true || bound.has(id)),
                ),
            });

            // decide reading the relationships in memory as their query does, through what each shares
            const read = relationship.permission("read");
            const queriedRelationships = (
                await listRows(authorizer, snapshot, read, access, accessRelationship)
            ).map((row) => row["id"]);
            const { permitted: matched } = await new Check(authorizer, snapshot, access).decide(
                read,
                stored,
            );
            expect({
                model,
                context,
                relationships: stored
                    .filter((_row, position) => matched.has(position))
                    .map((row) => row.id),
            }).toEqual({ model, context, relationships: queriedRelationships });

            // expect the recorded answers
            const seen = stored
                .filter((_row, position) => matched.has(position))
                .map((row) => row.id.slice(-2));
            const name = `${over}/${model}/${contexts.indexOf(context)}`;
            expect([name, `${lists.join("|")}|${seen.join(" ")}`]).toEqual([name, DECISIONS[name]]);
        }),
    );

    // expect the query to match exactly what the checks allow
    for (const context of narrow) {
        const access = await authorizer.resolve(snapshot, "personal", context);
        await expectAlike(node.permission("read"), access, local);
    }
    expect(Object.fromEntries(differing)).toEqual({});
});

test("decide equal rows by their identifiers", async () => {
    // give carol a role on a node
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer, environment, bob } = fixture;
    const access = new TestAccess(database, environment);
    const role = await access.replicateRole(
        space.reference("account-1", "personal"),
        { name: "visitor", description: "Visits", permissions: [node.permission("visit")] },
        user("dave"),
        1,
    );
    const binding = {
        id: "relationship-01996ab0-0000-7000-8000-000000000301",
        object: node.reference("personal", "c"),
        role,
        subject: user("carol"),
        ...lifetime(1, null),
    };
    await access.relate(binding);

    // resolve the role before it is unbound
    const visitor = await authorizer.resolve(database.snapshot(), "personal", {
        ...bob,
        subject: user("carol"),
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.subjectId, "carol")),
    );

    // read the entity of one name, which is its identifier
    const titled = new Policy(module3.package, {
        name: "entity",
        attributes: { title: "string" },
        permissions: { read: resource({ title: "a-1" }) },
    });
    const named = new Authorizer(
        policies.map((policy) => (policy === entity ? titled : policy)),
        mappings.map((mapping) =>
            mapping.policy === entity
                ? { ...mapping, policy: titled, attributes: { title: "id" }, relations: {} }
                : mapping,
        ),
    );

    // decide four nodes that differ by their identifiers alone
    const [row] = await database.select().from(item).where(eq(item.id, "c"));
    const rows = ["a-1", "b-1", "c", "d-1"].map((id) => ({ ...present(row, "the node"), id }));
    const snapshot = database.snapshot();
    const decide = async (rules: Authorizer, by: Access, permission: PermissionReference) => {
        const { permitted } = await new Check(rules, snapshot, by).decide(permission, rows);

        return rows.filter((_, position) => permitted.has(position)).map(({ id }) => id);
    };
    const reader = await named.resolve(snapshot, "personal", bob);
    expect({
        role: await decide(authorizer, visitor, node.permission("visit")),
        attribute: await decide(named, reader, titled.permission("read")),
    }).toEqual({ role: ["c"], attribute: ["a-1"] });
});

test("record the relationships on equal rows", async () => {
    // decide four equal nodes as an open follower does
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer, bob } = fixture;
    const [row] = await database.select().from(item).where(eq(item.id, "c"));
    const rows = ["a-1", "b-1", "c-1", "d-1"].map((id) => ({ ...present(row, "the node"), id }));
    const reads = new ReadSet();
    const snapshot = database.snapshot().recording(reads);
    const access = await authorizer.resolve(database.snapshot(), "personal", bob);
    await new Check(authorizer, snapshot, access).decide(node.permission("read"), rows);

    // share each of them, and one that is not shown
    const touched = ["a-1", "b-1", "c-1", "d-1", "e-1"].map((id) => {
        const shared = Relationship.encode({
            id: "relationship-01996ab0-0000-7000-8000-000000000301",
            object: node.reference("personal", id),
            relation: "viewer",
            subject: user("bob"),
            ...lifetime(1, null),
        });
        const values = Table.values(accessRelationship, shared);
        const after = Table.completeRow(accessRelationship, values);

        return reads.touches({ table: accessRelationship, before: null, after });
    });
    expect(touched).toEqual([true, true, true, true, false]);
});

test("match the chain's rows exactly", async () => {
    // place the personal scope below an organization
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;
    await database.transaction(async (transaction) => {
        await transaction.delete(Scope.table);
        await transaction
            .insert(Scope.table)
            .values([
                scopeRow("org", Scope.universe.id, [], null),
                scopeRow("personal", "org", ["org"], null),
            ]);
        await transaction.insert(item).values({
            id: "o",
            scope: "org",
            owner: "alice",
            parent: null,
            row: 1,
            column: 1,
            locked: 0,
            team: 1,
            protected: 0,
        });
    });

    // let bob read nodes by a role bound on the organization
    const roleId = schema.identifier("role").parse("role-01996ab0-0000-7000-8000-000000000401");
    const context: AccessContext = {
        grants: [],
        permissions: [],
        subject: user("bob"),
        groups: [],
        now: NOW,
        attributes: {},
        actors: [],
        contacts: [],
        linkSecrets: [],
    };
    const chain = await authorizer.resolve(database.snapshot(), "personal", context);
    const organization = found(new Map(chain.scopes.map((scope) => [scope.id, scope])), "org");
    await database.transaction(async (transaction) => {
        await transaction.insert(accessRole).values({
            id: roleId,
            createdAt: 1,
            updatedAt: 1,
            scope: "personal",
            name: "reader",
            description: "Reads nodes",
        });
        await transaction.insert(accessRolePermission).values({
            id: schema
                .identifier("role-permission")
                .parse("role-permission-01996ab0-0000-7000-8000-000000000402"),
            roleId,
            scope: "personal",
            ...node.permission("read"),
        });
        await transaction.insert(accessRelationship).values(
            Table.completeRow(
                accessRelationship,
                Table.values(
                    accessRelationship,
                    Relationship.encode({
                        id: "relationship-01996ab0-0000-7000-8000-000000000403",
                        object: organization,
                        role: roleId,
                        subject: user("bob"),
                        ...lifetime(1, null),
                    }),
                ),
            ),
        );
    });

    // match personal and org, not work
    const snapshot = database.snapshot();
    const access = await authorizer.resolve(snapshot, "personal", context);
    const permission = node.permission("read");
    const matching = await authorizer.candidates(snapshot, [permission], access, "some", {
        source: item,
    });
    const matched = await database
        .select({ id: item.id })
        .from(item)
        .where(matching)
        .orderBy(asc(item.id));
    const stored = await database.select().from(item).orderBy(asc(item.id));
    const chained = stored.filter((row) => row.scope !== "work");
    const { permitted } = await authorizer.checkRows(snapshot, permission, access, chained);
    expect({
        stored: stored.map((row) => `${row.scope}/${row.id}`),
        matched: matched.map((row) => row.id),
        checked: chained.filter((_row, position) => permitted.has(position)).map((row) => row.id),
    }).toEqual({
        stored: ["personal/a", "personal/b", "personal/c", "work/d", "org/o"],
        matched: ["a", "b", "c", "o"],
        checked: ["a", "b", "c", "o"],
    });
});

test("explain the roles that give a permission through another one", async () => {
    // explain deleting a node, which whoever may write it may do, to a visitor
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;
    const visitor = AccessContext.of(Caller.anonymous(), NOW);
    const { isAllowed, relations, roles } = await authorizer.explain(
        database.snapshot(),
        { ...node.permission("write"), name: "delete" },
        node.reference("personal", "c"),
        await authorizer.resolve(database.snapshot(), "personal", visitor),
    );
    expect({ isAllowed, relations, roles }).toEqual({
        isAllowed: false,
        relations: ["owner", "editor", "subtree-editor"],
        roles: ["Owner", "Editor"],
    });
});

test("explain grants", async () => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;

    // share a node with a link only its secret opens
    const linkDigest = Digest.parse("d".repeat(64));
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: "relationship-01996ab0-0000-7000-8000-000000000401",
                            object: node.reference("personal", "c"),
                            relation: "viewer",
                            subject: anyone.reference("*", "*"),
                            createdAt: 1,
                            expiresAt: null,
                            linkDigest,
                        }),
                    ),
                ),
            ),
    );

    // explain reading the node for a visitor without and with the link secret
    const explain = async (context: AccessContext) => {
        const access = await authorizer.resolve(database.snapshot(), "personal", context);
        const explanation = await authorizer.explain(
            database.snapshot(),
            node.permission("read"),
            node.reference("personal", "c"),
            access,
        );

        return explanation;
    };

    // expect the viewer link alone, which needs its secret, and what gives the permission
    const object = node.reference("personal", "c");
    const visitor: AccessContext = AccessContext.of(Caller.anonymous(), NOW);
    const grant = { kind: "relation", name: "viewer", object, subject: anyone.reference("*", "*") };
    const expected = {
        permission: node.permission("read"),
        object,
        relations: ["viewer", "auditor", "owner", "editor", "subtree-editor"],
        roles: ["Owner", "Viewer", "Commenter", "Editor"],
    };
    expect([
        await explain(visitor),
        await explain({ ...visitor, linkSecrets: [linkDigest] }),
    ]).toEqual([
        { ...expected, isAllowed: false, grants: [{ ...grant, failure: "linkDigest" }] },
        { ...expected, isAllowed: true, grants: [grant] },
    ]);
});
