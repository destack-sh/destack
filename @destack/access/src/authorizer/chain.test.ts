import { FOLLOWER_REVISION } from "@destack/sync/test";
import { TEST_START, testSimulation } from "@destack/test/world";
import { SimulatedClock } from "@destack/environment/simulation";
import { ChainParameters } from "./schema.ts";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { asc, eq, Key, Table, TABLE, and } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import {
    ObjectTypeReference,
    Scope,
    type Subject,
    ObjectReference,
    type Subscription,
    replicaKey,
} from "@destack/sync";
import { Replica, Feed } from "@destack/sync/dataflow";
import {
    accessGrant,
    AccessContext,
    Caller,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Authorization,
    Relationship,
    accessInvitation,
    Role,
    Invitation,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { accessTables, CHAIN_PUBLICATION } from "../replica/replica.ts";
import {
    account,
    accountTable,
    homeMappings,
    cell,
    item,
    node,
    policies,
    policy,
    policyTable,
    region,
    regionTable,
    space,
    spaceTable,
    fixtureDatabase,
    mappings,
} from "../test/fixture.ts";
import { TestAccess } from "../test/access.ts";
import { homePositions, openDatabase, userSubject } from "../test/database.ts";
import { Identifier, nth } from "@destack/schema";
import { TestDatabase } from "@destack/db/test";
import { principal } from "../declare/principal.ts";

/** The people of the fixed world, each a machine of both regions and a member. */
const PEOPLE = ["ada", "bea", "cyd", "dov"].map((id) => userSubject(id));

/** Each role a person may have in a region: none, its machine or its home. */
const ROLES = [undefined, "machine", "home"] as const;

/** Each set of regions the accounts may reside in: none, either or both. */
const RESIDENCES: readonly (readonly number[])[] = [[], [0], [1], [0, 1]];

/** One person for each role in each region and each membership. */
const MATRIX: readonly WorldPerson[] = ROLES.flatMap((first) =>
    ROLES.flatMap((second) =>
        [false, true].map((isMember) => ({
            subject: userSubject(
                `${first ?? "none"}-${second ?? "none"}-${isMember ? "member" : "guest"}`,
            ),
            roles: [first, second],
            isMember,
        })),
    ),
);

/** The fixed world: the accounts reside in both regions, as its people serve. */
const FIXED: WorldSpec = {
    residence: [0, 1],
    people: PEOPLE.map((subject) => ({ subject, roles: ["machine", "machine"], isMember: true })),
};

/** The space a generated world's replica is the home of, in the first account. */
const SPACE = "personal";

/** The chain of the space: the first account and the universe. */
const CHAIN = [SPACE, "account-0", Scope.universe.id];

/** The outside scopes of a target's chain: none. */
const OWN = { via: [], between: [] } as const;

test("replicate a chain in one replica", async () => {
    // insert an account and its space, both of alice, in the home database
    const home = await openDatabase();
    const app = await openDatabase();
    onTestFinished(async () => {
        await Promise.all([home.close(), app.close()]);
    });
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            authorizer,
            home.database,
            () => ({ ...home.alice, now: TEST_START }),
            app.environment,
            call,
        );
    await home.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) =>
        authorization.create(account.reference("universe", "account-1"), {
            owner: userSubject("alice"),
        }),
    );
    await home.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await owner((authorization) =>
        authorization.create(space.reference("account-1", "personal"), {
            owner: userSubject("alice"),
        }),
    );

    // require a value everywhere and in the account's spaces, and set one for the account only
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(policyTable).values([
                { id: "everywhere", scope: "universe", mode: "require", value: "on" },
                { id: "required", scope: "account-1", mode: "require", value: "on" },
                { id: "own", scope: "account-1", mode: "set", value: "off" },
            ]),
    );

    // follow every scope's access rows and propagated policies from the home database in one replica
    const feed = new Feed(home.database, [...accessTables, policyTable], {});
    const chain = ["personal", "account-1", "universe"];
    const followed = chainOf(
        app.authorizer,
        authorizer,
        "personal",
        "personal",
        chain,
        [policy.typeReference],
        OWN,
        chain,
    );
    await follow(app.database, followed, feed);

    // replicate the account's access row for row, and only the policies the account and the universe propagate
    expect([
        await replicated(app.database),
        await app.database.select().from(policyTable).orderBy(asc(policyTable.id)),
    ]).toEqual([
        await replicated(home.database),
        [
            { id: "everywhere", scope: "universe", mode: "require", value: "on" },
            { id: "required", scope: "account-1", mode: "require", value: "on" },
        ],
    ]);

    // follow a grant on the account, which lives in the universe beside the account's row, into the replica
    await owner((authorization) =>
        Relationship.grant(
            {
                object: account.reference("universe", "account-1"),
                relation: "member",
                subject: userSubject("carol"),
            },
            authorization,
        ),
    );
    await follow(app.database, followed, feed);
    expect(await replicated(app.database)).toEqual(await replicated(home.database));
});

