import { worldTelemetry } from "../test/world.ts";
import { users } from "../../tests/fixture/user.ts";
import { expect, test, onTestFinished, vi } from "@destack/test";
import { Expression } from "@destack/db";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { note, notebook } from "../test/note.ts";
import { DurableParameters } from "../replica/replica.ts";
import { QUERY_TTL } from "../replica/shape.ts";
import { Duration, type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { testSimulation } from "@destack/test/world";
import { Subscription } from "../client/index.ts";

/** The rows an include adds, read for their titles. */
const TITLED_ROWS = schema.array(schema.looseObject({ title: schema.string() }));

test("read predicted query results", async () => {
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice, []);

    // read notebooks with their first two notes and note counts
    const books = device.client.notebook
        .findMany({
            orderBy: { name: "asc" },
            with: { notes: { orderBy: { title: "asc" }, limit: 2 } },
            extras: { size: Expression.rollup("count", "notes") },
        })
        .subscribe();
    const counts = device.client.note
        .aggregate({
            where: { title: { ne: "" } },
            groupBy: ["parentId"],
            values: { notes: { function: "count" } },
        })
        .subscribe();
    const shelf = async () =>
        (await books.read()).map((book) => [
            book.name,
            book.notes.map((entry) => entry.title),
            { notes: book.size },
        ]);

    // predict a notebook with three notes offline and read them at once
    const created = device.client.$mutation(async (mutation) => {
        const book = await mutation.collection(notebook).create({ name: "Travel" });
        for (const title of ["Tickets", "Packing", "Maps"]) {
            await mutation.collection(note).create({ parent: { id: book.id }, title });
        }

        return book.id;
    });
    const bookId = await created.predicted;
    expect(await shelf()).toEqual([["Travel", ["Maps", "Packing"], { notes: 3 }]]);
    expect(await counts.read()).toEqual([{ group: { parentId: bookId }, values: { notes: 3 } }]);

    // stay the same once the server executed them and the replica has its rows
    device.online();
    await created;
    await Promise.all([books.ready, counts.ready]);
    expect([await shelf(), await counts.read()]).toEqual([
        [["Travel", ["Maps", "Packing"], { notes: 3 }]],
        [{ group: { parentId: bookId }, values: { notes: 3 } }],
    ]);

    // count a fourth note at once, before the server counts it
    const fourth = device.client.note.create({ parent: { id: bookId }, title: "Visa" });
    await fourth.predicted;
    expect([await counts.read(), await shelf()]).toEqual([
        [{ group: { parentId: bookId }, values: { notes: 4 } }],
        [["Travel", ["Maps", "Packing"], { notes: 4 }]],
    ]);
    await fourth;
    expect([await counts.read(), await shelf()]).toEqual([
        [{ group: { parentId: bookId }, values: { notes: 4 } }],
        [["Travel", ["Maps", "Packing"], { notes: 4 }]],
    ]);
});

test("watch local changes", async () => {
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice, []);
    const books = device.client.notebook
        .findMany({
            orderBy: { name: "asc" },
            with: { notes: { orderBy: { title: "asc" } } },
            extras: { size: Expression.rollup("count", "notes") },
        })
        .subscribe();
    const controller = new AbortController();
    const watched = Subscription.watch(books, controller.signal);
    const shelf = async () => {
        const next = await watched.next();
        if (next.done === true) {
            throw new TypeError("the watch ended");
        }

        return next.value.value.map((book) => [
            book.name,
            book.notes.map((entry) => entry.title),
            { notes: book.size },
        ]);
    };

    // read nothing before the predictions and each notebook after its predictions
    expect(await shelf()).toEqual([]);
    const work = await device.client.notebook.create({ name: "Work" }).predicted;
    expect(await shelf()).toEqual([["Work", [], { notes: 0 }]]);

    // follow a predicted note into its notebook and its count
    await device.client.note.create({ parent: { id: work.id }, title: "Plan" }).predicted;
    expect(await shelf()).toEqual([["Work", ["Plan"], { notes: 1 }]]);
    controller.abort();
});

