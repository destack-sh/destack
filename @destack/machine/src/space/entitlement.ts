import { account, type Space, type SpaceResource } from "@destack/account/object";
import type { DatabaseConnection } from "@destack/db/database";
import { Entitlement } from "@destack/finance/object";
import type { Decision } from "@destack/object";
import { type Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";

/** Decide a served space's use of each resource by its account's plan. */
export async function enforceSpace(
    row: Space,
    database: DatabaseConnection,
    now: number,
): Promise<Readonly<Record<SpaceResource, Decision>>> {
    // decide each resource's use by the account's plan
    const entitlement = planOf(database, account.identifier(row.scope));
    const decide = (resource: SpaceResource) =>
        entitlement.decide({ kind: "resource", resource }, now);
    const conditions = {
        database: await decide("database"),
        bucket: await decide("bucket"),
        compute: await decide("compute"),
        network: await decide("network"),
    };

    // refuse writes within the space while its database is exceeded
    const chain = await Scope.chain(database.snapshot(), row.id);
    const link = present(
        chain.find((each) => each.object.id === row.id),
        `the scope of space ${row.id}`,
    );
    const isRefused = conditions.database.status === "false";
    if (link.isCapped !== isRefused) {
        await database.commit((transaction) =>
            Scope.cap(transaction, row.id, isRefused ? now : null),
        );
    }

    return conditions;
}

/** Read an account's plan from a space database replicating it from the universe. */
export function planOf(
    database: DatabaseConnection,
    accountId: Identifier<"account">,
): Entitlement {
    return Entitlement.of(database, accountId, Scope.universe.id);
}