test("leave a home's own scope row out of its chain", async () => {
    // insert an account and its space, both of alice, in the universe's database
    const home = await openDatabase();
    const app = await openDatabase();
    onTestFinished(async () => {
        await Promise.all([home.close(), app.close()]);
    });
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            authorizer,
            home.database,
            () => ({ ...home.alice, now: TEST_START }),
            app.environment,
            call,
        );
    await home.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) =>
        authorization.create(account.reference("universe", "account-1"), {
            owner: userSubject("alice"),
        }),
    );
    await home.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await owner((authorization) =>
        authorization.create(space.reference("account-1", "personal"), {
            owner: userSubject("alice"),
        }),
    );

    // follow the space's chain above it as its home, then record the home's own row and follow again
    const feed = new Feed(home.database, accessTables, {});
    const chain = ["personal", "account-1", "universe"];
    const followed = chainOf(app.authorizer, authorizer, "account-1", "personal", chain, [], OWN, [
        "account-1",
        "universe",
    ]);
    await follow(app.database, followed, feed);
    await new TestAccess(app.database, app.environment).replicateScope(
        space.reference("account-1", "personal"),
        space,
    );
    await follow(app.database, followed, feed);

    // replicate the scopes above the home, leaving its own row to it
    const keys = await app.database
        .select({ table: replicaKey.table, key: replicaKey.key })
        .from(replicaKey)
        .where(eq(replicaKey.table, Scope.table[TABLE].sqlName));
    expect({
        scopes: (await app.database.select().from(Scope.table)).map((row) => row.scope).toSorted(),
        keys: keys.map((row) => row.key).toSorted(),
    }).toEqual({
        scopes: ["account-1", "personal"],
        keys: [Key.name(Scope.table, { scope: "account-1" })],
    });
});

test("replicate a chain's relationships and grants", () => {
    // build the universe's chain replica of a space and of an outside follower
    const authorizer = new Authorizer(policies, homeMappings);
    const scoped = authorizer.chain.replicateChain(
        { name: `${CHAIN_PUBLICATION}:personal`, scope: Scope.universe.id, target: "personal" },
        {
            scopes: ["personal", "account-1", "universe"],
            local: [],
            replicated: [{ scope: Scope.universe.id, types: [] }],
            ...OWN,
        },
    );
    const outside = authorizer.chain.replicateChain(
        {
            name: `${CHAIN_PUBLICATION}:placement:via`,
            scope: Scope.universe.id,
            target: "placement",
        },
        {
            scopes: [],
            local: [],
            replicated: [{ scope: Scope.universe.id, types: [] }],
            via: ["account-1"],
            between: [],
        },
    );

    // read the chain objects' universe relationships, and the target's grants on its chain
    expect([
        [
            scoped.tables.includes(accessGrant),
            scoped.where.get(accessRelationship),
            scoped.where.get(accessGrant),
        ],
        [outside.tables.includes(accessGrant), outside.where.get(accessRelationship)],
    ]).toEqual([
        [
            true,
            [
                {
                    OR: [
                        { scope: { ne: "universe" } },
                        { object: { id: { in: ["universe", "personal", "account-1"] } } },
                    ],
                },
            ],
            [{ OR: [{ delegate: { scope: "personal" } }, { delegateSpaceId: "personal" }] }],
        ],
        [
            false,
            [
                {
                    OR: [
                        { scope: { ne: "universe" } },
                        { object: { id: { in: ["universe", "account-1"] } } },
                    ],
                },
            ],
        ],
    ]);
});

