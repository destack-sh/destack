import { eq } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Random } from "@destack/environment";
import { SimulatedRandom } from "@destack/environment/simulation";
import { backup, backupBlob } from "@destack/installation/object";
import { spaceTables } from "@destack/installation/stack";
import { Digest, Identifier, nth } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ids } from "../test/index.ts";
import { BackupIndex } from "./blobs.ts";

/** The digests that random backups have some of. */
const DIGESTS = Array.from({ length: 12 }, (_, index) =>
    Digest.parse(index.toString(16).padStart(64, "0")),
);

/** The changes of one seed. */
const STEPS = 60;

/** Open a database of backups with an index of their blobs. */
async function openBackups() {
    // open the tables
    const environment = testSimulation().environment("machine");
    const opened = await TestDatabase.create(spaceTables({}).tables, {
        environment,
        isMigrated: true,
    });
    const { database } = opened;
    onTestFinished(() => opened.close());
    const index = new BackupIndex({ id: ids.space, database });
    let time = 0;

    return {
        database,
        index,
        /** Record a backup with some blobs. */
        async add(blobs: readonly Digest[]) {
            time += 1;
            const id = Identifier.create("backup", database.state.environment);
            const sequence = await database.transaction(async (transaction) => {
                const added = await index.add(transaction, blobs);
                await transaction.insert(backup.table).values({
                    id,
                    scope: ids.space,
                    number: time,
                    createdAt: time,
                    updatedAt: time,
                    sequence: added,
                });

                return added;
            });

            return { id, sequence };
        },
        /** Delete a backup, and prune the index. */
        async remove(id: Identifier<"backup">) {
            await database.transaction(async (transaction) => {
                await transaction.delete(backup.table).where(eq(backup.table.id, id));
            });
            await index.prune();
        },
    };
}

test("start a second range for a returned blob", async () => {
    // leave the first blob out once
    const backups = await openBackups();
    const [first, second] = [nth(DIGESTS, 0), nth(DIGESTS, 1)];
    await backups.add([first, second]);
    await backups.add([second]);
    await backups.add([first, second]);

    // expect one range of the second blob
    const ranges = await backups.database
        .select()
        .from(backupBlob)
        .orderBy(backupBlob.digest, backupBlob.first);
    expect(ranges.map(({ digest, first: start, last }) => [digest, start, last])).toEqual([
        [first, 1, 1],
        [first, 3, null],
        [second, 1, null],
    ]);
});

test.each([1, 2, 3, 4])("list the blobs of random backups, seed %i", async (seed) => {
    // add and delete backups, comparing each with its plain list
    const backups = await openBackups();
    const { database, index } = backups;
    const random = new SimulatedRandom(seed);
    const lists = new Map<Identifier<"backup">, { sequence: number; blobs: readonly Digest[] }>();
    let present = new Set<Digest>();
    for (let step = 0; step < STEPS; step += 1) {
        const known = [...lists.keys()];
        // delete the first, the last or another one
        if (known.length > 0 && Random.int(random, 3) === 0) {
            const id = nth(known, Random.int(random, known.length));
            await backups.remove(id);
            lists.delete(id);
        }
        // add one with some blobs changed
        else {
            const changed = DIGESTS.filter(() => Random.int(random, 4) === 0);
            present = present.symmetricDifference(new Set(changed));
            const blobs = [...present].toSorted();
            const { id, sequence } = await backups.add(blobs);
            lists.set(id, { sequence, blobs });
        }

        // expect each list, and no other blob
        const listed = await Promise.all(
            [...lists.values()].map(async ({ sequence }) =>
                (await index.list(database, sequence)).toSorted(),
            ),
        );
        const stored = await database
            .selectDistinct({ digest: backupBlob.digest })
            .from(backupBlob);
        const wanted = [...lists.values()].map(({ blobs }) => blobs);
        expect(listed).toEqual(wanted.map((blobs) => [...blobs]));
        expect(stored.map(({ digest }) => digest).toSorted()).toEqual(
            [...new Set(wanted.flat())].toSorted(),
        );
    }
});