test("page with includes and groups", async () => {
    const { connect, procedures } = await serveNotes();
    const alice = connect(users.alice);
    const api = procedures(users.alice);

    // file two notebooks with notes
    const book = async (name: string, titles: readonly string[]) => {
        const created = await alice.notebook.create({
            spaceId,
            name,
        });
        for (const title of titles) {
            await alice.note.create({
                spaceId,
                parent: { id: created.id },
                title,
            });
        }

        return created.id;
    };
    const home = await book("Home", ["Chores", "Budget", "Garden"]);
    const travel = await book("Travel", ["Maps"]);

    // list one notebook per page, with its first two notes and its note count beside it
    const query = {
        spaceId,
        orderBy: { name: "asc" } as const,
        limit: 1,
        with: { notes: { orderBy: { title: "asc" } as const, limit: 2 } },
        extras: { size: Expression.rollup("count", "notes") },
    };
    const first = await api.notebook.list(query);
    const second = await api.notebook.list({
        ...query,
        cursor: present(first.cursor, "the first page's cursor"),
    });
    expect([
        first.items.map((item) => item.name),
        includedTitles(first, "notes", home),
        { notes: readExtras(first.extras, home)["size"] },
        second.items.map((item) => item.name),
        includedTitles(second, "notes", travel),
        second.cursor,
    ]).toEqual([["Home"], ["Budget", "Chores"], { notes: 3 }, ["Travel"], ["Maps"], null]);

    // measure the notes per notebook instead of listing them
    const counted = await api.note.list({
        spaceId,
        aggregate: { groupBy: ["parentId"], values: { notes: { function: "count" } } },
    });
    expect(
        present(counted.groups, "the note groups").toSorted((left, right) =>
            present(left.values["notes"], "a group's note count") >
            present(right.values["notes"], "a group's note count")
                ? -1
                : 1,
        ),
    ).toEqual([
        { group: { parentId: home }, values: { notes: 3 } },
        { group: { parentId: travel }, values: { notes: 1 } },
    ]);
});

test("sort by computed values", async () => {
    const { connect, procedures, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const api = procedures(users.alice);

    // file notebooks with three, one and no notes
    const book = async (name: string, notes: number) => {
        const created = await alice.notebook.create({
            spaceId,
            name,
        });
        for (let index = 0; index < notes; index += 1) {
            await alice.note.create({
                spaceId,
                parent: { id: created.id },
            });
        }

        return created.id;
    };
    const home = await book("Home", 3);
    const travel = await book("Travel", 1);
    await book("Empty", 0);

    // page the notebooks with notes, fullest first, with their share of ten notes
    const extras = {
        share: Expression.divide(Expression.column("noteCount"), Expression.literal(10)),
        label: Expression.coalesce(Expression.column("name"), Expression.literal("untitled")),
    };
    const query = {
        spaceId,
        extras,
        where: { share: { gt: 0 } },
        orderBy: { share: "desc" } as const,
        limit: 1,
    };
    const first = await api.notebook.list(query);
    const second = await api.notebook.list({
        ...query,
        cursor: present(first.cursor, "the first page's cursor"),
    });
    expect([
        first.items.map((item) => item.name),
        first.extras,
        second.items.map((item) => item.name),
        second.extras,
        second.cursor,
    ]).toEqual([
        ["Home"],
        { [home]: { share: 0.3, label: "Home" } },
        ["Travel"],
        { [travel]: { share: 0.1, label: "Travel" } },
        null,
    ]);

    // read the same query from a local replica, the computed values inline
    const device = await openDevice(users.alice, []);
    device.online();
    const local = device.client.notebook
        .findMany({
            extras,
            where: { share: { gt: 0 } },
            orderBy: query.orderBy,
        })
        .subscribe();
    await local.ready;
    expect((await local.read()).map((row) => [row["name"], row["share"], row["label"]])).toEqual([
        ["Home", 0.3, "Home"],
        ["Travel", 0.1, "Travel"],
    ]);
});

test("filter by related rows", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);

    // file notebooks with a starred, a trashed starred, and no starred note
    const book = async (name: string, starred: boolean) => {
        const created = await alice.notebook.create({
            spaceId,
            name,
        });
        const filed = await alice.note.create({
            spaceId,
            parent: { id: created.id },
            starred,
        });

        return { id: created.id, note: filed.id };
    };
    await book("Home", true);
    const trashed = await book("Travel", true);
    await book("Work", false);
    await alice.note.delete({
        spaceId,
        id: trashed.note,
    });

    // list them on the server, and read them from a device's replica
    const query = {
        where: { notes: { starred: true } },
        orderBy: { name: "asc" } as const,
    };
    const listed = await alice.notebook.findMany({ scope: spaceId, ...query });
    const device = await openDevice(users.alice, []);
    device.online();
    const local = device.client.notebook.findMany(query).subscribe();
    await local.ready;
    expect([
        listed.map((item) => item.name),
        (await local.read()).map((row) => row["name"]),
    ]).toEqual([["Home"], ["Home"]]);
});