test("replicate every role permission", () => {
    // build a space's chain replica at the universe, the space homing nodes
    const authorizer = new Authorizer(policies, homeMappings);
    const chain = authorizer.chain.replicateChain(
        { name: `${CHAIN_PUBLICATION}:personal`, scope: Scope.universe.id, target: "personal" },
        {
            scopes: ["personal", "account-1", "universe"],
            local: [node.typeReference],
            replicated: [{ scope: Scope.universe.id, types: [] }],
            ...OWN,
        },
    );

    // read the role permissions by the replicated scope alone, with no condition on their types
    expect([chain.where.get(accessRolePermission), chain.scopes.get(accessRolePermission)]).toEqual(
        [undefined, [Scope.universe.id]],
    );
});

test("replicate outside chains and drop one", async () => {
    // open the home and app databases
    const home = await openDatabase();
    const app = await openDatabase();
    onTestFinished(async () => {
        await Promise.all([home.close(), app.close()]);
    });

    // store two accounts of alice with one member each in the home database
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            authorizer,
            home.database,
            () => ({ ...home.alice, now: TEST_START }),
            app.environment,
            call,
        );
    for (const [id, member] of [
        ["account-1", "carol"],
        ["account-2", "dave"],
    ] as const) {
        await home.database.insert(accountTable).values({ id, scope: "universe" });
        const object = account.reference("universe", id);
        await owner((authorization) =>
            authorization.create(object, { owner: userSubject("alice") }),
        );
        await owner((authorization) =>
            Relationship.grant(
                { object, relation: "member", subject: userSubject(member) },
                authorization,
            ),
        );
    }
    const feed = new Feed(home.database, [...accessTables, policyTable], {});

    // replicate both accounts' access rows and the universe's in one stream, stored at each scope by the one record
    const via = (accounts: readonly string[]) =>
        chainOf(app.authorizer, authorizer, Scope.universe.id, "placement", [], [], {
            via: accounts,
            between: [],
        });
    await follow(app.database, via(["account-1", "account-2"]), feed);
    const head = await home.database.log.position();
    const scopes = ["account-1", "account-2", "universe"];
    expect([await replicated(app.database), await homePositions(app.database, scopes)]).toEqual([
        await replicated(home.database),
        { "account-1": head, "account-2": head, universe: head },
    ]);

    // reshape the replica once the follower replicates only the first account, dropping the second's rows
    await follow(app.database, via(["account-1"]), feed);
    const homeRows = await replicated(home.database);
    expect([
        await replicated(app.database),
        Object.entries(await homePositions(app.database, scopes)).flatMap(([scope, position]) =>
            position === undefined ? [] : [scope],
        ),
    ]).toEqual([
        {
            scopes: homeRows.scopes.filter(isOutsideSecond),
            roles: homeRows.roles.filter(isOutsideSecond),
            permissions: homeRows.permissions,
            relationships: homeRows.relationships.filter(
                (row) => isOutsideSecond(row) && row.objectId !== "account-2",
            ),
        },
        ["account-1", "universe"],
    ]);
});

test("replicate scope rows", () => {
    // build the account's chain replica of its type and policies, at every source
    const storing = new Authorizer(policies, homeMappings);
    const relating = new Authorizer(policies, homeMappings, {
        tables: new Set(
            homeMappings.map((mapping) => mapping.table).filter((table) => table !== policyTable),
        ),
    });
    const chain = accountChainOf(storing, account.typeReference);

    // replicate the account's row everywhere, and policy rows from their source alone
    expect([
        chain.where.get(accountTable),
        chain.everywhere.has(accountTable),
        accountChainOf(storing, policy.typeReference).tables.includes(policyTable),
        accountChainOf(relating, policy.typeReference).tables.includes(policyTable),
    ]).toEqual([[{ id: { in: ["account-1"] } }], true, true, false]);
});

test("list types in one order for any order of declaration", () => {
    // map the same policies in both orders
    const options = { replicated: new Set([item]) };
    const first = new Authorizer(policies, homeMappings, options).schema;
    const second = new Authorizer(policies.toReversed(), homeMappings.toReversed(), options).schema;

    expect([second.local, second.replicated, second.scoped]).toEqual([
        first.local,
        first.replicated,
        first.scoped,
    ]);
});

