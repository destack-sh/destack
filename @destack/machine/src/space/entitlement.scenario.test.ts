import { PLAN_PACKAGE } from "@destack/universe/test";
import {
    ADMITTED_CONDITION,
    space,
    SPACE_RESOURCES,
    type SpaceResource,
} from "@destack/account/object";
import { eq } from "@destack/db";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ids, TestSpace } from "../test/index.ts";

/** The limit of each metered resource feature a test grants. */
const LIMIT = 1000;

/** Serve the fixture's space on a machine that enforces its account's entitlements. */
async function open() {
    const fixture = await TestSpace.open({ isEnforcingEntitlements: true });
    await fixture.serve();

    // read the space's exceeded resources once its replicas of the account's entitlements settle
    const control = async () => {
        await fixture.simulation.idle();
        const [row] = await fixture.database
            .select({ exceeded: space.table.exceeded })
            .from(space.table)
            .where(eq(space.table.id, ids.space));

        return SPACE_RESOURCES.filter((resource) => row?.exceeded[resource] !== undefined);
    };

    // grant the account a metered feature per resource, within its plan until a test moves its quota, as finance's home does
    const entitlement = (resource: SpaceResource, state: "within" | "blocked") =>
        fixture.universe.quota(fixture.accountReference, {
            packageId: PLAN_PACKAGE,
            feature: resource,
            limit: LIMIT,
            state,
        });
    for (const resource of ["database", "bucket", "compute", "network"] as const) {
        await fixture.universe.grant(ids.account, {
            packageId: PLAN_PACKAGE,
            feature: resource,
            value: LIMIT,
            kind: "metered",
            resource,
        });
        await entitlement(resource, "within");
    }

    return { fixture, entitlement, control };
}

test("block exceeded resources", async () => {
    // read whether the space's scope row caps its writes after the controller runs
    const { fixture, entitlement, control } = await open();
    const isCapped = async () => {
        const [link] = await Scope.chain(fixture.database.snapshot(), ids.space);

        return link?.isCapped;
    };

    // block the database, look again, then compute too, then bring both within the plan
    await entitlement("database", "blocked");
    const database = await control();
    const cappedOnce = await isCapped();
    await control();
    const cappedAgain = await isCapped();
    await entitlement("compute", "blocked");
    const compute = await control();
    await entitlement("database", "within");
    await entitlement("compute", "within");
    const within = await control();
    const lifted = await isCapped();

    expect({ database, capped: [cappedOnce, cappedAgain], compute, within, lifted }).toEqual({
        database: ["database"],
        capped: [true, true],
        compute: ["database", "compute"],
        within: [],
        lifted: false,
    });
});

test("admit a space whose account has no plan", async () => {
    // serve the space without a product, a subscription or a quota at the universe
    const fixture = await TestSpace.open({ isEnforcingEntitlements: true });
    await fixture.serve();
    await fixture.simulation.idle();
    const [row] = await fixture.database
        .select({ conditions: space.table.conditions, exceeded: space.table.exceeded })
        .from(space.table)
        .where(eq(space.table.id, ids.space));
    const admitted = row?.conditions[ADMITTED_CONDITION];

    // expect the empty plan to decide the space, granting none of its resources
    expect({ status: admitted?.status, reason: admitted?.reason, exceeded: row?.exceeded }).toEqual(
        {
            status: "true",
            reason: "Synced",
            exceeded: {
                database: "no plan of the account grants database",
                bucket: "no plan of the account grants bucket",
                compute: "no plan of the account grants compute",
                network: "no plan of the account grants network",
            },
        },
    );
});