test("follow a merged feed", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { clock } = simulation;
    const { openDevice } = await serveNotes({ simulation });
    const device = await openDevice(users.alice, []);

    // follow notebooks and notes together, newest first, three at most
    const activity = device.client.$union(
        { notebooks: device.client.notebook.findMany(), notes: device.client.note.findMany() },
        { orderBy: { createdAt: "desc" }, limit: 3 },
    );
    const controller = new AbortController();
    const watched = Subscription.watch(activity, controller.signal);
    const next = async () => {
        const read = await watched.next();
        if (read.done === true) {
            throw new TypeError("the watched activity ended");
        }

        return unionNames(read.value.value);
    };

    // file a notebook with two notes, a millisecond apart, and read the newest three
    const book = await device.client.notebook.create({ name: "Home" }).predicted;
    for (const title of ["Chores", "Budget"]) {
        await simulation.jump(clock.now() + 1);
        await device.client.note.create({ parent: { id: book.id }, title }).predicted;
    }
    await simulation.jump(clock.now() + 1);
    await device.client.notebook.create({ name: "Travel" }).predicted;
    expect(unionNames(await activity.read())).toEqual([
        "notebooks:Travel",
        "notes:Budget",
        "notes:Chores",
    ]);

    // watch the same feed as local commits change it
    let latest = await next();
    while (latest.length < 3) {
        latest = await next();
    }
    expect(latest).toEqual(["notebooks:Travel", "notes:Budget", "notes:Chores"]);
    controller.abort();
    await activity.close();
});

test("sort by a parent's field", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);

    // file notes in two notebooks, the later notebook first by name
    const book = async (name: string, titles: readonly string[]) => {
        const created = await alice.notebook.create({
            spaceId,
            name,
        });
        for (const title of titles) {
            await alice.note.create({
                spaceId,
                parent: { id: created.id },
                title,
            });
        }
    };
    await book("Work", ["Plan"]);
    await book("Home", ["Garden", "Budget"]);

    // sort by the notebook's name and the title, on the server and in a device's replica
    const query = {
        extras: { notebook: Expression.lookup("parent", "name") },
        orderBy: { notebook: "asc", title: "asc" } as const,
    };
    const listed = await alice.note.findMany({ scope: spaceId, ...query });
    const device = await openDevice(users.alice, []);
    device.online();
    const local = device.client.note.findMany(query).subscribe();
    await local.ready;
    expect([
        listed.map((item) => [item.notebook, item.title]),
        (await local.read()).map((row) => [row["notebook"], row["title"]]),
    ]).toEqual([
        [
            ["Home", "Budget"],
            ["Home", "Garden"],
            ["Work", "Plan"],
        ],
        [
            ["Home", "Budget"],
            ["Home", "Garden"],
            ["Work", "Plan"],
        ],
    ]);
});

