import { ReplicaSet, Scope, type Subject } from "@destack/sync";
import { testSimulation } from "@destack/test/world";
import type { Simulation } from "@destack/environment/simulation";
import { TestDatabase } from "@destack/db/test";
import type { DatabaseConnection } from "@destack/db/database";
import type { LogPosition } from "@destack/db";
import {
    account,
    fixtureDatabase,
    item,
    mappings,
    node,
    policies,
    rows,
    space,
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

    return {
        test,
        simulation,
        database,
        environment,
        authorizer,
        alice,
        bob,
        close: async () => {
            await test.close();
            await simulation[Symbol.asyncDispose]();
        },
    };
}

/** Open a migrated application database home to a partition, with its notes and one grant. */
export async function openFixture(
    partition: string = Scope.universe.id,
    simulation: Simulation = testSimulation(),
) {
    // record the account and the spaces with the notes, then grant bob one note
    const opened = await openDatabase(partition, simulation);
    const { database, environment, authorizer, alice } = opened;
    const scopes = new TestAccess(database, environment, partition);
    await scopes.replicateScope(account.reference(Scope.universe.id, "account-1"), account);
    await scopes.replicateScope(space.reference("account-1", "personal"), space);
    await scopes.replicateScope(space.reference("account-1", "work"), space);
    await database.transaction(async (transaction) => await transaction.insert(item).values(rows));
    await Authorization.run(
        authorizer,
        database,
        () => alice,
        environment,
        (authorization) =>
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
