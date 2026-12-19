import { PLAN_PACKAGE } from "@destack/universe/test";
import { principal } from "@destack/access";
import { Tenancy, placement, space } from "@destack/account/object";
import { eq } from "@destack/db";
import { Scope } from "@destack/sync";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { transfer } from "@destack/installation/object";
import accountPackage from "@destack/account/package";
import { causeOf, ids, TestSpace } from "../test/index.ts";

/** The endpoint the laptop's machine publishes. */
const LAPTOP_ENDPOINT = "https://laptop.test";

/** Open the space on its managed machine next to the account's laptop, under a plan's tenancies. */
async function open(classes: readonly Tenancy[]) {
    // grant the account the plan's tenancies at the universe and refuse the others
    const fixture = await TestSpace.open();
    await fixture.universe.grant(ids.account, {
        packageId: PLAN_PACKAGE,
        feature: "tenancy",
        value: [...classes],
        kind: "static",
        resource: "tenancy",
    });

    // serve the space on its region's managed machine next to the owner's laptop, placing it as each change settles
    const laptop = await fixture.universe.enroll(fixture.owner, ids.account, LAPTOP_ENDPOINT);
    await fixture.serve();
    await fixture.simulation.idle();

    return { fixture, laptop: laptop.id };
}

/** Set the space's tenancy at the universe, as its owner does. */
async function choose(fixture: TestSpace, chosen: Tenancy | null): Promise<void> {
    const [row] = await fixture.database
        .select({ revision: space.table.revision })
        .from(space.table)
        .where(eq(space.table.id, ids.space));
    await fixture.owner.client(accountPackage).space.update({
        accountId: ids.account,
        id: ids.space,
        revision: present(row, "the space's row").revision,
        tenancy: chosen,
    });
}

/** Read the space's placement reason and status, and the transfers from its managed machine. */
async function state(fixture: TestSpace) {
    const [row] = await fixture.database
        .select()
        .from(space.table)
        .where(eq(space.table.id, ids.space));
    const placed = await fixture.database
        .snapshot()
        .read(placement.table)
        .findFirst({ where: { space: { id: ids.space } } });
    const recorded = await fixture.database.snapshot().read(transfer.table).findMany();
    const transfers = recorded.map((entry) => ({
        sourceId: entry.source.id,
        targetId: entry.target.id,
        requestedBy: entry.requestedBy,
        outcome: entry.outcome,
    }));

    return {
        condition: row && Object.values(causeOf(space, row)),
        status: present(placed, "the space's placement").status,
        transfers,
    };
}

/** Read the space, whose own code requests the space's moves. */
function spaceItself() {
    return principal.space.reference(Scope.universe.id, ids.space);
}

test("follow the universe's placement", async () => {
    const { fixture, laptop } = await open(["shared", "self"]);

    // keep the space on its machine while no tenancy is set
    const placed = await state(fixture);

    // move it to the laptop once a person sets its tenancy to local
    await choose(fixture, "self");
    await fixture.simulation.idle();
    const moving = await state(fixture);

    expect({ placed, moving }).toEqual({
        placed: {
            condition: [null, ""],
            status: "serving",
            transfers: [],
        },
        moving: {
            condition: ["Moving", `moving to ${laptop}`],
            status: "serving",
            transfers: [
                {
                    sourceId: fixture.machine.id,
                    targetId: laptop,
                    requestedBy: spaceItself(),
                    outcome: null,
                },
            ],
        },
    });
});

test("cancel a move the universe reverts", async () => {
    // start moving the space to the laptop, which never takes it over here
    const { fixture, laptop } = await open(["shared", "self"]);
    await choose(fixture, "self");
    await fixture.simulation.idle();

    // unset its tenancy, which keeps it on its machine and cancels the move
    await choose(fixture, null);
    await fixture.simulation.idle();
    const kept = await state(fixture);

    expect(kept).toEqual({
        condition: [null, ""],
        status: "serving",
        transfers: [
            {
                sourceId: fixture.machine.id,
                targetId: laptop,
                requestedBy: spaceItself(),
                outcome: "cancelled",
            },
        ],
    });
});
