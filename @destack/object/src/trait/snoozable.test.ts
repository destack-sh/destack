import { principal, relation, through } from "@destack/access";
import { Moment } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { type JsonObject, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field, QueryTime, snoozable, Snoozable } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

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
            repliedAt: field.time().optional(),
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
    const create = async (title: string, reply: { readonly repliedAt?: number } = {}) =>
        (await alice.letter.create({ spaceId, title, ...reply })).id;
    const [first, second, third] = [
        await create("A"),
        await create("B", { repliedAt: now - HOUR }),
        await create("C"),
    ];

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

test("undo a second snooze to the first, unless that is over or has news", async () => {
    // serve letters alice owns, one without a reply
    await using objects = await TestObjectStore.open({
        packages: [lettersPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000331"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { environment, simulation, store, scope: spaceId } = objects;
    const alice = objects.as(users.alice).client(lettersPackage);
    const start = environment.clock.now();
    const run = async (name: string, input: JsonObject) => {
        const caller = userContext(users.alice, spaceId, { environment }).access();
        const id = RequestId.create(environment);
        await store.mutate(caller, { id, calls: [letter.record(name, input, spaceId)] });

        return id;
    };

    // snooze each for an hour, then for a day, some with a reply before or after that
    const letters: { readonly id: string; readonly request: string }[] = [];
    const titles = ["quiet", "replied before", "replied after"];
    for (const [index, title] of titles.entries()) {
        const { id } = await alice.letter.create({ spaceId, title });
        await alice.letter.snooze({ spaceId, id, until: start + HOUR });
        await simulation.jump(start + (3 * index + 1) * 1000);
        if (title === "replied before") {
            await alice.letter.update({ spaceId, id, repliedAt: environment.clock.now() });
        }
        await simulation.jump(start + (3 * index + 2) * 1000);
        const request = await run("snooze", { id, until: start + 24 * HOUR });
        if (title === "replied after") {
            await simulation.jump(start + (3 * index + 3) * 1000);
            await alice.letter.update({ spaceId, id, repliedAt: environment.clock.now() });
        }
        letters.push({ id, request });
    }
    const late = await alice.letter.create({ spaceId, title: "undone late" });
    await alice.letter.snooze({ spaceId, id: late.id, until: start + HOUR });
    const request = await run("snooze", { id: late.id, until: start + 24 * HOUR });

    // undo each second snooze, the last one once the first is over
    for (const each of letters) {
        await run("undo", each);
    }
    const read = async () =>
        (await alice.letter.findMany({ scope: spaceId, orderBy: { id: "asc" } })).map((row) => [
            row.title,
            row.snoozedUntil,
        ]);
    const undone = await read();
    await simulation.jump(start + 2 * HOUR);
    await run("undo", { id: late.id, request });

    expect({ undone, late: (await read()).at(-1) }).toEqual({
        undone: [
            ["quiet", start + HOUR],
            ["replied before", null],
            ["replied after", null],
            ["undone late", start + 24 * HOUR],
        ],
        late: ["undone late", null],
    });
});

test("leave a snooze someone replaced since", () => {
    const step = {
        object: letter,
        name: "snooze",
        input: { spaceId: "space-1", id: "letter-1", until: 30 },
        before: { id: "letter-1", snoozedUntil: null, snoozedAt: null },
        after: { id: "letter-1", snoozedUntil: 30, snoozedAt: 10 },
        current: { id: "letter-1", snoozedUntil: 40, snoozedAt: 20 },
    };

    expect(Snoozable.inverse(step, 25)).toBe(undefined);
});

test("refuse news in an unknown field", () => {
    expect(() =>
        defineObject({
            name: "parcel",
            plural: "parcels",
            title: t`parcels`,
            scope: space,
            fields: {},
            access: { permissions: { read: through("scope", "read") } },
            traits: [snoozable({ by: "read", since: "arrivedAt" })],
        }).requireValid(),
    ).toThrow(new TypeError("object parcel snoozes since unknown field 'arrivedAt'"));
});
