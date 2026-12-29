import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { tablesOf } from "@destack/object";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { endpoint, machine, placement } from "../object/index.ts";
import { ids } from "../test/index.ts";
import { Directory } from "./index.ts";

test("refuse a space whose machine did not arrive yet", async () => {
    // open a directory without machines
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "directory",
            ...tablesOf({
                packages: [{ objects: { placement, machine, endpoint }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;

    // place a space on a machine, as a move does before the machine's row arrives
    const spaceId = Identifier.create("space", world);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(placement.table).values({
                id: Identifier.create("placement", world),
                scope: ids.account,
                spaceId,
                machineScope: Scope.universe.id,
                machineId: ids.machine,
                epoch: 1,
                schedule: {
                    kind: "stay",
                    condition: {
                        status: "true",
                        reason: "Automatic",
                        message: "placed by the test",
                    },
                },
                createdAt: now,
                updatedAt: now,
            }),
    );

    // refuse the space as one whose machine is off, for another attempt
    const failure = await new Directory(database.snapshot()).locate(spaceId, now).then(
        () => undefined,
        (error: unknown) => Failure.of(error),
    );
    expect({
        reason: failure?.reason,
        message: failure?.message,
        isTransient: failure !== undefined && Failure.isTransient(failure),
    }).toEqual({
        reason: "MACHINE_UNAVAILABLE",
        message: `machine '${ids.machine}' is unavailable: it is off or offline`,
        isTransient: true,
    });
});
