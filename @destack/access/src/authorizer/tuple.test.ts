import { TestDatabase } from "@destack/db/test";
import { Digest, found, nth, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { Scope, type Subject } from "@destack/sync";
import { asc, type Row, sql, Table, type SQL } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import {
    anyone,
    principal,
    AccessContext,
    type PermissionReference,
    ANONYMOUS,
    ACCESS_PACKAGE_ID,
    Caller,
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
    limitedNode,
    item,
    mappings,
    node,
    policies,
    team,
    teamTable,
} from "../test/fixture.ts";
import { openFixture, sessionCredential } from "../test/database.ts";
import { TestAccess } from "../test/access.ts";
import type { ExplanationStep } from "./decision.ts";
import { Lookup } from "./lookup.ts";
import type { Access } from "./access.ts";
import { Reader, Tree } from "./tuple.ts";
import { relationship } from "../declare/principal.ts";
import { isListed, listRows } from "../test/listing.ts";

/** The number of random access models each dialect checks. */
const MODELS = 4;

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
function flags(conditions: readonly (SQL | undefined)[]): SQL<string> {
    const digits = conditions.map(
        (each) => sql`CASE WHEN ${each ?? sql`1 = 1`} THEN '1' ELSE '0' END`,
    );

    return sql<string>`${sql.join(digits, sql` || `)}`;
}

/** Decide some rows by their explained grants, apart from the query that decides them otherwise. */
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
            authorizer.explain(snapshot, permission, Reader.object(mapping, row), access),
        ),
    );

    return {
        permitted: new Set(
            explanations.flatMap(({ isAllowed }, position) => (isAllowed ? [position] : [])),
        ),
    };
}