test("read a shared table once", () => {
    // replicate node and cell rows, which share one table, via two outside scopes
    const authorizer = new Authorizer(policies, homeMappings, { replicated: new Set([item]) });
    const outside = authorizer.chain.replicateChain(
        {
            name: `${CHAIN_PUBLICATION}:placement:via`,
            scope: Scope.universe.id,
            target: "placement",
        },
        {
            scopes: [],
            local: [],
            replicated: [
                { scope: Scope.universe.id, types: [node.typeReference, cell.typeReference] },
            ],
            via: ["personal", "account-1"],
            between: [],
        },
    );

    // read the table once, without a condition, in both scopes
    expect([
        outside.tables.filter((table) => table === item).length,
        outside.where.has(item),
        outside.scopes.get(item),
    ]).toEqual([1, false, ["personal", "account-1"]]);
});

/** A replica a test follows, with the subscription it registers under. */
interface Followed {
    /** The follower's replica. */
    readonly replica: Replica;
    /** The source's replica of the same request. */
    readonly source: Replica;
    /** The subscription the follower registers. */
    readonly subscription: Subscription;
}

/** Build a chain replica of some scopes for a target at the follower and the source. */
function chainOf(
    follower: Authorizer,
    source: Authorizer,
    scope: string,
    target: string,
    scopes: readonly string[],
    types: ChainParameters["replicated"][number]["types"] = [],
    outside: Pick<ChainParameters, "via" | "between"> = OWN,
    replicating: readonly string[] = [scope],
): Followed {
    const request = {
        name: `${CHAIN_PUBLICATION}/${target}${outside.via.length === 0 ? "" : "/via"}`,
        scope,
        target,
    };
    const parameters = {
        scopes,
        local: [],
        replicated: replicating.map((each) => ({ scope: each, types })),
        ...outside,
    };

    return {
        replica: follower.chain.replicateChain(request, parameters),
        source: source.chain.replicateChain(request, parameters),
        subscription: {
            ...request,
            publication: CHAIN_PUBLICATION,
            parameters: {
                scopes: [...scopes],
                local: [],
                replicated: parameters.replicated.map((each) => ({
                    scope: each.scope,
                    types: each.types.map((type) => ({ ...type })),
                })),
                via: [...outside.via],
                between: [...outside.between],
            },
            revision: FOLLOWER_REVISION,
        },
    };
}

/** Build the chain replica of account-1 for the personal space, replicating one type. */
function accountChainOf(authorizer: Authorizer, type: ObjectTypeReference) {
    return authorizer.chain.replicateChain(
        { name: CHAIN_PUBLICATION, scope: "account-1", target: "personal" },
        {
            scopes: ["personal", "account-1", "universe"],
            local: [],
            replicated: [{ scope: "account-1", types: [type] }],
            ...OWN,
        },
    );
}

/** Apply a source's pages to the follower until it is at the source's head. */
async function follow(database: DatabaseConnection, followed: Followed, feed: Feed): Promise<void> {
    // resume from the replica's position, snapshotting anew once it reflects other outside scopes
    const { replica, source, subscription } = followed;
    const options = {
        subscription,
        audience: "contained" as const,
        direction: "pull" as const,
        isHome: () => false,
        clock: new SimulatedClock(TEST_START),
    };
    await replica.register(database, options);
    const { after, previous } = await replica.resume(database, subscription);

    // read the pages up to the source's head and apply them in order
    const head = await feed.database.log.position();
    const pages = [];
    for await (const page of feed.subscribe(source.queries, after, AbortSignal.timeout(5000), {
        isMoved: previous !== undefined,
    })) {
        pages.push(page);
        if (page.complete && page.position.sequence >= head.sequence) {
            break;
        }
    }
    await Array.fromAsync(replica.apply(database, pages, options));
}

/** Read a database's relationships in key order. */
async function relationshipsOf(database: DatabaseConnection) {
    const rows = await database
        .select()
        .from(accessRelationship)
        .orderBy(asc(accessRelationship.id));

    return rows.map((row) => Table.record(accessRelationship, row));
}

/** Report whether a row lives outside the second account. */
function isOutsideSecond(row: { readonly scope: string }): boolean {
    return row.scope !== "account-2";
}