test("sort by aggregates", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);

    // file notebooks with two, one and no starred notes, one of Work's in the trash
    const book = async (name: string, starred: number) => {
        const created = await alice.notebook.create({
            spaceId,
            name,
        });
        const notes: string[] = [];
        for (let index = 0; index < starred; index += 1) {
            const filed = await alice.note.create({
                spaceId,
                parent: { id: created.id },
                starred: true,
            });
            notes.push(filed.id);
        }

        return notes;
    };
    await book("Home", 2);
    const work = await book("Work", 2);
    await book("Travel", 0);
    await alice.note.delete({
        spaceId,
        id: present(work[0], "the first work note"),
    });

    // order them by their starred notes and by name, on the server and in a device's replica
    const query = {
        extras: {
            starred: Expression.rollup("count", "notes", { where: { starred: true } }),
        },
        orderBy: { starred: "desc", name: "asc" } as const,
    };
    const listed = await alice.notebook.findMany({ scope: spaceId, ...query });
    const device = await openDevice(users.alice, []);
    device.online();
    const local = device.client.notebook.findMany(query).subscribe();
    await local.ready;
    expect([
        listed.map((item) => [item.name, item.starred]),
        (await local.read()).map((row) => [row["name"], row["starred"]]),
    ]).toEqual([
        [
            ["Home", 2],
            ["Work", 1],
            ["Travel", 0],
        ],
        [
            ["Home", 2],
            ["Work", 1],
            ["Travel", 0],
        ],
    ]);
});

test("linger after close", async () => {
    const { connect, openDevice, environment } = await serveNotes();
    const alice = connect(users.alice);
    const device = await openDevice(users.alice, []);
    device.online();

    // close the query, which stays followed for its time to live
    const followed = device.client.notebook.findMany({}).subscribe();
    await followed.ready;
    await followed.close();

    // receive a notebook the server creates after the close into the local replica
    await alice.notebook.create({
        spaceId,
        name: "Later",
    });
    const database = device.client.$database;
    await database.log.waitUntil(
        async () =>
            (await database.select().from(notebook.table)).some((row) => row.name === "Later"),
        environment.clock.timeout(4000),
    );
});

test("evict past the storage budget", async () => {
    const { connect, openDevice, environment, simulation } = await serveNotes();
    const alice = connect(users.alice);
    for (const name of ["Home", "Work", "Travel"]) {
        await alice.notebook.create({
            spaceId,
            name,
        });
    }
    const device = await openDevice(users.alice, [], {
        storage: { rows: 2 },
    });
    device.online();
    const database = device.client.$database;
    const names = async () =>
        (await database.select().from(notebook.table)).map((row) => row.name).toSorted();

    // follow home and every notebook, refused past the budget while both stay open
    const home = device.client.notebook.findMany({ where: { name: "Home" } }).subscribe();
    const every = device.client.notebook.findMany({}).subscribe();
    await Promise.all([home.ready, every.ready]);
    const telemetry = worldTelemetry(environment);
    await simulation.until(() => telemetry.exceptions().length > 0);
    const refused = telemetry.take();

    // close every notebook's query, kept live for its time to live
    await every.close();
    await simulation.sleep(Duration.milliseconds(QUERY_TTL));

    // delete the notebooks past the budget, and store the home notebook
    const waiting = new AbortController();
    onTestFinished(() => waiting.abort());
    await database.log.waitUntil(async () => (await names()).length === 1, waiting.signal);
    const remaining = await names();
    await home.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    expect([refused, remaining, await names()]).toEqual([
        [
            {
                scope: "@destack/db",
                name: "FamilyError",
                message: "local replica has 3 rows, more than 2, for open queries",
            },
        ],
        ["Home"],
        ["Home"],
    ]);
});

test("read a closed query offline", async () => {
    // follow the notebooks on a device with a limit, then close the query
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Home" });
    const device = await openDevice(users.alice, [], { storage: { rows: 10 } });
    device.online();
    const notebooks = device.client.notebook.findMany({}).subscribe();
    await notebooks.ready;
    await notebooks.close();

    // open the query again offline
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    const followed = (await device.client.$store.followers()).flatMap(({ queries }) => queries);
    await device.offline();
    const reopened = device.client.notebook.findMany({}).subscribe();
    onTestFinished(() => reopened.close());
    const names = (await reopened.read()).map(({ name }) => name);
    expect({ followed, names }).toEqual({ followed: [], names: ["Home"] });
});

