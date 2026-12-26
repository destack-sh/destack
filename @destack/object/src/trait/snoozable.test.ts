import { principal, relation, through } from "@destack/access";
import { Moment } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field, QueryTime, snoozable, Snoozable } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** A letter its owner snoozes until a time or its next reply. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1)),
            owner: field.reference(principal.user).caller().relate("owner"),
            repliedAt: field.time(),
        },
        access: { permissions: { read: through("scope", "read"), write: relation("owner") } },
        traits: [snoozable({ by: "write", since: "repliedAt" })],
    },
    (method) => ({ list: method.list(), create: method.create(), update: method.update() }),
);

/** Letters. */
const lettersPackage = definePackage({ ...testIdentity, objects: [letter] });

test("snooze a letter until its time, its next reply or its owner's word", async () => {
    // serve three letters alice owns in a space bob reads
    await using objects = await TestObjectStore.open({
        packages: [lettersPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000330"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(lettersPackage);
    const bob = objects.as(users.bob).client(lettersPackage);
    const spaceId = objects.scope;
    const now = objects.environment.clock.now();
    const create = async (title: string) =>
        (await alice.letter.create({ spaceId, title, repliedAt: now - HOUR })).id;
    const [first, second, third] = [await create("A"), await create("B"), await create("C")];

    // list the letters in and out of a snooze
    const titles = async (where: ReturnType<typeof Snoozable.awake>) => {
        const moment = Moment.of(objects.environment);
        const query = QueryTime.bind({ where }, moment);
        const found = await alice.letter.findMany({
            ...query,
            scope: spaceId,
            orderBy: { title: "asc" },
        });

        return found.map((row) => row.title);
    };
    const lists = async () => ({
        awake: await titles(Snoozable.awake("repliedAt")),
        snoozed: await titles(Snoozable.snoozed("repliedAt")),
    });

    // snooze each, then end one's snooze and reply to another
    const until = now + HOUR;
    for (const id of [first, second, third]) {
        await alice.letter.snooze({ spaceId, id, until });
    }
    const snoozed = await lists();
    await alice.letter.snooze({ spaceId, id: first });
    const ended = await lists();
    await alice.letter.update({ spaceId, id: second, repliedAt: now + HOUR / 2 });
    const replied = await lists();
    await objects.simulation.jump(until);
    const passed = await lists();

    // refuse a past time and a reader
    const refused = [
        await refusal(alice.letter.snooze({ spaceId, id: third, until })),
        await refusal(bob.letter.snooze({ spaceId, id: third, until: until + HOUR })),
    ];

    expect({ snoozed, ended, replied, passed, refused }).toEqual({
        snoozed: { awake: [], snoozed: ["A", "B", "C"] },
        ended: { awake: ["A"], snoozed: ["B", "C"] },
        replied: { awake: ["A", "B"], snoozed: ["C"] },
        passed: { awake: ["A", "B", "C"], snoozed: [] },
        refused: [
            [
                "BAD_REQUEST",
                "SNOOZE_INVALID",
                `snooze time '${String(until)}' is invalid: it must be in the future`,
            ],
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'letter.write' is forbidden: user '${Scope.universe.id}/${users.bob}' cannot write letter '${spaceId}/${third}'`,
            ],
        ],
    });
});

test("undo a snooze to the one before", () => {
    // undo a second snooze, one over an ended one, and one someone replaced since
    const target = { spaceId: "space-1", id: "letter-1" };

    expect([undo(20, 30), undo(5, 30), undo(null, 30), undo(null, 40)]).toEqual([
        [{ ...target, until: 20 }],
        [{ ...target, until: null }],
        [{ ...target, until: null }],
        undefined,
    ]);
});

/** Read the inputs undoing a snooze over an earlier one, as the object stands since. */
function undo(before: number | null, current: number) {
    const step = {
        object: letter,
        name: "snooze",
        input: { spaceId: "space-1", id: "letter-1", until: 30 },
        before: { id: "letter-1", snoozedUntil: before, snoozedAt: null },
        after: { id: "letter-1", snoozedUntil: 30, snoozedAt: 10 },
        current: { id: "letter-1", snoozedUntil: current, snoozedAt: 10 },
    };

    return Snoozable.back(step)?.map(({ input }) => input);
}