/** Read the decision rows of the account and the space, skipping node relationships. */
async function replicated(database: DatabaseConnection) {
    // read each decision table in key order
    const related = await database
        .select()
        .from(accessRelationship)
        .orderBy(asc(accessRelationship.id));

    return {
        scopes: await database.select().from(Scope.table).orderBy(asc(Scope.table.scope)),
        roles: await database.select().from(accessRole).orderBy(asc(accessRole.id)),
        permissions: await database
            .select()
            .from(accessRolePermission)
            .orderBy(asc(accessRolePermission.id)),
        relationships: related.filter((row) => row.objectType !== node.name),
    };
}

test.each(RESIDENCES.map((residence) => [residence.join(" and ") || "none", residence] as const))(
    "decide who serves an account that resides in regions: %s",
    async (_name, residence) => {
        // decide every person of the matrix at the home and in the space's replica
        const refuted: unknown[] = [];
        const world = await openWorld({ residence, people: MATRIX });
        for (const person of MATRIX) {
            const expected = person.roles.some(
                (role, index) => role !== undefined && residence.includes(index),
            );
            const decided = [
                await serves(world.home, person.subject),
                await serves(world.app, person.subject),
            ];
            if (decided.some((each) => each !== expected)) {
                refuted.push({ person: person.subject.id, expected, decided });
            }
        }

        // decide by the rule everywhere, at the home and in the replica alike
        expect(refuted).toEqual([]);
    },
);

test("revoke a server in the replica", async () => {
    // let ada serve the first account as the server of the region it resides in
    const world = await openWorld(FIXED);
    const ada = nth(PEOPLE, 0);
    const before = await serves(world.app, ada);

    // remove her as the region's server at the home and follow the universe's chain again
    await world.home.database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.subjectId, ada.id)),
    );
    await world.follow(Scope.universe.id);

    // refuse her in the replica, which stores no relationship of hers
    expect([
        before,
        await serves(world.app, ada),
        await relationships(world.app.database, ada),
    ]).toEqual([true, false, []]);
});

test("replicate one chain among thousands", async () => {
    // store 2,000 other regions with a server and 2,000 other accounts with a member at the home
    const world = await openWorld(FIXED, async (fixture) => {
        const now = TEST_START;
        const others = Array.from({ length: 2000 }, (_, index) => index);
        await fixture.database
            .insert(regionTable)
            .values(others.map((index) => ({ id: `other-${index}` })));
        const rows = others.flatMap((index) => [
            Relationship.encode({
                id: Identifier.create("relationship", fixture.environment),
                object: region.reference(Scope.universe.id, `other-${index}`),
                relation: "machine",
                subject: userSubject(`server-${index}`),
                createdAt: now,
                expiresAt: null,
            }),
            Relationship.encode({
                id: Identifier.create("relationship", fixture.environment),
                object: account.reference(Scope.universe.id, `account-other-${index}`),
                relation: "member",
                subject: userSubject(`member-${index}`),
                createdAt: now,
                expiresAt: null,
            }),
        ]);

        // relate the people otherwise, whom the chain lists directly, and its regions otherwise
        const unnamed = [
            ...PEOPLE.map((person) => ({
                object: person,
                relation: "friend",
                subject: userSubject("zed"),
            })),
            ...[0, 1].map((index) => ({
                object: region.reference(Scope.universe.id, `region-${index}`),
                relation: "home",
                subject: userSubject("zed"),
            })),
        ];
        rows.push(
            ...unnamed.map((related) =>
                Relationship.encode({
                    id: Identifier.create("relationship", fixture.environment),
                    ...related,
                    createdAt: now,
                    expiresAt: null,
                }),
            ),
        );

        // insert them in batches below PostgreSQL's 65,535 bound parameters, 21 per row
        for (let start = 0; start < rows.length; start += 1000) {
            await fixture.database.transaction(
                async (transaction) =>
                    await transaction
                        .insert(accessRelationship)
                        .values(
                            rows
                                .slice(start, start + 1000)
                                .map((each) =>
                                    Table.completeRow(
                                        accessRelationship,
                                        Table.values(accessRelationship, each),
                                    ),
                                ),
                        ),
            );
        }
    });

    // replicate the relationships of the chain and of the objects whose sets it lists, over 4,000
    const homeRows = await relationshipsOf(world.home.database);
    const chained = homeRows.filter((row) => CHAIN.includes(row.object.id));
    const sets = new Set(
        chained.flatMap((row) =>
            row.subject.relation === undefined ? [] : [ObjectReference.key(row.subject)],
        ),
    );
    const expected = homeRows.filter(
        (row) => CHAIN.includes(row.object.id) || sets.has(ObjectReference.key(row.object)),
    );
    const remaining = await relationshipsOf(world.app.database);
    expect([
        remaining.map((row) => row.id),
        homeRows.length > 4000,
        sets.size > 0,
        expected.length < 40,
    ]).toEqual([expected.map((row) => row.id), true, true, true]);
});