test("count rows beside stored rows", async () => {
    // store the notebooks of a closed query
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Home" });
    const device = await openDevice(users.alice, [], { storage: { rows: 10 } });
    device.online();
    const notebooks = device.client.notebook.findMany({}).subscribe();
    await notebooks.ready;
    await notebooks.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));

    // count the notebooks, closing the device to settle its work
    const report = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
    const groups = await device.client.notebook.aggregate({
        values: { notebooks: { function: "count" } },
    });
    await device.client.$close();
    expect({ groups, reported: report.mock.calls }).toEqual({
        groups: [{ group: {}, values: { notebooks: 1 } }],
        reported: [],
    });
});

test("store a row of two closed queries", async () => {
    // follow every notebook, and the home notebook alone
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    for (const name of ["Home", "Work", "Travel"]) {
        await alice.notebook.create({ spaceId, name });
    }
    const device = await openDevice(users.alice, [], { storage: { rows: 2 } });
    device.online();
    const { $database: database } = device.client;
    const stored = async () =>
        (await database.select().from(notebook.table)).map((row) => row.name);
    const home = device.client.notebook.findMany({ where: { name: "Home" } }).subscribe();
    const every = device.client.notebook.findMany({}).subscribe();
    await Promise.all([home.ready, every.ready]);

    // close the larger query first, then the query of the home notebook
    await every.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    const first = await stored();
    await home.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    expect([first, await stored()]).toEqual([["Home"], ["Home"]]);
    worldTelemetry(device.client.$environment).take();
});

test("drop the older of two closed queries", async () => {
    // close the query of every notebook, then the query of the home notebook
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    for (const name of ["Home", "Work", "Travel"]) {
        await alice.notebook.create({ spaceId, name });
    }
    const device = await openDevice(users.alice, [], { storage: { rows: 3 } });
    device.online();
    const { $database: database } = device.client;
    const stored = async () =>
        (await database.select().from(notebook.table)).map((row) => row.name).toSorted();
    const home = device.client.notebook.findMany({ where: { name: "Home" } }).subscribe();
    const every = device.client.notebook.findMany({}).subscribe();
    await Promise.all([home.ready, every.ready]);
    await every.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    await home.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));
    const closed = await stored();

    // follow a fourth notebook, past the limit of three rows
    await alice.notebook.create({ spaceId, name: "Garden" });
    const garden = device.client.notebook.findMany({ where: { name: "Garden" } }).subscribe();
    onTestFinished(() => garden.close());
    await garden.ready;
    await expect.poll(stored).toEqual(["Garden", "Home"]);
    expect(closed).toEqual(["Home", "Travel", "Work"]);
    worldTelemetry(device.client.$environment).take();
});

test("leave deleted rows out of a reopened query", async () => {
    // store the notebooks of a closed query
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    const home = await alice.notebook.create({ spaceId, name: "Home" });
    await alice.notebook.create({ spaceId, name: "Work" });
    const device = await openDevice(users.alice, [], { storage: { rows: 10 } });
    device.online();
    const notebooks = device.client.notebook.findMany({}).subscribe();
    await notebooks.ready;
    await notebooks.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));

    // delete a notebook on the server, and open the query again
    await alice.notebook.delete({ spaceId, id: home.id });
    const reopened = device.client.notebook.findMany({}).subscribe();
    onTestFinished(() => reopened.close());
    await reopened.ready;
    const live = (await reopened.read()).map(({ name }) => name);

    // delete the stored notebook too
    const { $database: database } = device.client;
    const stored = async () =>
        (await database.select().from(notebook.table)).map((row) => row.name);
    await expect.poll(stored).toEqual(["Work"]);
    expect(live).toEqual(["Work"]);
});

test("change a stored row offline", async () => {
    // store the notebook of a closed query
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);
    const home = await alice.notebook.create({ spaceId, name: "Home" });
    const device = await openDevice(users.alice, [], { storage: { rows: 10 } });
    device.online();
    const notebooks = device.client.notebook.findMany({}).subscribe();
    await notebooks.ready;
    await notebooks.close();
    await simulation.sleep(3 * Duration.milliseconds(QUERY_TTL));

    // rename the notebook offline, then connect
    await device.offline();
    const reopened = device.client.notebook.findMany({}).subscribe();
    onTestFinished(() => reopened.close());
    const names = async () => (await reopened.read()).map(({ name }) => name);
    const call = device.client.notebook.update({ spaceId, id: home.id, name: "House" });
    await simulation.sleep(1000);
    const offline = await names();
    device.online();
    await call;
    await reopened.ready;
    const served = (await alice.notebook.findMany({ scope: spaceId })).map(({ name }) => name);
    expect({ offline, online: await names(), served }).toEqual({
        offline: ["House"],
        online: ["House"],
        served: ["House"],
    });
});

