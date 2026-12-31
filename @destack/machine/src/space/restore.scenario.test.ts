import { principal, Role } from "@destack/access";
import { BuildError } from "@destack/build/error";
import { and, eq, ne, TABLE } from "@destack/db";
import { BlobStore, type DatabaseConnection, DatabaseHandle } from "@destack/db/database";
import { Random } from "@destack/environment";
import { SimulatedRandom } from "@destack/environment/simulation";
import * as object from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { revision } from "@destack/object";
import objectPackage from "@destack/object/package";
import { canonicalize, Identifier, type JsonObject, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import { openSpace } from "../../tests/fixture/content.ts";
import { journal, JOURNAL_PACKAGE } from "../../tests/fixture/journal.ts";
import { fixtureBuild, ids, type TestSpace } from "../test/index.ts";

/** The seeds of the regular run: six seeds of three rounds, 18 restores in total. */
const SEEDS = [1, 2, 3, 4, 5, 6];

/** The restores of one seed. */
const ROUNDS = 3;

/** How long the store fails: longer than a restore waits before it undoes itself. */
const OUTAGE_MINUTES = 12;

/** How long a test waits for a restore, longer than the outage and what follows it. */
const WAIT_MINUTES = 40;

/** The reads of a step among which one fails: more than a small step makes, so some pass whole. */
const READS = 8;

/** The changes before each backup and before each restore. */
const CHANGES = 12;

/** The columns that count on. */
const COUNTED = ["revision", "generation", "updatedAt"];

/** The columns that may differ: those that count on, and what a controller writes again. */
const LOOSE = new Set([...COUNTED, "conditions"]);

/** The tables that the space derives from the others, or that count on. */
const DERIVED = new Set([
    "destack__object__branch",
    "destack__object__branch_change",
    "destack__object__counter",
]);

/** The recorded fields of a new installation. */
const CREATED = ["compute", "kind", "name", "packageId", "reclaim", "source", "status", "trust"];

/** The recorded fields of an installation's first deployment. */
const DEPLOYED = ["desired"];

/** The rows of a space by table and key. */
type Rows = ReadonlyMap<string, ReadonlyMap<string, JsonObject>>;

/** Read the rows that a restore writes, from their tables. */
async function rowsOf(fixture: TestSpace): Promise<Rows> {
    const { database } = await fixture.space;
    const tables = (await DatabaseHandle.applied(database)).filter(
        ({ [TABLE]: { restore: rule, sqlName } }) =>
            (rule === "all" || rule === "missing") && !DERIVED.has(sqlName),
    );
    const read = tables.map(async (table) => {
        const rows = await database.select().from(table);
        const keyed = rows.map((row): [string, JsonObject] => {
            const values = Object.entries(row).filter(
                ([, value]) => !(value instanceof Uint8Array),
            );
            const plain = schema
                .jsonObject()
                .parse(JSON.parse(canonicalize(schema.json().parse(Object.fromEntries(values)))));

            return [canonicalize(schema.json().parse(plain["id"] ?? plain)), plain];
        });

        return [table[TABLE].sqlName, new Map(keyed)] as const;
    });

    return new Map(await Promise.all(read));
}

/** The counts of nothing. */
const NONE = { added: 0, changed: 0, deleted: 0 };

/** The tables whose later rows stay: access as it is now, and the history. */
const LASTING = new Set(["destack__access__relationship", "destack__object__revision"]);

/** List what rows lack or have with other values, and which others are outside the trash. */
function compare({ wanted, before, found }: Record<"wanted" | "before" | "found", Rows>): {
    readonly wrong: string[];
    readonly more: string[];
} {
    const wrong: string[] = [];
    const more: string[] = [];
    const objects = new Map(
        [...found.values()].flatMap((rows) =>
            [...rows.values()].flatMap((row) =>
                row["id"] === undefined ? [] : [[row["id"], row] as const],
            ),
        ),
    );
    const isTrashed = (row: JsonObject | undefined): boolean =>
        row !== undefined &&
        ((row["deletedAt"] ?? null) !== null || isTrashed(objects.get(row["parentId"] ?? null)));
    for (const name of new Set([...wanted.keys(), ...found.keys()])) {
        // compare each wanted row by its columns
        const former = before.get(name) ?? new Map<string, JsonObject>();
        const left = LASTING.has(name)
            ? former
            : (wanted.get(name) ?? new Map<string, JsonObject>());
        const right = found.get(name) ?? new Map<string, JsonObject>();
        for (const [key, row] of left) {
            const other = right.get(key);
            const isDated = row["revision"] !== other?.["revision"];
            const columns = Object.keys(row).filter(
                (column) =>
                    !LOOSE.has(column) &&
                    !(isDated && column.startsWith("updatedBy")) &&
                    canonicalize(row[column] ?? null) !== canonicalize(other?.[column] ?? null),
            );
            const isLower = COUNTED.some(
                (column) => Number(other?.[column] ?? 0) < Number(former.get(key)?.[column] ?? 0),
            );
            if (other !== undefined && isLower) {
                wrong.push(`${name} ${key} counts back`);
            }
            const owner = row["parentId"] ?? row["objectId"] ?? null;
            const isGone = LASTING.has(name) && !objects.has(owner);
            // require the row, unless it is history or access of a deleted object
            if (other === undefined && !isGone) {
                wrong.push(`${name} ${key} is missing: ${canonicalize(row)}`);
            }
            // require its values
            else if (other !== undefined && columns.length > 0 && !LASTING.has(name)) {
                const values = columns.map(
                    (column) =>
                        `${column} ${canonicalize(row[column] ?? null)} is ${canonicalize(other[column] ?? null)}`,
                );
                wrong.push(`${name} ${key}: ${values.join(", ")}`);
            }
        }

        // list the other rows outside the trash, with what is in a trashed object
        for (const [key, row] of right) {
            if (!left.has(key) && !isTrashed(row) && !LASTING.has(name)) {
                more.push(`${name} ${key}`);
            }
        }
    }

    return { wrong: wrong.toSorted(), more: more.toSorted() };
}

/** Changes a space at random, as its owner. */
class Changes {
    /** The space. */
    readonly #fixture: TestSpace;
    /** The randomness, which picks each change. */
    readonly #random: SimulatedRandom;
    /** The people that notes are shared with. */
    readonly #people: readonly ReturnType<typeof principal.user.reference>[];
    /** The changes so far, which a failure lists. */
    readonly log: string[] = [];

    /** Change a space at random. */
    constructor(fixture: TestSpace, random: SimulatedRandom) {
        this.#fixture = fixture;
        this.#random = random;
        this.#people = [0, 1, 2].map(() =>
            principal.user.reference(
                Scope.universe.id,
                Identifier.create("user", fixture.environment),
            ),
        );
    }

    /** Pick one of some values, absent for none. */
    pick<Value>(values: readonly Value[]): Value | undefined {
        return values.length === 0 ? undefined : values[Random.int(this.#random, values.length)];
    }

    /** Change the space some times. */
    async play(count: number): Promise<void> {
        for (let index = 0; index < count; index += 1) {
            await this.#change();
        }
        await this.#fixture.simulation.idle();
    }

    /** Make one change. */
    async #change(): Promise<void> {
        // read the notes
        const { id: scope, database, owner } = this.#fixture;
        const caller = this.#fixture.as(owner.subject);
        const { note, readingList, diary, entry } = caller.client(journal);
        const objects = caller.client(objectPackage);
        const { note: noteType, diary: diaryType } = journal.objects;
        const notes = await database.select().from(noteType.table).orderBy(noteType.table.id);
        const live = this.pick(notes.filter(({ deletedAt }) => deletedAt === null));
        const trashed = this.pick(notes.filter(({ deletedAt }) => deletedAt !== null));
        const any = this.pick(notes);
        const title = `Title ${String(Random.int(this.#random, 1000))}`;
        const body = [{ text: `Text ${String(Random.int(this.#random, 1000))}` }];
        const parent = live === undefined ? undefined : noteType.reference(scope, live.id);

        // make a change that is possible now
        const possible: readonly (readonly [string, (() => PromiseLike<unknown>) | undefined])[] = [
            ["create a note", () => note.create({ scope, title, body })],
            [
                "create a note in a note",
                live && (() => note.create({ scope, title, body, parent: { id: live.id } })),
            ],
            ["retitle a note", live && (() => note.update({ scope, id: live.id, title }))],
            ["trash a note", live && (() => note.delete({ scope, id: live.id }))],
            ["restore a note", trashed && (() => note.restore({ scope, id: trashed.id }))],
            ["purge a note", any && (() => note.purge({ scope, id: any.id }))],
            [
                "comment on a note",
                parent && (() => objects.comment.create({ scope, parent, body })),
            ],
            [
                "share a note",
                parent &&
                    (() =>
                        objects.relationship.create({
                            object: parent,
                            role: Role.VIEWER,
                            subject: present(this.pick(this.#people), "a person"),
                        })),
            ],
            ["create a tag", () => objects.tag.create({ scope, name: title })],
            ["create a reading list", () => readingList.create({ spaceId: scope, title })],
            [
                "write a diary",
                async () => {
                    const { id } = await diary.create({ spaceId: scope, title, secret: title });
                    await entry.create({ spaceId: scope, title, diary: { id } });
                },
            ],
            [
                "delete a diary",
                async () => {
                    const row = this.pick(await database.select().from(diaryType.table));
                    await (row === undefined
                        ? undefined
                        : diary.delete({ spaceId: scope, id: row.id }));
                },
            ],
        ];
        const [name, run] = present(
            this.pick(possible.filter(([, each]) => each !== undefined)),
            "a change",
        );
        const outcome = await refusal(present(run, name)());
        this.log.push(`${name}${outcome === "done" ? "" : `: ${canonicalize(outcome)}`}`);
    }
}

/** The faults of a restore: a failed read, an absent store, a restart, a stop at a commit. */
const FAULTS = ["read", "outage", "restart", "stop"] as const;

/** The steps of a restore, with the one that writes the space as often as the others together. */
const STEPS = ["copy", "write", "write", "record"] as const;

/** A fault during a restore. */
interface Fault {
    /** What fails. */
    readonly kind: (typeof FAULTS)[number];
    /** The step it starts in. */
    readonly step: (typeof STEPS)[number];
    /** The read, or the transaction for a stop, in the step it starts at. */
    readonly at: number;
}

/** Restore a backup through a fault, and read how it ended and what separates it from the space. */
async function restore(fixture: TestSpace, id: Identifier<"backup">, fault?: Fault) {
    // read the backup and the copies made before its restores
    const { table } = object.backup;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const readRow = async () =>
        present(
            (await fixture.database.select().from(table).where(eq(table.id, id))).at(0),
            "the backup",
        );
    const readCopies = async () =>
        await fixture.database.select().from(table).where(eq(table.undoesId, id));
    const earlier = new Set((await readCopies()).map((copy) => copy.id));

    // fail reads of the store until the outage ends
    let isOut = fault !== undefined;
    let isStarted = false;
    let count = 0;
    const isStep = async () => (await readRow()).restore?.step === fault?.step;
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each store
    const { read } = BlobStore.prototype;
    const { state } = fixture.database;
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- every connection has this prototype
    const connections: DatabaseConnection = Object.getPrototypeOf(fixture.database);
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each connection
    const { transaction } = connections;
    await backup.restore({ spaceId: fixture.id, id });
    {
        using _ = vi.spyOn(BlobStore.prototype, "read").mockImplementation(async function* (
            this: BlobStore,
            digest,
        ) {
            // count the reads of the step
            if (isOut && !isStarted && fault?.kind !== "stop" && (await isStep())) {
                isStarted = count === fault?.at;
                count += 1;
            }
            if (isOut && isStarted) {
                isOut = fault?.kind !== "read";
                throw BuildError.of("STORE_UNAVAILABLE", "the store is unavailable: test");
            }
            yield* read.call(this, digest);
        });

        // stop the machine before or after a commit of the step, which writes nothing from then on
        using _commits = vi.spyOn(connections, "transaction").mockImplementation(async function (
            this: DatabaseConnection,
            ...parameters: Parameters<typeof transaction>
        ) {
            const isOwn = this.state === state;
            const isStop = isOut && isOwn && fault?.kind === "stop";
            if (isStop && !isStarted && (await isStep())) {
                isStarted = count === fault.at;
                count += 1;
                if (isStarted && fault.at % 2 === 1) {
                    await transaction.apply(this, parameters);
                }
            }
            if (isStop && isStarted) {
                throw BuildError.of("STORE_UNAVAILABLE", "the store is unavailable: stopped");
            }

            return await transaction.apply(this, parameters);
        });
        await fixture.simulation.idle();

        // restart the machine in the middle of the restore
        if ((fault?.kind === "restart" || fault?.kind === "stop") && isStarted) {
            isOut = false;
            await fixture.start({});
            fixture.takeRefusals();
            await fixture.serve();
        }

        // call the space until the restore ends
        for (let minute = 0; minute < WAIT_MINUTES; minute += 1) {
            if ((await readRow()).restore === null) {
                break;
            }
            isOut &&= minute < OUTAGE_MINUTES;
            await refusal(backup.get({ scope: fixture.id, id }));
            await fixture.simulation.sleep(60_000);
        }
        isOut = false;
    }
    await fixture.simulation.idle();
    fixture.takeRefusals();

    // read how it ended, with the copy made before it
    const row = await readRow();
    const { status, reason } = present(row.conditions["ready"], "the condition of the backup");
    const copies = await readCopies();
    const copy = copies.find((each) => !earlier.has(each.id));

    // require one entry in the history for each copy, a creation for the undo of the last one
    const { table: revisions } = revision;
    const entries = await fixture.database
        .select()
        .from(revisions)
        .where(and(eq(revisions.parentType, "backup"), ne(revisions.kind, "update")));
    const all = await fixture.database
        .select()
        .from(table)
        .where(eq(table.reason, "restore"))
        .orderBy(table.number);
    const known = new Set<string>(all.map((each) => each.id));
    const recorded = entries
        .filter(({ parentId }) => known.has(parentId))
        .map(({ parentId, kind }) => `${parentId} ${kind}`);
    const people = new Set(all.map((each) => each.createdById));
    expect(people).toEqual(new Set([fixture.owner.subject.id]));
    const expected = all.map((each, index) => {
        const isUndo = each.undoesId === all[index - 1]?.id;

        return `${each.id} ${isUndo ? "create" : "revert"}`;
    });
    expect(recorded.toSorted()).toEqual(expected.toSorted());
    const { changes, other } = await backup.compare({ spaceId: fixture.id, id });
    expect(row.restore).toBe(null);

    return { isRestored: status === "true", reason, copy: copy?.id, changes, other, isStarted };
}

test("retain the history of a removed installation", async () => {
    // back up a space, install an app, remove it, and restore the backup
    const { fixture } = await openSpace();
    const { crypto } = fixture.environment;
    const { id: spaceId } = fixture;
    const owner = fixture.as(fixture.owner.subject).stepUp();
    const { backup } = owner.client(installationPackage);
    const { id } = await backup.create({ spaceId });
    await fixture.simulation.idle();
    await fixture.install(await fixtureBuild(ids.package, "2026.9.0", crypto));
    await fixture.uninstall("notes");
    const read = async () => {
        const where = { removedAt: { isNotNull: true } } as const;
        const rows = await fixture.database
            .snapshot()
            .read(revision.table)
            .findMany({ where, orderBy: { id: "asc" } });

        return rows.map(({ parent, fields }) => [parent.type, Object.keys(fields).toSorted()]);
    };
    const removed = await read();
    await backup.restore({ spaceId, id });
    await fixture.simulation.idle();

    // read the same revisions before and after the restore
    const recorded = [
        ["installation", CREATED],
        ["installation", DEPLOYED],
        ["installation", ["deletedAt", ...CREATED, ...DEPLOYED].toSorted()],
    ];
    expect([removed, await read()]).toEqual([recorded, recorded]);
});

test("retain the history of an installation after an undo", async () => {
    // restore a backup with the removed app, then undo that
    const { fixture } = await openSpace();
    const { crypto } = fixture.environment;
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    await fixture.install(await fixtureBuild(ids.package, "2026.9.0", crypto));
    const { id } = await backup.create({ spaceId: fixture.id });
    await fixture.simulation.idle();
    await fixture.uninstall("notes");
    const { copy } = await restore(fixture, id);
    await restore(fixture, present(copy, "the copy"));

    // expect the revisions of both removals marked
    const where = { removedAt: { isNotNull: true } } as const;
    const removed = await fixture.database.snapshot().read(revision.table).findMany({ where });
    const lines = removed.map(({ kind, fields }) =>
        (fields["deletedAt"]?.after ?? null) === null ? kind : `${kind}, deleted`,
    );
    expect(lines.toSorted()).toEqual([
        "create",
        "restore",
        "restore, deleted",
        "update",
        "update, deleted",
    ]);
});

test.each(SEEDS)("restore and undo random changes, seed %i", async (seed) => {
    // open a space with a journal
    const { fixture } = await openSpace();
    const { id: spaceId } = fixture;
    await fixture.install(JOURNAL_PACKAGE.build);
    const random = new SimulatedRandom(seed);
    const changes = new Changes(fixture, random);
    const { backup } = fixture.as(fixture.owner.subject).stepUp().client(installationPackage);
    const backups: { readonly id: Identifier<"backup">; readonly rows: Rows }[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
        // back the space up, then change it
        await changes.play(CHANGES);
        const rows = await rowsOf(fixture);
        const { id } = await backup.create({ spaceId, title: `Backup ${String(round)}` });
        await fixture.simulation.idle();
        backups.push({ id, rows });
        changes.log.push(`back up ${String(round)}`);
        await changes.play(CHANGES);

        // restore one of the backups, failing on the way in three of four rounds
        const before = await rowsOf(fixture);
        const chosen = present(changes.pick(backups), "a backup");
        const kind = FAULTS[Random.int(random, FAULTS.length + 1)];
        const step = present(STEPS[Random.int(random, STEPS.length)], "a step");
        const fault =
            kind === undefined ? undefined : { kind, step, at: Random.int(random, READS) };
        const outcome = await restore(fixture, chosen.id, fault);
        const { isRestored, reason, copy } = outcome;
        changes.log.push(
            `restore ${String(backups.indexOf(chosen))}, ${JSON.stringify(fault ?? null)}${outcome.isStarted ? " met" : ""}: ${reason}`,
        );

        // undo one that neither ended nor was undone, as its condition says
        if (reason === object.BACKUP_INCOMPLETE) {
            await restore(fixture, present(copy, "the copy"));
        }

        // expect the backup with the rest in the trash, or the space as it was
        const found = await rowsOf(fixture);
        expect({
            ...compare({ wanted: isRestored ? chosen.rows : before, before, found }),
            changes: isRestored ? outcome.changes : [],
            other: isRestored ? outcome.other : NONE,
            log: changes.log,
        }).toEqual({ wrong: [], more: [], changes: [], other: NONE, log: changes.log });

        // undo a whole restore, and expect the space as it was
        if (isRestored) {
            const undo = await restore(fixture, present(copy, "the copy"));
            changes.log.push("undo");
            expect({
                ...compare({ wanted: before, before: found, found: await rowsOf(fixture) }),
                changes: undo.changes,
                other: undo.other,
                log: changes.log,
            }).toEqual({ wrong: [], more: [], changes: [], other: NONE, log: changes.log });
        }
    }
});