/** A generated world of regions, accounts and a space, at a home and the space's replica. */
interface World {
    /** The home database deciding everything. */
    readonly home: Side;
    /** The space's database, replicating the chain above it. */
    readonly app: Side;
    /** Follow one scope of the space's chain to the home's head. */
    readonly follow: (scope: string) => Promise<void>;
}

/** How a world relates its people: the regions its accounts reside in and each person's roles. */
interface WorldSpec {
    /** The regions the accounts reside in, by index. */
    readonly residence: readonly number[];
    /** The people, each with a role in each region and a membership of the accounts. */
    readonly people: readonly WorldPerson[];
}

/** A person of a world: a role in each region and a membership of the accounts. */
interface WorldPerson {
    /** The person. */
    readonly subject: Subject;
    /** The role in each region by index, absent for none. */
    readonly roles: readonly ("machine" | "home" | undefined)[];
    /** Whether the person is a member of the accounts. */
    readonly isMember: boolean;
}

/** A database and the authorizer deciding over it. */
interface Side {
    /** The database. */
    readonly database: DatabaseConnection;
    /** The authorizer. */
    readonly authorizer: Authorizer;
}

/** Open a world of two regions and two accounts as a spec relates its people. */
async function openWorld(
    spec: WorldSpec,
    populate: (home: TestAccess) => Promise<void> = async () => {},
): Promise<World> {
    // open the home and the space's database
    const home = await openDatabase();
    const app = await openDatabase(Scope.universe.id, home.simulation);
    onTestFinished(async () => {
        await Promise.all([home.close(), app.close()]);
    });
    const access = new TestAccess(home.database, app.environment);
    await populate(access);

    // store two regions, each person serving one as the role the spec gives it there
    for (const index of [0, 1]) {
        const id = `region-${index}`;
        await home.database.insert(regionTable).values({ id });
        for (const person of spec.people) {
            const role = person.roles[index];
            if (role !== undefined) {
                await access.replicateRelationship(
                    region.reference(Scope.universe.id, id),
                    role,
                    person.subject,
                );
            }
        }
    }

    // store two accounts residing in the spec's regions with its members, the space in the first
    for (const index of [0, 1]) {
        const id = `account-${index}`;
        const object = account.reference(Scope.universe.id, id);
        await home.database.insert(accountTable).values({ id, scope: Scope.universe.id });
        await access.replicateScope(object, account);
        for (const resided of spec.residence) {
            const servers = {
                ...region.reference(Scope.universe.id, `region-${resided}`),
                relation: "server",
            };
            await access.replicateRelationship(object, "resident", servers);
        }
        for (const person of spec.people.filter((each) => each.isMember)) {
            await access.replicateRelationship(object, "member", person.subject);
        }
    }
    await home.database.insert(spaceTable).values({ id: SPACE, account: "account-0" });
    await access.replicateScope(space.reference("account-0", SPACE), space);

    // follow the space's chain above it, then record the space as its home
    const authorizer = new Authorizer(policies, homeMappings);
    const feed = new Feed(home.database, [...accessTables, policyTable], {});
    const followScope = (scope: string) =>
        follow(app.database, chainOf(app.authorizer, authorizer, scope, SPACE, CHAIN), feed);
    await followScope("account-0");
    await followScope(Scope.universe.id);
    await new TestAccess(app.database, app.environment).replicateScope(
        space.reference("account-0", SPACE),
        space,
    );

    return {
        home: { database: home.database, authorizer },
        app: { database: app.database, authorizer: app.authorizer },
        follow: followScope,
    };
}

