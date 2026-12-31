import { ReplicaSet, Scope, type Subject } from "@destack/sync";
import { onTestFinished } from "@destack/test";
import { TEST_START, testSimulation } from "@destack/test/world";
import type { Simulation } from "@destack/environment/simulation";
import { TestDatabase } from "@destack/db/test";
import type { DatabaseConnection } from "@destack/db/database";
import type { LogPosition } from "@destack/db";
import {
    account,
    accountTable,
    fixtureDatabase,
    homeMappings,
    item,
    mappings,
    node,
    policies,
    rows,
    space,
    spaceTable,
} from "./fixture.ts";
import { TestAccess } from "./access.ts";
import {
    ACCESS_PACKAGE_ID,
    principal,
    type AccessContext,
    type Credential,
    Authorization,
    Relationship,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";

/** How long a test session credential lasts: a minute, longer than any test. */
const CREDENTIAL_MILLISECONDS = 60_000;

/** Open a migrated database with some tables until the test finishes. */
export async function openTables(tables: Parameters<typeof TestDatabase.create>[0]) {
    // create the tables in a simulation of its own
    const simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;

    return { simulation, environment, database, access: new TestAccess(database, environment) };
}

/** Open a migrated database home to a partition, the universe by default, with two users. */
export async function openDatabase(
    partition: string = Scope.universe.id,
    simulation: Simulation = testSimulation(),
) {
    // open the database in its world, a world of its own by default, and authorize its objects as its partition's
    const environment = simulation.environment("access");
    const test = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => test.close());
    const { database } = test;
    const authorizer = new Authorizer(policies, mappings, { partition });

    // authenticate two independent users
    const alice: AccessContext = {
        grants: [],
        permissions: [],
        subject: principal.user.reference("universe", "alice"),
        groups: [],
        now: 1000,
        attributes: {},
        actors: [],
        contacts: [],
        linkSecrets: [],
        credential: sessionCredential("alice", 1000),
    };
    const bob: AccessContext = {
        ...alice,
        subject: principal.user.reference("universe", "bob"),
        groups: [],
        credential: sessionCredential("bob", 1000),
    };

    // authorize a call for a caller, by the database's authorizer unless another is given
    const run = <Value>(
        caller: AccessContext,
        call: (authorization: Authorization) => Promise<Value>,
        by = authorizer,
    ) => Authorization.run(by, database, () => caller, environment, call);

    return {
        simulation,
        database,
        environment,
        authorizer,
        access: new TestAccess(database, environment),
        run,
        alice,
        bob,
    };
}

/** Open the universe's database with an account and the personal space in it, both of alice. */
export async function openHome(now = TEST_START) {
    // act as alice where the universe homes their access
    const opened = await openDatabase();
    const { database, alice, run } = opened;
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        run({ ...alice, now }, call, authorizer);

    // create the account, then the space
    const object = account.reference(Scope.universe.id, "account-1");
    const place = space.reference("account-1", "personal");
    await database.insert(accountTable).values({ id: object.id, scope: Scope.universe.id });
    await owner((authorization) => authorization.create(object, { owner: alice.subject }));
    await database.insert(spaceTable).values({ id: place.id, account: object.id });
    await owner((authorization) => authorization.create(place, { owner: alice.subject }));

    return { ...opened, authorizer, owner, object, place };
}

/** Open a migrated application database home to a partition, with its notes and one grant. */
export async function openFixture(
    partition: string = Scope.universe.id,
    simulation: Simulation = testSimulation(),
) {
    // record the account and the spaces with the notes, then grant bob one note
    const opened = await openDatabase(partition, simulation);
    const { database, environment, run, alice } = opened;
    const scopes = new TestAccess(database, environment, partition);
    await scopes.replicateScope(account.reference(Scope.universe.id, "account-1"), account);
    await scopes.replicateScope(space.reference("account-1", "personal"), space);
    await scopes.replicateScope(space.reference("account-1", "work"), space);
    await database.transaction(async (transaction) => await transaction.insert(item).values(rows));
    await run(alice, (authorization) =>
        Relationship.grant(
            {
                object: node.reference("personal", "b"),
                relation: "editor",
                subject: principal.user.reference("universe", "bob"),
            },
            authorization,
        ),
    );

    return opened;
}

/** Reference a globally identified user. */
export function userSubject(id: string): Subject {
    return principal.user.reference("universe", id);
}

/** Build a session credential verified for access at a time, lapsing a minute later. */
export function sessionCredential(id: string, now: number): Credential {
    return {
        kind: "session",
        id,
        audience: ACCESS_PACKAGE_ID,
        verifiedAt: now,
        expiresAt: now + CREDENTIAL_MILLISECONDS,
    };
}

/** Read the home position of the replica including each scope, absent for a scope none includes. */
export async function homePositions(
    database: DatabaseConnection,
    scopes: readonly string[],
): Promise<Record<string, LogPosition | undefined>> {
    const positions = await Promise.all(
        scopes.map(async (scope) => {
            const [replica] = await new ReplicaSet(database).including([scope]);
            const origin =
                replica === undefined
                    ? undefined
                    : await new ReplicaSet(database).origin(replica.name, replica.scope);

            return [scope, origin] as const;
        }),
    );

    return Object.fromEntries(positions);
}
