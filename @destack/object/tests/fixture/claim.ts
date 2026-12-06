import { none, universe } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import type { DatabaseConnection } from "@destack/db/database";
import { testCallKey } from "@destack/object/test";
import { testEvents, serversOf } from "../../src/test/index.ts";
import { Scope } from "@destack/sync";
import { type UniverseDirectory, RemoteStore } from "../../src/server/index.ts";
import { claimMethods, claimTable, defineObject } from "../../src/index.ts";
import type { Environment } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../../src/server/store.ts";

/** The universe's claimed names, which only its principal changes in these tests. */
export const claim = defineObject(
    {
        name: "claim",
        plural: "claims",
        title: t`${plural(argument("count"), { one: "Claim", other: "Claims" })}`,
        mapping: {
            table: claimTable,
            id: "id",
            scope: "scope",
            attributes: {},
            relations: {},
        },
        scope: "universe",
        access: {
            permissions: { read: none(), claim: none(), resolve: none() },
        },
    },
    () => claimMethods,
);

/** Serve the universe's claims over its database, called as the universe's principal. */
export async function serveClaims(
    database: DatabaseConnection,
    environment: Environment,
): Promise<UniverseDirectory> {
    // bind the universe as its owner
    const owner = universe.reference(Scope.universe.id, Scope.universe.id);
    await new TestAccess(database, environment).replicateOwner(Scope.universe, owner);

    // serve the claims, claiming the names of nothing it writes itself
    const store = await ObjectStore.memory(Scope.universe, {
        chain: async () => undefined,
        environment,
        principal: owner,
        servers: serversOf([claim]),
        database,
        directory: { claim },
        callKey: testCallKey,
        events: await testEvents(database, environment),
        origin: { package: claim.package },
    });

    return { claim, home: RemoteStore.served(store, owner, Scope.universe.id) };
}