/** Decide whether a person serves the space's account, resolved in the space. */
async function serves(side: Side, person: Subject): Promise<boolean> {
    const snapshot = side.database.snapshot();
    const resolved = await side.authorizer.resolve(
        snapshot,
        SPACE,
        AccessContext.of(Caller.of(person), TEST_START),
    );
    const decided = await side.authorizer.check(
        snapshot,
        account.permission("serve"),
        account.reference(Scope.universe.id, "account-0"),
        resolved,
    );

    return decided.isAllowed;
}

/** Read the relationships of a subject a database stores. */
async function relationships(database: DatabaseConnection, subject: Subject): Promise<unknown[]> {
    return database
        .select()
        .from(accessRelationship)
        .where(eq(accessRelationship.subjectId, subject.id));
}

test("record scopes by partition", async () => {
    // create an account in the universe and a partitioning space in it
    const home = await openDatabase();
    onTestFinished(() => home.close());
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            new Authorizer(policies, homeMappings, { partition: Scope.universe.id }),
            home.database,
            () => ({
                ...home.alice,
                now: TEST_START,
            }),
            home.environment,
            call,
        );
    await home.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) =>
        authorization.create(account.reference("universe", "account-1"), {
            owner: userSubject("alice"),
        }),
    );
    await home.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await owner((authorization) =>
        authorization.create(space.reference("account-1", "personal"), {
            owner: userSubject("alice"),
        }),
    );

    // read the space in its partition and the account in the universe's
    const chain = await Scope.chain(home.database.snapshot(), "personal");
    expect(chain.map((link) => [link.object.id, link.partition])).toEqual([
        ["personal", "personal"],
        ["account-1", "universe"],
        ["universe", "universe"],
    ]);
});

test("store space access at home", async () => {
    // open the universe's partition, with an account and a space alice owns created in it
    const universe = await openDatabase();
    onTestFinished(() => universe.close());
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            new Authorizer(policies, homeMappings, { partition: Scope.universe.id }),
            universe.database,
            () => ({ ...universe.alice, now: TEST_START }),
            universe.environment,
            call,
        );
    await universe.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) =>
        authorization.create(account.reference("universe", "account-1"), {
            owner: userSubject("alice"),
        }),
    );
    await universe.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    const personal = space.reference("account-1", "personal");
    await owner((authorization) => authorization.create(personal, { owner: userSubject("alice") }));

    // bear the space in its partition below its replicated account
    const partition = await openDatabase();
    onTestFinished(() => partition.close());
    await new TestAccess(partition.database, partition.environment).replicateScope(
        account.reference("universe", "account-1"),
        account,
    );
    await partition.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    const home = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            new Authorizer(policies, homeMappings, { partition: "personal" }),
            partition.database,
            () => ({ ...partition.alice, now: TEST_START }),
            partition.environment,
            call,
        );
    await home((authorization) => authorization.receive(personal, ["account-1"]));

    // make bob an owner beside the space's row, and refuse the same at its home
    const ownBob = { object: personal, role: Role.OWNER.id, subject: userSubject("bob") };
    const granted = await owner((authorization) => Relationship.grant(ownBob, authorization));
    const refused = await refusal(
        home((authorization) => Relationship.grant(ownBob, authorization)),
    );

    // record the space in its partition below the account, its owners bound beside its row alone
    const chain = await Scope.chain(partition.database.snapshot(), "personal");
    expect({
        granted: granted.subject,
        refused,
        chain: chain.map((link) => [link.object.id, link.partition]),
        home: await owners(partition.database),
        universe: await owners(universe.database),
    }).toEqual({
        granted: userSubject("bob"),
        refused: [
            "FORBIDDEN",
            "ACCESS_DENIED",
            "access of space 'personal' is forbidden: scope 'account-1' has its home in another database",
        ],
        chain: [
            ["personal", "personal"],
            ["account-1", "universe"],
            ["universe", "universe"],
        ],
        home: [],
        universe: ["alice", "bob"],
    });

    // remove the space beside its row: its scope row and its own access go, its home keeps its scope
    await owner((authorization) => authorization.remove(personal));
    expect({
        universe: await Scope.read(universe.database.snapshot(), ["personal"]),
        owners: await owners(universe.database),
        home: (await Scope.read(partition.database.snapshot(), ["personal"])).length,
    }).toEqual({ universe: [], owners: [], home: 1 });
});