test.each(["rows", "a tree", "a limited tree"] as const)(
    "decide like permission queries over %s",
    async (over) => {
        const fixture = await openFixture();
        onTestFinished(() => fixture.close());
        const { database, environment } = fixture;
        const snapshot = database.snapshot();

        // read roles on ancestors from the rows, through the tree, or through a tree with limits
        const inTree = mappings.map((mapping) =>
            mapping.policy === node ? { ...mapping, parent: "parent" } : mapping,
        );
        const inLimitedTree = inTree.map((mapping) =>
            mapping.policy === node
                ? { ...mapping, policy: limitedNode, attributes: { protected: "protected" } }
                : mapping,
        );
        const authorizer =
            over === "rows"
                ? fixture.authorizer
                : over === "a tree"
                  ? new Authorizer(policies, inTree)
                  : new Authorizer(
                        policies.map((policy) => (policy === node ? limitedNode : policy)),
                        inLimitedTree,
                    );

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
        const granted = [
            node.permission("read"),
            node.permission("write"),
            cell.permission("read"),
        ];
        for (const [position, permission] of granted.entries()) {
            await database.transaction(
                async (transaction) =>
                    await transaction.insert(accessRolePermission).values({
                        id: schema
                            .identifier("role-permission")
                            .parse(
                                `role-permission-01996ab0-0000-7000-8000-00000000020${position}`,
                            ),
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

        // compare each random model's grants with the permission queries, counting the allowed rows
        let allowedRows = 0;
        let shared = 0;
        const differing = new Map<string, number>();
        for (let model = 0; model < MODELS; model++) {
            const draw = random(model + 1);
            const pick = <Value>(values: readonly Value[]) =>
                nth(values, Math.floor(draw() * values.length));
            await database.transaction(
                async (transaction) => await transaction.delete(accessRelationship),
            );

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
                                  scopeRow(
                                      "personal",
                                      Scope.universe.id,
                                      [],
                                      suspendedAt("personal"),
                                  ),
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
                    subject: isMembership
                        ? pick([user("bob"), user("carol"), agent])
                        : pick(subjects),
                    ...lifetime(pick([1, 1, 1, NOW + 1]), pick([null, null, NOW, NOW + 1000])),
                    ...(isMembership ? {} : linkSecretOf(pick(linkSecrets))),
                });

                // let half the roles people have on nodes count only while they are members
                const isShared =
                    encoded.roleId !== null && encoded.object.type === node.definition.name;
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

            // allow through grants what the queries allow, for each caller at once and permission
            const items = await database.select().from(item).orderBy(asc(item.id));
            const local = items.filter((row) => row.scope === "personal");
            const stored = await database
                .select()
                .from(accessRelationship)
                .orderBy(asc(accessRelationship.id));

            const counts = await Promise.all(
                contexts.map(async (context) => {
                    let count = 0;
                    const access = await authorizer.resolve(snapshot, "personal", context);

                    // read each permission's candidates over the rows in one query
                    const linked = new Set(access.scopes.map((scope) => scope.id));
                    const chained = items.filter((row) => linked.has(row.scope));
                    const visibilities = await Promise.all(
                        permissions.map((permission) =>
                            authorizer.visibility(snapshot, permission, access, item),
                        ),
                    );
                    const homes = await Promise.all(
                        permissions.map((permission) =>
                            authorizer.candidates(snapshot, [permission], access, {
                                source: item,
                                isHome: true,
                            }),
                        ),
                    );
                    const flagged = await database
                        .select({
                            id: item.id,
                            scope: item.scope,
                            candidates: flags(visibilities.map(({ candidates }) => candidates)),
                            home: flags(homes),
                        })
                        .from(item)
                        .orderBy(asc(item.id));

                    // list the rows every permission allows: its candidates, each decided
                    for (const [index, permission] of permissions.entries()) {
                        const candidates = items.filter(
                            (_row, position) => nth(flagged, position).candidates[index] === "1",
                        );
                        const queried = candidates
                            .filter((row) => row.scope === "personal")
                            .map((row) => row.id);

                        // explain each row of the chain
                        const { permitted } = await explained(
                            authorizer,
                            snapshot,
                            permission,
                            access,
                            chained,
                        );
                        const allowed = chained
                            .filter(
                                (row, position) =>
                                    permitted.has(position) && row.scope === "personal",
                            )
                            .map((row) => row.id);

                        // count the rows of the chain the query matches and the judge refuses, or the reverse
                        const { permitted: inHand } = await new Lookup(
                            authorizer,
                            snapshot,
                            access,
                        ).decide(permission, chained);
                        for (const [position, row] of chained.entries()) {
                            const isMatched = inHand.has(position);
                            if (isMatched !== candidates.includes(row)) {
                                differing.set(`in hand ${permission.type}.${permission.name}`, 1);
                            }
                            const isPermitted = permitted.has(position);
                            const isHome = nth(flagged, items.indexOf(row)).home[index] === "1";
                            if (row.scope === "personal" && isHome !== isPermitted) {
                                differing.set(`home ${permission.type}.${permission.name}`, 1);
                            }
                            if (isMatched !== isPermitted) {
                                const caller = contexts.indexOf(context);
                                const key = `${isMatched ? "too many" : "too few"} ${permission.type}.${permission.name} caller ${caller}`;
                                differing.set(key, (differing.get(key) ?? 0) + 1);
                            }
                        }

                        count += allowed.length;
                        expect({ model, context, permission, allowed }).toEqual({
                            model,
                            context,
                            permission,
                            allowed: queried,
                        });

                        // decide each object by key in memory as the listing query allows it, one node permission per model
                        if (
                            TestDatabase.target() === "sqlite" &&
                            permission === permissions[model % 4]
                        ) {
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
                                    const later = await authorizer.resolve(
                                        snapshot,
                                        "personal",
                                        before,
                                    );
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
                                decided: queried,
                            });
                        }
                    }

                    // decide reading the relationships in memory as their query does, through what each shares
                    const read = relationship.permission("read");
                    const queriedRelationships = (
                        await listRows(authorizer, snapshot, read, access, accessRelationship)
                    ).map((row) => row["id"]);
                    const readable = await explained(authorizer, snapshot, read, access, stored);

                    // count the relationships its query matches and the checks refuse, or the reverse
                    const { permitted: matched } = await new Lookup(
                        authorizer,
                        snapshot,
                        access,
                    ).decide(read, stored);
                    for (const position of stored.keys()) {
                        const isMatched = matched.has(position);
                        if (isMatched !== readable.permitted.has(position)) {
                            const key = `${isMatched ? "too many" : "too few"} relationship.read caller ${contexts.indexOf(context)}`;
                            differing.set(key, (differing.get(key) ?? 0) + 1);
                        }
                    }
                    expect({
                        model,
                        context,
                        relationships: stored
                            .filter((_row, position) => readable.permitted.has(position))
                            .map((row) => row.id),
                    }).toEqual({ model, context, relationships: queriedRelationships });

                    return { count, shared: readable.permitted.size };
                }),
            );
            allowedRows += counts.reduce((total, counted) => total + counted.count, 0);
            shared += counts.reduce((total, counted) => total + counted.shared, 0);
        }

        // expect the query to match exactly what the checks allow
        expect(Object.fromEntries(differing)).toEqual({});

        // exercise grants
        expect([allowedRows > 100, shared > 0]).toEqual([true, true]);
    },
);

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
    const matching = await authorizer.candidates(snapshot, [permission], access, { source: item });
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

