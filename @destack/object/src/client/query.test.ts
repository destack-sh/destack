import { principal, relation } from "@destack/access";
import { Expression } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "../test/index.ts";
import { ObjectRemote, Subscription } from "./index.ts";
import { QuerySubject } from "./query.ts";
import { DeviceReplica } from "../device/index.ts";
import { defineObject, field, RICH_TEXT, searchable } from "../index.ts";
import { space } from "../test/space.ts";

/** Notes searched by their title. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string()),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [searchable({ text: ["title"] })],
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** Tasks searched by their title. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string()),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [searchable({ text: ["title"] })],
    },
    (method) => ({ list: method.list(), create: method.create() }),
);

/** Pages searched by their title and their rich text. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string()),
            body: field.text(RICH_TEXT),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [searchable({ text: ["title", "body"] })],
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
        update: method.update(),
    }),
);

test("search rows live", async () => {
    // open a client whose server never answers
    const environment = testSimulation().environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ note, task }), {
        environment,
    });
    await DeviceReplica.migrate(
        storage.database,
        schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3"),
        { note, task },
    );
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note, task },
        scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3"),
        caller: principal.user.reference(
            Scope.universe.id,
            "user-01996ab0-0000-7000-8000-000000000003",
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // search for a word's start, add a note with it, and rename the first
    const { id } = await client.note.create({ title: "Order form" }).predicted;
    const live = client
        .$collection(note)
        .findMany({ where: { SEARCH: "ord" }, orderBy: { title: "asc" } })
        .subscribe();
    const read = async () => (await live.read()).map((row) => row.title);
    const first = await read();
    await client.note.create({ title: "Reorder the order book" }).predicted;
    const added = await read();
    await client.note.update({ id, title: "Margins" }).predicted;
    const renamed = await read();
    await live.close();

    // order the notes by how relevant their titles are, as they are added
    for (const title of ["The order book", "Order", "Border order form"]) {
        await client.note.create({ title }).predicted;
    }
    const ordered = client
        .$collection(note)
        .findMany({
            where: { SEARCH: "order" },
            extras: { relevance: Expression.relevance(["title"], "order") },
            orderBy: { relevance: "desc", title: "asc" },
            limit: 3,
        })
        .subscribe();
    const best = (await ordered.read()).map((row) => row.title);
    await client.note.create({ title: "Order form" }).predicted;
    const bestAfter = (await ordered.read()).map((row) => row.title);
    await ordered.close();

    // search both types, as they are added
    const found = client.$search("ord", { types: [note, task], limit: 3 });
    const hits = async () =>
        (await found.read()).hits.map(({ reference, row }) => [reference.type, row["title"]]);
    await client.task.create({ title: "Ord" }).predicted;
    const both = await hits();
    await client.note.create({ title: "ORD" }).predicted;
    const bothAfter = await hits();
    await found.close();
    const blank = client.$search(" ", { types: [task], limit: 3 });
    const every = (await blank.read()).hits.map(({ reference }) => reference.type);
    await blank.close();

    // search as meant where the text finds nothing, until something has it
    const texts = async (text: string) => {
        const search = client.$search(text, { types: [note, task], limit: 3, typos: "correct" });
        const result = await search.read();
        await search.close();

        return [result.text, result.isCorrected, result.hits.length];
    };
    const meant = {
        typo: await texts("ordr"),
        plural: await texts("orders"),
        more: await texts("order invoice"),
        exact: await texts("order"),
        digit: await texts("order 194"),
        none: await texts("zebra"),
    };
    const typo = client.$search("odrer", { types: [note, task], limit: 3, typos: "correct" });
    const stopping = new AbortController();
    const watched = Subscription.watch(typo, stopping.signal);
    const nextText = async () => {
        const next = await watched.next();

        return next.done === true
            ? undefined
            : [next.value.value.text, next.value.value.isCorrected, next.value.value.hits.length];
    };
    const followed = [await nextText(), await nextText()];
    await client.note.create({ title: "Odrer" }).predicted;
    for (let last = await nextText(); last?.[0] !== "odrer"; last = await nextText()) {
        followed.push(last);
    }
    followed.push(await texts("odrer"));
    stopping.abort();
    await typo.close();
    const kept = client.$search("ordr", { types: [note, task], limit: 3 });
    expect({ meant, followed, kept: await kept.read() }).toEqual({
        meant: {
            typo: ["order", true, 3],
            plural: ["order", true, 3],
            more: ["order", true, 3],
            exact: ["order", false, 3],
            digit: ["order 194", false, 0],
            none: ["zebra", false, 0],
        },
        followed: [
            ["odrer", false, 0],
            ["order", true, 3],
            ["odrer", false, 1],
        ],
        kept: { text: "ordr", isCorrected: false, hits: [] },
    });
    await kept.close();

    expect({ both, bothAfter, every }).toEqual({
        both: [
            ["task", "Ord"],
            ["note", "Order"],
            ["note", "Order form"],
        ],
        bothAfter: [
            ["note", "ORD"],
            ["task", "Ord"],
            ["note", "Order"],
        ],
        every: ["task"],
    });
    expect({ first, added, renamed, best, bestAfter }).toEqual({
        first: ["Order form"],
        added: ["Order form", "Reorder the order book"],
        renamed: ["Reorder the order book"],
        best: ["Order", "Border order form", "Reorder the order book"],
        bestAfter: ["Order", "Order form", "Border order form"],
    });
});

test("search rich text as read", async () => {
    // open a client whose server never answers, with a page of a heading, a split word and a mention
    const environment = testSimulation().environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ page }), { environment });
    await DeviceReplica.migrate(
        storage.database,
        schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3"),
        { page },
    );
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { page },
        scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3"),
        caller: principal.user.reference(
            Scope.universe.id,
            "user-01996ab0-0000-7000-8000-000000000003",
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    const { id } = await client.page.create({ title: "Plans" }).predicted;
    await client.$call(page, "edit", {
        id,
        field: "body",
        edits: [
            {
                insert: { type: "heading", value: { level: 1, isToggle: false }, depth: 0 },
                run: "ada.1",
                start: 0,
            },
            { insert: "Harb", run: "ada.1", start: 1, after: { run: "ada.1", offset: 0 } },
            { insert: "our", run: "bob.1", start: 0, after: { run: "ada.1", offset: 4 } },
            {
                insert: { type: "paragraph", value: null, depth: 0 },
                run: "bob.1",
                start: 3,
                after: { run: "bob.1", offset: 2 },
            },
            {
                insert: "The margins 東京都庁",
                run: "bob.1",
                start: 4,
                after: { run: "bob.1", offset: 3 },
            },
        ],
    }).predicted;
    const found = async (text: string) => {
        const live = client.$search(text, { types: [page], limit: 5 });
        const hits = (await live.read()).hits.map(({ row, excerpt }) => [row["title"], excerpt]);
        await live.close();

        return hits;
    };

    expect({
        heading: await found("harbour"),
        acrossBlocks: await found("harbour margins"),
        withTitle: await found("plans margins"),
        joined: await found("harbourthe"),
        han: await found("都庁"),
        title: await found("plans"),
        none: await found("zzz"),
    }).toEqual({
        heading: [["Plans", [{ text: "Harbour" }]]],
        acrossBlocks: [["Plans", [{ text: "Harbour" }]]],
        withTitle: [["Plans", [{ text: "The margins 東京都庁" }]]],
        joined: [],
        han: [["Plans", [{ text: "The margins 東京都庁" }]]],
        title: [["Plans", [{ text: "Harbour" }]]],
        none: [],
    });
});

test("leave a failed readiness to its readers", async () => {
    // fail a lazy read, a single read, and both joined
    const reason = new Error("refused");
    const position = { log: "test", epoch: "0", sequence: 1 };
    const lazy = Subscription.from<number>({
        ready: Promise.reject(reason),
        read: () => Promise.reject(reason),
        latest: () => undefined,
        async *watch() {},
        close: () => Promise.resolve(),
    });
    const once = Subscription.once(Promise.reject<number>(reason), position);
    const joined = Subscription.join(lazy, once, (left, right) => left + right);

    // expect the failure of each read alone, as nobody reads the readiness
    const reads = await Promise.allSettled([lazy, once, joined].map((live) => live.read()));
    const failure = { status: "rejected", reason };
    expect(reads).toEqual([failure, failure, failure]);
});

test("stop a reader between values", async () => {
    // yield one value, then fail on abort
    const reason = new Error("stopped");
    const stopping = new AbortController();
    const position = { log: "test", epoch: "0", sequence: 1 };
    const live = Subscription.from<number>({
        ready: Promise.resolve(),
        read: () => Promise.resolve(1),
        latest: () => undefined,
        async *watch(signal) {
            yield { value: 1, position, isComplete: true };
            signal.throwIfAborted();
        },
        close: () => Promise.resolve(),
    });

    // read one value, then stop
    const either = Subscription.either(
        live,
        () => false,
        () => Promise.resolve(undefined),
    );
    const values = Subscription.watch(either, stopping.signal);
    expect(await values.next()).toEqual({
        done: false,
        value: { value: 1, position, isComplete: true },
    });
    stopping.abort(reason);

    // expect the reason
    await expect(values.next()).rejects.toBe(reason);
});

test("hold back an incomplete read that misses a row", () => {
    // follow a query that has nothing, then a row before and after its home answers, then nothing
    const position = { log: "test", epoch: "0", sequence: 1 };
    const snapshots = [
        { value: [], position, isComplete: false },
        { value: ["Travel"], position, isComplete: false },
        { value: ["Travel"], position, isComplete: true },
        { value: [], position, isComplete: true },
    ];
    const live: Subscription<readonly string[]> = {
        ready: Promise.resolve(),
        read: async () => [],
        latest: () => snapshots[0],
        listen: (observer) => {
            snapshots.forEach((snapshot) => observer.next(snapshot));

            return () => undefined;
        },
        close: async () => {},
    };

    // read what it shows once it needs a row
    const whole = Subscription.whole(live, (rows) => rows.length > 0);
    const seen: (readonly [readonly string[], boolean])[] = [];
    whole.listen({
        next: ({ value, isComplete }) => void seen.push([value, isComplete]),
        error: reportError,
        complete: () => undefined,
    });

    expect({ latest: whole.latest(), seen }).toEqual({
        latest: undefined,
        seen: [
            [["Travel"], false],
            [["Travel"], true],
            [[], true],
        ],
    });
});

test("tell queries apart by type, options and remote", async () => {
    // open a client whose server never answers
    const environment = testSimulation().environment("view");
    const storage = await TestDatabase.create(DeviceReplica.tables({ note, task }), {
        environment,
    });
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d4");
    await DeviceReplica.migrate(storage.database, scope, { note, task });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note, task },
        scope,
        caller: principal.user.reference(
            Scope.universe.id,
            "user-01996ab0-0000-7000-8000-000000000003",
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // ask the same question twice, its options in another order too, then others
    const notes = client.$collection(note);
    const orderBy = { title: "asc", id: "asc" } as const;
    const ask = (search: string) => notes.findMany({ where: { SEARCH: search }, orderBy });
    const asked = ask("ord");
    const others = [
        ask("ord"),
        notes.findMany({ orderBy, where: { SEARCH: "ord" } }),
        notes.findMany({ where: { SEARCH: "ord" }, orderBy: { id: "asc", title: "asc" } }),
        ask("book"),
        client.$collection(task).findMany({}),
    ];

    // expect only the same type and options to ask the same, even through another shape
    expect(others.map((other) => asked.isSame(other))).toEqual([true, true, false, false, false]);
    expect(asked.map((rows) => rows.length).isSame(asked.plain)).toBe(true);
});

test("count a search's matches beyond the hits it lists", async () => {
    // open an offline client with three matches
    const environment = testSimulation().environment("view");
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3");
    const owner = "user-01996ab0-0000-7000-8000-000000000003";
    const storage = await TestDatabase.create(DeviceReplica.tables({ note, task }), {
        environment,
    });
    await DeviceReplica.migrate(storage.database, scope, { note, task });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note, task },
        scope,
        caller: principal.user.reference(Scope.universe.id, owner),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    await client.note.create({ title: "Lemon tart" }).predicted;
    await client.note.create({ title: "Lemon curd" }).predicted;
    await client.task.create({ title: "Buy lemons" }).predicted;

    // list one hit, counted with the others
    const live = client.$search("lemon", { types: [note, task], limit: 1, facets: true });
    const { hits, facets } = await live.read();
    await live.close();

    // count every match by type, app and creator
    const app = note.policy.definition.packageId;
    expect({ hits: hits.length, facets }).toEqual({
        hits: 1,
        facets: {
            type: { note: 2, task: 1 },
            app: { [app]: 3 },
            creator: { [owner]: 3 },
        },
    });
});

test("order a search by the last edit", async () => {
    // open an offline client with two matches
    const simulation = testSimulation();
    const environment = simulation.environment("view");
    const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000d3");
    const storage = await TestDatabase.create(DeviceReplica.tables({ note, task }), {
        environment,
    });
    await DeviceReplica.migrate(storage.database, scope, { note, task });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { note, task },
        scope,
        caller: principal.user.reference(
            Scope.universe.id,
            "user-01996ab0-0000-7000-8000-000000000003",
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    await client.note.create({ title: "Lemon" }).predicted;
    await simulation.sleep(1000);
    await client.note.create({ title: "Notes on the lemon harvest" }).predicted;
    const found = async (sort: "relevance" | "edited") => {
        const live = client.$search("lemon", { types: [note], limit: 5, sort });
        const { hits } = await live.read();
        await live.close();

        return hits.map(({ row }) => row["title"]);
    };

    // list the closest match first
    expect({ relevance: await found("relevance"), edited: await found("edited") }).toEqual({
        relevance: ["Lemon", "Notes on the lemon harvest"],
        edited: ["Notes on the lemon harvest", "Lemon"],
    });
});

test("give a prepared value once, the latest alone", async () => {
    // prepare each value as its own promise settles, zero at once
    const subject = new QuerySubject<number>();
    const preparing = [1, 2, 3].map(() => Promise.withResolvers<void>());
    const prepared = Subscription.prepare(followSubject(subject), (value) =>
        value === 0 ? undefined : nth(preparing, value - 1).promise,
    );
    const seen: unknown[] = [];
    const stop = prepared.listen({
        next: ({ value }) => void seen.push(value),
        error: (error) => void seen.push(error),
        complete: () => undefined,
    });
    const position = { log: "log", epoch: "epoch", sequence: 1 };
    const give = (value: number) => subject.next({ value, position, isComplete: true });

    // give zero, then one and two, of which two settles first
    give(0);
    give(1);
    give(2);
    nth(preparing, 1).resolve();
    await Promise.resolve();
    nth(preparing, 0).resolve();
    await Promise.resolve();

    // fail the third
    const failure = new TypeError("its type is missing");
    give(3);
    nth(preparing, 2).reject(failure);
    await Promise.resolve();
    await Promise.resolve();
    stop();

    expect(seen).toEqual([0, 2, failure]);
});

test("replace a subscription once another opens", async () => {
    // follow one of two subscriptions, noting what each gives and closes
    const position = { log: "log", epoch: "epoch", sequence: 1 };
    const failure = new TypeError("its chain is missing");
    const run = async (change: "open" | "open unheard" | "close" | "fail") => {
        const [first, second] = [new QuerySubject<string>(), new QuerySubject<string>()];
        const opening = Promise.withResolvers<void>();
        const seen: unknown[] = [];
        const noted = (name: string, subject: QuerySubject<string>) => ({
            ...followSubject(subject),
            close: async () => {
                seen.push(`close ${name}`);
                subject.complete();
            },
        });
        const live = Subscription.replace(noted("first", first), async () => {
            await opening.promise;

            return noted("second", second);
        });
        const listen = () =>
            live.listen({
                next: ({ value, isComplete }) => void seen.push([value, isComplete]),
                error: (error) => void seen.push(error),
                complete: () => void seen.push("complete"),
            });

        // give a value of each, before the change
        first.next({ value: "alone", position, isComplete: true });
        second.next({ value: "chain", position, isComplete: true });
        const stop = change === "open unheard" ? undefined : listen();
        if (change === "close") {
            await live.close();
        }

        // open the other or fail, then listen where nobody did
        if (change === "fail") {
            opening.reject(failure);
        } else {
            opening.resolve();
        }
        await live.ready.catch(() => undefined);
        const stopLast = change === "open unheard" ? listen() : undefined;
        const latest = live.latest();
        stop?.();
        stopLast?.();

        return { seen, latest: [latest?.value, latest?.isComplete] };
    };

    // expect the first incomplete, and the other only once it opens in place
    expect([
        await run("open"),
        await run("open unheard"),
        await run("close"),
        await run("fail"),
    ]).toEqual([
        {
            seen: [["alone", false], "close first", ["chain", true]],
            latest: ["chain", true],
        },
        { seen: ["close first", ["chain", true]], latest: ["chain", true] },
        {
            seen: [["alone", false], "close first", "complete", "close second"],
            latest: ["alone", false],
        },
        { seen: [["alone", false], failure], latest: ["alone", false] },
    ]);
});

/** Follow a subject as a subscription. */
function followSubject<Value>(subject: QuerySubject<Value>): Subscription<Value> {
    const latest = () => present(subject.latest, "the subject's value").value;

    return {
        ready: Promise.resolve(),
        read: async () => latest(),
        latest: () => subject.latest,
        listen: (observer) => subject.listen(observer),
        close: async () => undefined,
    };
}