test("forget removed scopes", async () => {
    // store an account of alice with a role bound to bob and an invitation for carol
    const universe = await openDatabase();
    onTestFinished(() => universe.close());
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            new Authorizer(policies, homeMappings, { partition: Scope.universe.id }),
            universe.database,
            () => ({ ...universe.alice, now: TEST_START }),
            universe.environment,
            call,
        );
    const object = account.reference("universe", "account-1");
    await universe.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) => authorization.create(object, { owner: userSubject("alice") }));
    const reader = await owner((authorization) =>
        Role.create(
            object,
            { name: "reader", description: "Reads", permissions: [] },
            authorization,
        ),
    );
    await owner((authorization) =>
        Relationship.grant({ object, role: reader.id, subject: userSubject("bob") }, authorization),
    );
    await owner((authorization) =>
        Invitation.create(
            {
                title: "Plans",
                relationship: { object, relation: "member", subject: userSubject("carol") },
            },
            authorization,
        ),
    );

    // remove the account's access, then create it again under the same identifier
    await owner((authorization) => authorization.remove(object));
    const removed = await stored(universe.database);
    await owner((authorization) => authorization.create(object, { owner: userSubject("alice") }));
    expect({ removed, recreated: await stored(universe.database) }).toEqual({
        removed: { relationships: [], roles: [], invitations: [], scopes: [] },
        recreated: {
            relationships: [[Role.OWNER.id, "alice"]],
            roles: [],
            invitations: [],
            scopes: ["account-1"],
        },
    });
});

/** Read account-1's access rows: the relationships and invitations on it, its roles and scope. */
async function stored(database: DatabaseConnection) {
    const relationshipRows = await database
        .select({ roleId: accessRelationship.roleId, subjectId: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(eq(accessRelationship.objectId, "account-1"));
    const roles = await database
        .select({ id: accessRole.id })
        .from(accessRole)
        .where(eq(accessRole.scope, "account-1"));
    const invitations = await database
        .select({ id: accessInvitation.id })
        .from(accessInvitation)
        .where(eq(accessInvitation.objectId, "account-1"));
    const scopes = await database
        .select({ scope: Scope.table.scope })
        .from(Scope.table)
        .where(eq(Scope.table.scope, "account-1"));

    return {
        relationships: relationshipRows.map((row) => [row.roleId, row.subjectId]),
        roles: roles.map((row) => row.id),
        invitations: invitations.map((row) => row.id),
        scopes: scopes.map((row) => row.scope),
    };
}

/** List the subjects bound to the owner role on the personal space, in order. */
async function owners(database: DatabaseConnection): Promise<string[]> {
    const rows = await database
        .select({ subjectId: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(
            and(
                eq(accessRelationship.objectId, "personal"),
                eq(accessRelationship.roleId, Role.OWNER.id),
            ),
        )
        .orderBy(asc(accessRelationship.subjectId));

    return rows.map((row) => row.subjectId);
}

test("fence scopes for transfer", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const authorizer = new Authorizer(policies, mappings);

    // insert an account and a space inside it
    const access = new TestAccess(database, environment);
    await access.replicateScope(account.reference(Scope.universe.id, "account-a"), account);
    await access.replicateScope(space.reference("account-a", "space-a"), space);
    const context = AccessContext.of(
        Caller.of(principal.user.reference("universe", "alice")),
        1000,
    );
    const moved = async () =>
        await Promise.all(
            ["account-a", "space-a"].map(
                async (scope) =>
                    (await authorizer.resolve(database.snapshot(), scope, context)).moved,
            ),
        );

    // move the account and the space below it once fenced, and neither once unfenced
    await database.commit((transaction) =>
        Scope.fence(transaction, "account-a", "machine-b", 2000),
    );
    expect(await moved()).toEqual([
        { scope: "account-a", machine: "machine-b" },
        { scope: "account-a", machine: "machine-b" },
    ]);
    await database.commit((transaction) => Scope.unfence(transaction, "account-a"));
    expect(await moved()).toEqual([undefined, undefined]);

    // refuse fencing a scope the database does not store
    expect(
        await refusal(
            database.commit((transaction) =>
                Scope.fence(transaction, "account-z", "machine-b", 2000),
            ),
        ),
    ).toEqual(["NOT_FOUND", "SCOPE_NOT_FOUND", "scope 'account-z' not found"]);
});