test("describe the replica", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({
        spaceId,
        name: "Home",
    });
    const device = await openDevice(users.alice, [], {
        storage: { rows: 10 },
    });
    device.online();

    // follow the notebooks
    const notebooks = device.client.notebook.findMany({}).subscribe();
    await notebooks.ready;

    // describe the budgeted replica, the open query, and an empty outbox
    const inspection = await device.client.$inspect();
    expect([
        inspection.rows,
        inspection.storage,
        inspection.followed.map((entry) => entry.expiresAt),
        inspection.replica.isLaidOut,
        Object.keys(
            DurableParameters.parse(
                present(inspection.replica.subscription, "the replica's subscription").parameters,
            ).queries ?? {},
        ).length,
        inspection.mutations,
    ]).toEqual([
        { edit: 0, notebook: 1, note: 0 },
        { rows: 10 },
        [null],
        true,
        1,
        { pending: [], executed: 0, rejected: 0 },
    ]);
});

test("reuse unchanged row objects", async () => {
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice, []);

    // predict a notebook with three notes, and watch them by title
    const created = device.client.$mutation(async (mutation) => {
        const book = await mutation.collection(notebook).create({ name: "Kitchen" });
        const ids: string[] = [];
        for (const title of ["Apples", "Bread", "Cheese"]) {
            ids.push(
                (await mutation.collection(note).create({ parent: { id: book.id }, title })).id,
            );
        }

        return ids;
    });
    const [apples] = await created.predicted;
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    const watched = Subscription.watch(
        device.client.note.findMany({ orderBy: { title: "asc" } }).subscribe(),
        stop.signal,
    );
    const next = async () => {
        const read = await watched.next();
        if (read.done === true) {
            throw new Error("the watch ended");
        }

        return read.value.value;
    };
    const initial = await next();

    // rename the first note past the others
    await device.client.note.update({ id: present(apples, "the apples note"), title: "Dates" })
        .predicted;
    const renamed = await next();

    // reuse the two unchanged notes as the same objects, and present the renamed one anew
    expect([
        renamed.map((row) => row["title"]),
        renamed[0] === initial[1],
        renamed[1] === initial[2],
        renamed[2] === initial[0],
    ]).toEqual([["Bread", "Cheese", "Dates"], true, true, false]);
});

/** Read the titles of the records a listed row includes under a name, as its page writes them. */
function includedTitles(
    listed: {
        readonly included?: { readonly records: JsonObject; readonly relations: JsonObject };
    },
    name: string,
    id: string,
): string[] {
    // read the identifiers the row relates under the name, then their included records
    const { records, relations } = present(listed.included, "the page's included records");
    const related = JsonValue.object(present(relations[id], `the relations of ${id}`))[name];
    const ids = schema.array(schema.string()).parse(related);

    return TITLED_ROWS.parse(ids.map((each) => records[each])).map((row) => row.title);
}

/** Read the extras a listed query computes for one row. */
function readExtras<Value>(
    extras: Readonly<Record<string, Readonly<Record<string, Value>>>> | undefined,
    id: string,
): Readonly<Record<string, Value>> {
    return present(present(extras, "the extras")[id], `the extras of ${id}`);
}

/** Label each entry of a union by its member and its notebook's name or note's title. */
function unionNames(
    entries: readonly (
        | { readonly name: "notebooks"; readonly row: { readonly name: string } }
        | { readonly name: "notes"; readonly row: { readonly title: string } }
    )[],
): string[] {
    return entries.map((entry) =>
        entry.name === "notebooks" ? `notebooks:${entry.row.name}` : `notes:${entry.row.title}`,
    );
}
