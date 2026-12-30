import { FOLLOWER_REVISION } from "@destack/sync/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { asc, eq } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Scope, type Subscription } from "@destack/sync";
import { Replica, Feed } from "@destack/sync/dataflow";
import { nth } from "@destack/schema";
import {
    AccessContext,
    Caller,
    principal,
    accessRelationship,
    Authorization,
    Relationship,
    Role,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { accessTables, CHAIN_PUBLICATION } from "./replica.ts";
import {
    account,
    accountTable,
    item,
    homeMappings,
    mappings,
    node,
    policies,
    policyTable,
    space,
    spaceTable,
} from "../test/fixture.ts";
import { homePositions, openDatabase, openFixture } from "../test/database.ts";
import { listRows } from "../test/listing.ts";

/** The owner of the account and the space. */
const alice = AccessContext.of(Caller.of(principal.user.reference("universe", "alice")), 1000);

/** A member of the account who has roles through the membership. */
const carol: AccessContext = {
    grants: [],
    permissions: [],
    subject: principal.user.reference("universe", "carol"),
    groups: [{ ...account.reference("universe", "account-1"), relation: "member" }],
    now: 1000,
    attributes: {},
    actors: [],
    contacts: [],
    linkSecrets: [],
};

/** Build a scope's chain replica for an authorizer's database, with its subscription. */
function chainOf(
    authorizer: Authorizer,
    scope: string,
    target = scope,
    scopes: readonly string[] = [target, scope],
) {
    const name = `${CHAIN_PUBLICATION}:${target}`;
    const local = scope === target ? authorizer.schema.local : [];
    const parameters = {
        scopes: [...scopes],
        local: [...local],
        replicated: [{ scope, types: [] }],
        via: [],
        between: [],
    };
    const subscription: Subscription = {
        name,
        publication: CHAIN_PUBLICATION,
        scope,
        target,
        parameters,
        revision: FOLLOWER_REVISION,
    };

    return {
        replica: authorizer.chain.replicateChain({ name, scope, target }, parameters),
        subscription,
    };
}

/** Build the universe's chain replica of a target, with the relationships on its chain. */
function universeOf(authorizer: Authorizer, chain: readonly string[]) {
    return chainOf(authorizer, Scope.universe.id, nth(chain, 0), chain);
}

test("relay account access to apps", async () => {
    // open the universe's database with accounts and spaces, the space's, and an app's with notes
    const global = await openDatabase();
    const regional = await openDatabase("personal", global.simulation);
    const app = await openFixture("app", global.simulation);
    onTestFinished(async () => {
        await Promise.all([global.close(), regional.close(), app.close()]);
    });
    const accounts = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const spaces = new Authorizer(policies, mappings);
    const notes = app.authorizer;

    // create the account of alice, with a reader role bound to its members
    await global.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    const object = account.reference("universe", "account-1");
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(accounts, global.database, () => alice, app.environment, call);
    await owner((authorization) => authorization.create(object, { owner: alice.subject }));
    const reader = await owner((authorization) =>
        Role.create(
            object,
            {
                name: "reader",
                description: "Read every note",
                permissions: [node.permission("read")],
            },
            authorization,
        ),
    );
    const binding = await owner((authorization) =>
        Relationship.grant(
            {
                object,
                role: reader.id,
                subject: nth(carol.groups, 0),
            },
            authorization,
        ),
    );

    // create the space in the universe beside its account
    await global.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await owner((authorization) =>
        authorization.create(space.reference("account-1", "personal"), {
            owner: alice.subject,
        }),
    );
    const accountFeed = new Feed(global.database, [...accessTables, policyTable], {});

    // relay the universe, the account and the space through the space's database into the app's, where carol reads every note
    const spaceFeed = new Feed(regional.database, [...accessTables, policyTable], {});
    const chain = ["personal", "account-1", Scope.universe.id];
    const relay = async () => {
        await replicate(regional.database, universeOf(spaces, chain), accountFeed);
        await replicate(regional.database, chainOf(spaces, "account-1"), accountFeed);
        await replicate(regional.database, chainOf(spaces, "personal"), accountFeed);
        await replicate(app.database, universeOf(notes, chain), spaceFeed);
        await replicate(app.database, chainOf(notes, "account-1"), spaceFeed);
        await replicate(app.database, chainOf(notes, "personal"), spaceFeed);
    };
    await relay();
    const readable = async (context: AccessContext) =>
        (
            await listRows(
                notes,
                app.database.snapshot(),
                node.permission("read"),
                await notes.resolve(app.database.snapshot(), "personal", context),
                item,
            )
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
    expect(await readable(carol)).toEqual(["a", "b", "c"]);

    // revoke the binding, then refuse over the stale replica
    await owner((authorization) => Relationship.revoke(object, binding.id, authorization));
    const revoked = await global.database.log.position();
    await app.simulation.jump(app.simulation.clock.now() + notes.schema.lag);
    const stale = [
        "SERVICE_UNAVAILABLE",
        "REPLICA_UNAVAILABLE",
        "access replica 'chain:personal' of 'personal' is unavailable: its last page is older than 30000 ms",
    ];
    const refused = app.simulation.clock.now();
    expect([
        await refusal(notes.resolve(app.database.snapshot(), "personal", carol)),
        app.simulation.clock.now() - refused,
    ]).toEqual([stale, 0]);

    // wait a lag for the stale replica, then refuse it
    const waiting = refusal(notes.waitLive(app.database, chain, carol.subject));
    await app.simulation.run(app.simulation.clock.now() + notes.schema.lag);
    expect(await waiting).toEqual(stale);

    // stop a wait for the stale replica at once, before any time passes
    const stopping = new AbortController();
    const stopped = notes.waitLive(app.database, chain, carol.subject, stopping.signal).then(
        () => "live",
        (error: unknown) => error,
    );
    const reason = new Error("stopped");
    const before = app.simulation.clock.now();
    stopping.abort(reason);
    expect([await stopped, app.simulation.clock.now() - before]).toEqual([reason, 0]);

    // decide the server's own calls at once on the stale chain, which still binds carol
    const served = new Authorizer(policies, mappings, { partition: "app", server: carol.subject });
    const access = await served.resolve(app.database.snapshot(), "personal", carol);
    const rows = await listRows(
        served,
        app.database.snapshot(),
        node.permission("read"),
        access,
        item,
    );
    expect(rows.map((row) => row["id"])).toEqual(["a", "b", "c"]);

    // decide carol's calls at once too by an authorizer without a longest lag
    const patient = new Authorizer(policies, mappings, { partition: "app", lag: Infinity });
    const chained = await patient.resolve(app.database.snapshot(), "personal", carol);
    await patient.waitLive(app.database, chain, carol.subject);
    const listed = await listRows(
        patient,
        app.database.snapshot(),
        node.permission("read"),
        chained,
        item,
    );
    expect(listed.map((row) => row["id"])).toEqual(["a", "b", "c"]);

    // relay the revocation: carol reads nothing, and the app's replica reflects the universe's position
    await relay();
    expect(await readable(carol)).toEqual([]);
    expect(await homePositions(app.database, [Scope.universe.id])).toEqual({
        [Scope.universe.id]: revoked,
    });

    // refuse writing the account's access in the app's replica
    expect(
        await refusal(
            Authorization.run(
                notes,
                app.database,
                () => alice,
                app.environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object,
                            relation: "member",
                            subject: principal.user.reference("universe", "dave"),
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "ACCESS_DENIED",
        "access of account 'account-1' is forbidden: this database has a replica of scope 'universe'",
    ]);

    // read the app's relationships, about its notes, through a fresh snapshot of the space's replica
    await replicate(app.database, chainOf(notes, "personal"), spaceFeed, "snapshot");
    const local = await app.database
        .select({ type: accessRelationship.objectType, objectId: accessRelationship.objectId })
        .from(accessRelationship)
        .orderBy(asc(accessRelationship.objectType));
    expect(local.filter((row) => row.type === node.name)).toEqual([
        { type: "node", objectId: "b" },
    ]);
});

test("store and replicate space access", async () => {
    // create an account and its space of alice in the universe, which stores the space's row and owners
    const global = await openDatabase();
    const home = await openDatabase(Scope.universe.id, global.simulation);
    onTestFinished(async () => {
        await Promise.all([global.close(), home.close()]);
    });
    const accounts = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const spaces = new Authorizer(policies, mappings, { partition: "personal" });
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(accounts, global.database, () => alice, home.environment, call);
    await global.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await owner((authorization) =>
        authorization.create(account.reference("universe", "account-1"), {
            owner: alice.subject,
        }),
    );
    await global.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    const personal = space.reference("account-1", "personal");
    await owner((authorization) => authorization.create(personal, { owner: alice.subject }));

    // replicate the home's chain, store its row, and receive it
    const feed = new Feed(global.database, [...accessTables, policyTable], {});
    await replicate(home.database, chainOf(spaces, "account-1", "personal"), feed);
    await home.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await Authorization.run(
        spaces,
        home.database,
        () => alice,
        home.environment,
        (authorization) => authorization.receive(personal, ["account-1"]),
    );

    // bind alice to the owner role in the universe, which the home replicates
    expect({
        home: await bound(home.database),
        universe: await bound(global.database),
        isHome: await spaces.chain.isHome(home.database.snapshot(), "personal"),
    }).toEqual({
        home: [[Role.OWNER.id, "alice"]],
        universe: [[Role.OWNER.id, "alice"]],
        isHome: true,
    });

    // grant on the space in the universe, and refuse it at its home
    const grant = (authorizer: Authorizer, database: DatabaseConnection) =>
        Authorization.run(
            authorizer,
            database,
            () => alice,
            home.environment,
            (authorization) =>
                Relationship.grant(
                    {
                        object: personal,
                        role: Role.OWNER.id,
                        subject: principal.user.reference("universe", "dave"),
                    },
                    authorization,
                ),
        );
    await grant(accounts, global.database);
    expect(await refusal(grant(spaces, home.database))).toEqual([
        "FORBIDDEN",
        "ACCESS_DENIED",
        "access of space 'personal' is forbidden: this database has a replica of scope 'account-1'",
    ]);
});

/** Read the role and subject of each relationship on the personal space. */
async function bound(database: DatabaseConnection) {
    const rows = await database
        .select({ roleId: accessRelationship.roleId, subjectId: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(eq(accessRelationship.objectId, "personal"));

    return rows.map((row) => [row.roleId, row.subjectId]);
}

/** Apply a source's feed to a replica until it arrives at the source's head. */
async function replicate(
    database: DatabaseConnection,
    chain: { readonly replica: Replica; readonly subscription: Subscription },
    feed: Feed,
    from: "position" | "snapshot" = "position",
): Promise<void> {
    // read the pages up to the source's head
    const { replica, subscription } = chain;
    await replica.register(database, { subscription, audience: "contained", direction: "pull" });
    const head = await feed.database.log.position();
    const after = from === "snapshot" ? undefined : await replica.position(database);
    const pages = [];
    for await (const page of feed.subscribe(replica.queries, after, AbortSignal.timeout(5000))) {
        pages.push(page);
        if (page.complete && page.position.sequence >= head.sequence) {
            break;
        }
    }

    // apply them in order, which marks the replica live as a follow does
    await Array.fromAsync(replica.apply(database, pages, { isHome: () => false }));
}