test("read intersections as supersets", async () => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());

    // read each cell's edit owners
    const { database, authorizer } = fixture;
    const rows = await database.select().from(item).orderBy(asc(item.id));
    const trees = await authorizer
        .reader(database.snapshot(), [])
        .trees(cell.permission("write"), rows);
    expect(trees.map((tree) => Tree.flatten(tree).map((grant) => grant.subject.id))).toEqual([
        ["alice", "universe"],
        ["alice", "universe"],
        ["alice", "universe"],
        ["alice", "universe"],
    ]);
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

        return { ...explanation, paths: explanation.paths.map(pathLine) };
    };

    // expect the viewer link alone, which needs its secret, and the paths of other subjects
    const object = node.reference("personal", "c");
    const tree = (isAllowed: boolean) => ({
        kind: "tuple",
        isAllowed,
        steps: [
            { kind: "permission", name: "read", object },
            { kind: "relation", name: "viewer", object },
        ],
        subject: anyone.reference("*", "*"),
        ...(isAllowed ? {} : { failure: "linkDigest" }),
    });
    const visitor: AccessContext = AccessContext.of(Caller.anonymous(), NOW);
    const paths = [
        "read node c / write node c / owner node c",
        "read node c / write node c / editor node c",
        "read node c / write node c / subtree-editor node c",
        "read node c / write node c / parent node b / write-descendant node b / owner node b",
        "read node c / write node c / parent node b / write-descendant node b / subtree-editor node b",
        "read node c / write node c / parent node b / write-descendant node b / owner universe universe",
        "read node c / write node c / parent node a / write-descendant node a / owner node a",
        "read node c / write node c / parent node a / write-descendant node a / subtree-editor node a",
        "read node c / write node c / parent node a / write-descendant node a / owner universe universe",
        "read node c / write node c / manage node c / owner node c",
        "read node c / write node c / manage node c / owner universe universe",
        "read node c / write node c / owner universe universe",
        "read node c / viewer node c",
        "read node c / auditor node c",
        "read node c / owner universe universe",
    ];
    expect([
        await explain(visitor),
        await explain({ ...visitor, linkSecrets: [linkDigest] }),
    ]).toEqual([
        {
            permission: node.permission("read"),
            object,
            isAllowed: false,
            tree: tree(false),
            paths,
            roles: ["Owner", "Viewer", "Commenter", "Editor"],
        },
        {
            permission: node.permission("read"),
            object,
            isAllowed: true,
            tree: tree(true),
            paths,
            roles: ["Owner", "Viewer", "Commenter", "Editor"],
        },
    ]);
});

/** Write an explained path on one line, a step by its name and object. */
function pathLine(steps: readonly ExplanationStep[]): string {
    return steps.map((step) => `${step.name} ${step.object.type} ${step.object.id}`).join(" / ");
}
