import { PackageId, PackageVersion } from "@destack/package";
import { nested } from "../trait/nested.ts";
import {
    serversOf,
    testEvents,
    testIdentity,
    TestObjectStore,
    testSimulation,
} from "../test/index.ts";
import { principal, relation, through, PRESENT } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Identifier, present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { expect, onTestFinished, test } from "@destack/test";
import {
    archivable,
    defineObject,
    definePackage,
    field,
    numbered,
    type ObjectType,
    presentable,
    searchable,
    shareable,
    tablesOf,
    tagging,
    TextSequence,
    trashable,
} from "../index.ts";
import { SEARCH_LIMIT, type SearchOptions } from "../client/search.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { SearchProjector } from "./projector.ts";
import { searchDocumentTable } from "./table.ts";

/** The space holding the searched objects. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f1");

/** Presentable pages with rich text, searchable across the space. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            summary: field
                .string()
                .optional()
                .labeled(t.context("label")`summary`),
            body: field.text(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            presentable({ title: "title", subtitle: "summary" }),
            searchable({ text: ["body"] }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
        list: method.list(),
    }),
);

/** Presentable tasks without rich text, searchable across the space. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            summary: field
                .string()
                .optional()
                .labeled(t.context("label")`summary`),
            status: field
                .string()
                .optional()
                .labeled(t.context("label")`status`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            presentable({ title: "title", subtitle: "summary" }),
            searchable({ filter: ["status"] }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
        list: method.list(),
    }),
);

/** Letters of another package than the tasks'. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [presentable({ title: "title" }), searchable({})],
    },
    (method) => ({ create: method.create() }),
    {
        package: PackageVersion.parse({
            id: "package-01a20874-9902-72d2-82c8-45c26af8a822",
            name: "@example/letters",
            version: "2026.9.0",
        }),
    },
);

/** An internal audit object, which declares no search. */
const audit = defineObject(
    {
        name: "audit",
        plural: "audits",
        title: t`${plural(argument("count"), { one: "audit", other: "audits" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({
        create: method.create(),
        list: method.list(),
    }),
);

/** The tasks of a release declaring no search, sharing the task table. */
const hiddenTask = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            summary: field
                .string()
                .optional()
                .labeled(t.context("label")`summary`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [presentable({ title: "title", subtitle: "summary" })],
    },
    (method) => ({
        create: method.create(),
        list: method.list(),
    }),
);

/** A package the store serves no objects of. */
const OTHER_PACKAGE = PackageId.parse("package-01a20874-9902-72d2-82c8-45c26af8a821");

test("search across presentable types with access control, text edits, typo correction, and opt-out", async () => {
    // set up a database and store serving page, task, and opted-out audit
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { page, task, audit }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page, task, audit]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const bob = userContext(users.bob, spaceId, { environment: world }).access();

    // create objects for Alice and Bob, including an opted-out audit entry
    const [createdPage, createdTask] = await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("create", {
                spaceId,
                title: "Architecture roadmap",
                summary: "Q3 systems plan",
            }),
            task.call("create", {
                spaceId,
                title: "Verify deployment",
                summary: "Run staging smoke tests",
            }),
            audit.call("create", {
                spaceId,
                title: "Deployment audit secret",
            }),
        ],
    });
    await store.mutate(bob, {
        id: RequestId.create(world),
        calls: [
            task.call("create", {
                spaceId,
                title: "Bob private deployment note",
                summary: "Only Bob can read this",
            }),
        ],
    });

    // edit Alice's page body with a searchable term not in its title
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("edit", {
                spaceId,
                id: createdPage.id,
                field: "body",
                edits: new TextSequence().change(
                    {
                        from: 0,
                        to: 0,
                        insert: "Intro\n\uFFFCZero-downtime deployment with \uFFFC guide.",
                    },
                    { run: "r1", offset: 0 },
                ),
            }),
        ],
    });

    // search across all presentable types for Alice with facets enabled
    const aliceHits = await store.search(alice, spaceId, "deployment", { limit: 10, facets: true });
    expect(aliceHits.isCorrected).toBe(false);
    expect(aliceHits.facets).toEqual({
        type: { page: 1, task: 1 },
        app: { [page.policy.definition.packageId]: 2 },
        creator: { [users.alice]: 2 },
    });
    expect(
        aliceHits.hits
            .map((hit) => hit.reference.type)
            .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["page", "task"]);
    expect(
        aliceHits.hits
            .map((hit) => schema.string().parse(hit.row["title"]))
            .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["Architecture roadmap", "Verify deployment"]);
    const pageHit = aliceHits.hits.find((hit) => hit.reference.type === "page");
    // cut the matched line, a literal U+FFFC as a space
    expect(pageHit?.excerpt).toEqual([{ text: "Zero-downtime deployment with guide." }]);

    // cut the body's start for a page found by its title alone
    const titled = await store.search(alice, spaceId, "roadmap", { limit: 10 });
    expect(titled.hits.map((hit) => hit.excerpt)).toEqual([[{ text: "Intro" }]]);

    // quoted phrases match contiguous words only
    const phraseHit = await store.search(alice, spaceId, '"zero-downtime deployment"', {
        limit: 10,
    });
    expect(phraseHit.hits.map((hit) => hit.reference.type)).toEqual(["page"]);
    const phraseMiss = await store.search(alice, spaceId, '"deployment zero-downtime"', {
        limit: 10,
    });
    expect(phraseMiss.hits).toEqual([]);

    // filter by canonical creator subject identifier
    const byAlice = await store.search(alice, spaceId, "deployment", {
        limit: 10,
        where: { owner: { id: users.alice } },
    });
    expect(byAlice.hits.length).toBe(2);
    const byBobAsAlice = await store.search(alice, spaceId, "deployment", {
        limit: 10,
        where: { owner: { id: users.bob } },
    });
    expect(byBobAsAlice.hits).toEqual([]);

    // typo correction resolves misspelled words from rich-text bodies too
    const corrected = await store.search(alice, spaceId, "deploymnt", {
        limit: 10,
        typos: "correct",
    });
    expect(corrected.isCorrected).toBe(true);
    expect(corrected.text).toBe("deployment");
    expect(corrected.hits.length).toBe(2);

    // ensure Bob only sees his own task, never Alice's objects
    const bobHits = await store.search(bob, spaceId, "deployment", { limit: 10 });
    expect(bobHits.hits.map((hit) => hit.row["title"])).toEqual(["Bob private deployment note"]);

    // narrow the search to tasks only
    const tasksOnly = await store.search(alice, spaceId, "deployment", {
        types: [task],
        limit: 10,
    });
    expect(tasksOnly.hits.map((hit) => hit.reference.id)).toEqual([createdTask.id]);

    // return recently updated objects for an empty query
    const recent = await store.search(alice, spaceId, "", { limit: 10 });
    expect(
        recent.hits
            .map((hit) => schema.string().parse(hit.row["title"]))
            .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["Architecture roadmap", "Verify deployment"]);

    // restore the durable checkpoint from __destack_log_checkpoint in a fresh projector
    const restarted = new SearchProjector(store.database, store.objects, () => false);
    await restarted.catchUp();

    // remove the page from universal search once deleted
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [page.call("delete", { spaceId, id: createdPage.id })],
    });
    const afterDelete = await store.search(alice, spaceId, "deployment", { limit: 10 });
    expect(afterDelete.hits.map((hit) => hit.row["title"])).toEqual(["Verify deployment"]);
});

test("find PRESENT results by title only", async () => {
    // write a page for Alice with a word only in its body
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "described",
            ...tablesOf({
                packages: [objectPackage, { objects: { page }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const [written] = await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [page.call("create", { spaceId, title: "Garden notes", summary: "Seeds" })],
    });
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("edit", {
                spaceId,
                id: written.id,
                field: "body",
                edits: new TextSequence().change(
                    { from: 0, to: 0, insert: "Salary review." },
                    { run: "r1", offset: 0 },
                ),
            }),
        ],
    });

    // act for Alice through an app with only PRESENT
    const app = principal.client.reference(Scope.universe.id, "client-app");
    const granted = await new TestAccess(storage.database, world).replicateGrant(
        principal.user.reference("universe", users.alice),
        app,
        [{ permission: PRESENT, scope: spaceId }],
    );
    const described = userContext(users.alice, spaceId, {
        environment: world,
        actors: [app],
        grants: [granted],
    }).access();
    const found = async (text: string, filters: Partial<SearchOptions> = {}) => {
        const result = await store.search(described, spaceId, text, {
            limit: 5,
            facets: true,
            ...filters,
        });

        return result.hits
            .map((hit) => ({ row: hit.row, excerpt: hit.excerpt ?? null }))
            .concat([{ row: { facets: result.facets ?? {} }, excerpt: null }]);
    };

    // find the page by its title, and never by its body or a filter
    expect([
        await found("garden"),
        await found("salary"),
        await found("garden", { where: { owner: { id: users.alice } } }),
    ]).toEqual([
        [
            {
                row: { id: written.id, scope: spaceId, title: "Garden notes", summary: "Seeds" },
                excerpt: null,
            },
            {
                row: {
                    facets: {
                        type: { page: 1 },
                        app: { [page.policy.definition.packageId]: 1 },
                    },
                },
                excerpt: null,
            },
        ],
        [{ row: { facets: {} }, excerpt: null }],
        [{ row: { facets: {} }, excerpt: null }],
    ]);
});

test("rank exact title above prefix, subtitle, and body while tallying full facets past limit", async () => {
    // set up a database and store serving pages and tasks
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search-ranking",
            ...tablesOf({
                packages: [objectPackage, { objects: { page, task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page, task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();

    // create five objects with deliberately different match positions (body created last/newest)
    const [bodyPage, subtitlePage] = await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("create", {
                spaceId,
                title: "Engineering handbook",
                summary: "Internal reference",
            }),
            page.call("create", {
                spaceId,
                title: "Q3 systems plan",
                summary: "Deployment architecture notes",
            }),
            task.call("create", {
                spaceId,
                title: "Verify deployment",
                summary: "Staging smoke tests",
                status: "done",
            }),
            task.call("create", {
                spaceId,
                title: "Deployment checklist",
                summary: "Pre-release steps",
                status: "todo",
            }),
            task.call("create", {
                spaceId,
                title: "Deployment",
                summary: "Release hub",
                status: "todo",
            }),
        ],
    });
    void subtitlePage;
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("edit", {
                spaceId,
                id: bodyPage.id,
                field: "body",
                edits: new TextSequence().change(
                    { from: 0, to: 0, insert: "Step-by-step deployment runbook for production." },
                    { run: "r1", offset: 0 },
                ),
            }),
        ],
    });

    // verify SQL relevance ordering: exact title (10) > opening (8) > subtitle opening (7) > title word (6) > body (5)
    const ranked = await store.search(alice, spaceId, "deployment", { limit: 10 });
    expect(ranked.hits.map((hit) => hit.row["title"])).toEqual([
        "Deployment",
        "Deployment checklist",
        "Q3 systems plan",
        "Verify deployment",
        "Engineering handbook",
    ]);

    // verify facets tally all 5 authorized matches even when limit is 2
    const paged = await store.search(alice, spaceId, "deployment", { limit: 2, facets: true });
    expect(paged.hits.map((hit) => hit.row["title"])).toEqual([
        "Deployment",
        "Deployment checklist",
    ]);
    expect(paged.facets).toEqual({
        type: { page: 2, task: 3 },
        app: { [page.policy.definition.packageId]: 5 },
        creator: { [users.alice]: 5 },
        status: { done: 1, todo: 2 },
    });

    // filter by a declared filter field, which narrows to the types that have it
    const todo = await store.search(alice, spaceId, "deployment", {
        limit: 10,
        where: { status: "todo" },
    });
    expect(todo.hits.map((hit) => hit.row["title"])).toEqual([
        "Deployment",
        "Deployment checklist",
    ]);

    // count facets of every match a condition meets, past the page
    const todoPage = await store.search(alice, spaceId, "deployment", {
        limit: 1,
        facets: true,
        where: { status: "todo" },
    });
    expect(todoPage.facets).toEqual({
        type: { task: 2 },
        app: { [page.policy.definition.packageId]: 2 },
        creator: { [users.alice]: 2 },
        status: { todo: 2 },
    });

    // find the objects of the asked app alone
    const own = await store.search(alice, spaceId, "deployment", {
        limit: 10,
        where: { packageId: page.policy.definition.packageId },
    });
    expect(own.hits).toHaveLength(5);
    const other = await store.search(alice, spaceId, "deployment", {
        limit: 10,
        where: { packageId: OTHER_PACKAGE },
    });
    expect(other.hits).toEqual([]);
});

test("search a type the store serves after it opened", async () => {
    // open a store serving pages alone, and search it once
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { page, task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const before = await store.search(alice, spaceId, "tomato", { limit: 10 });

    // serve tasks too, then create one
    store.apply(serversOf([page, task]), store.handlerClients);
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [task.call("create", { spaceId, title: "Order tomato seeds" })],
    });
    const after = await store.search(alice, spaceId, "tomato", { limit: 10 });

    expect({
        before: before.hits,
        after: after.hits.map((hit) => [hit.reference.type, hit.row?.["title"]]),
    }).toEqual({ before: [], after: [["task", "Order tomato seeds"]] });
});

test("find only the objects the caller has a named permission on", async () => {
    // keep notes each read by their owner, and written by their editor
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: space,
            fields: {
                owner: field.reference(principal.user).caller().hidden(),
                editor: field.reference(principal.user).labeled(t.context("label")`editor`),
                title: field.string().labeled(t.context("label")`title`),
            },
            access: { permissions: { read: relation("owner"), write: relation("editor") } },
            traits: [presentable({ title: "title" }), searchable({ text: [] })],
        },
        (method) => ({ create: method.create({ permission: "read" }), list: method.list() }),
    );

    // keep memos everyone reads, without a permission to write
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: space,
            fields: {
                title: field.string().labeled(t.context("label")`title`),
            },
            access: { permissions: { read: through("space", "read") } },
            traits: [presentable({ title: "title" }), searchable({ text: [] })],
        },
        (method) => ({ create: method.create({ permission: "read" }), list: method.list() }),
    );
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { note, memo }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([note, memo]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: note.package },
    });

    // create a note Alice edits, one Bob does, and a memo
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            memo.call("create", { spaceId, title: "Memo of the plan" }),
            ...Object.entries({ "Alice's plan": users.alice, "Bob's plan": users.bob }).map(
                ([title, id]) =>
                    note.call("create", {
                        spaceId,
                        title,
                        editor: principal.user.reference(Scope.universe.id, id),
                    }),
            ),
        ],
    });
    const titles = async (options: Partial<SearchOptions>) => {
        const { hits } = await store.search(alice, spaceId, "plan", { limit: 10, ...options });

        return hits.map((hit) => schema.string().parse(hit.row["title"])).toSorted();
    };

    expect([await titles({}), await titles({ permission: "write" })]).toEqual([
        ["Alice's plan", "Bob's plan", "Memo of the plan"],
        ["Alice's plan"],
    ]);
});

test("search by a rare and a common attachment", async () => {
    // serve notes with tags, beside memos without
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: [principal.space],
            fields: { title: field.string().labeled(t.context("label")`title`) },
            attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
            traits: [shareable({}), presentable({ title: "title" }), searchable({ text: [] })],
        },
        (method) => ({ create: method.create() }),
    );
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: [principal.space],
            fields: { title: field.string().labeled(t.context("label")`title`) },
            traits: [shareable({}), presentable({ title: "title" }), searchable({ text: [] })],
        },
        (method) => ({ create: method.create() }),
    );
    const notes = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), note, memo],
    });
    await using objects = await TestObjectStore.open({
        packages: [notes],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(notes);
    const { scope } = objects;

    // tag the oldest note alone, then more notes than a search counts
    const press = await client.tag.create({ scope, name: "Press" });
    const venue = await client.tag.create({ scope, name: "Venue" });
    await client.note.create({ scope, title: "Plan", taggings: [{ id: press.id }] });
    await client.memo.create({ scope, title: "Plan" });
    const alice = userContext(users.alice, scope, { environment: objects.environment }).access();
    const taggings = [{ id: venue.id }];
    await objects.store.mutate(alice, {
        id: RequestId.create(objects.environment),
        calls: Array.from({ length: SEARCH_LIMIT + 1 }, () =>
            note.call("create", { scope, title: "Plan", taggings }),
        ),
    });

    // find the objects of each tag, with and without a text
    const found = async (text: string, id: string) => {
        const result = await objects.store.search(alice, scope, text, {
            limit: 2,
            facets: true,
            where: { taggings: { tag: { id } } },
        });

        return { types: result.facets?.["type"], count: result.hits.length };
    };
    const rare = { types: { note: 1 }, count: 1 };
    const common = { types: { note: SEARCH_LIMIT }, count: 2 };
    expect([
        await found("plan", press.id),
        await found("", press.id),
        await found("plan", venue.id),
        await found("", venue.id),
    ]).toEqual([rare, rare, common, common]);
});

test("search archived and trashed objects by an attachment", async () => {
    // serve notes with tags, an archive and a trash
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: [principal.space],
            fields: { title: field.string().labeled(t.context("label")`title`) },
            attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
            traits: [
                shareable({}),
                presentable({ title: "title" }),
                searchable({ text: [] }),
                archivable({ by: "write" }),
                trashable({ by: "write", purge: "write", retain: "record" }),
            ],
        },
        (method) => ({ create: method.create() }),
    );
    const notes = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), note],
    });
    await using objects = await TestObjectStore.open({
        packages: [notes],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(notes);
    const { scope } = objects;

    // tag three notes, then archive one and trash one
    const press = await client.tag.create({ scope, name: "Press" });
    const taggings = [{ id: press.id }];
    const live = await client.note.create({ scope, title: "Plan", taggings });
    const archived = await client.note.create({ scope, title: "Plan", taggings });
    const trashed = await client.note.create({ scope, title: "Plan", taggings });
    await client.note.archive({ scope, id: archived.id });
    await client.note.delete({ scope, id: trashed.id });

    // find the live one, and the others where the search includes them
    const alice = userContext(users.alice, scope, { environment: objects.environment }).access();
    const found = async (options: Partial<SearchOptions>) => {
        const where = { taggings: { tag: { id: press.id } } };
        const { hits } = await objects.store.search(alice, scope, "plan", {
            limit: 5,
            where,
            ...options,
        });

        return new Set(hits.map(({ reference }) => reference.id));
    };
    expect([
        await found({}),
        await found({ includeArchived: true }),
        await found({ includeDeleted: true }),
    ]).toEqual([
        new Set([live.id]),
        new Set([live.id, archived.id]),
        new Set([live.id, trashed.id]),
    ]);
});

test("search a page of more text objects than one condition's terms", async () => {
    // open a store serving pages
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { page }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });

    // create as many pages in one change as a request may, with one term each and those of the type
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const titles = Array.from({ length: 999 }, (_, index) => `Page ${String(index)}`);
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            ...titles.map((title) => page.call("create", { spaceId, title })),
            page.call("create", { spaceId, title: "Order tomato seeds" }),
        ],
    });
    const found = await store.search(alice, spaceId, "tomato", { limit: 10 });

    expect(found.hits.map((hit) => hit.row?.["title"])).toEqual(["Order tomato seeds"]);
});

test("search existing objects once a release makes their type searchable", async () => {
    // serve tasks opted out of search, and create one
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([hiddenTask]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: hiddenTask.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [hiddenTask.call("create", { spaceId, title: "Order tomato seeds" })],
    });
    const before = await store.search(alice, spaceId, "tomato", { limit: 10 });

    // serve the searchable release of tasks
    store.apply(serversOf([task]), store.handlerClients);
    const after = await store.search(alice, spaceId, "tomato", { limit: 10 });

    expect({
        before: before.hits,
        after: after.hits.map((hit) => [hit.reference.type, hit.row?.["title"]]),
    }).toEqual({ before: [], after: [["task", "Order tomato seeds"]] });
});

test("stop finding a type once a release makes it unsearchable", async () => {
    // serve searchable tasks, and create one
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [task.call("create", { spaceId, title: "Order tomato seeds" })],
    });
    const before = await store.search(alice, spaceId, "tomato", { limit: 10 });

    // serve the release of tasks opted out of search
    store.apply(serversOf([hiddenTask]), store.handlerClients);
    const after = await store.search(alice, spaceId, "tomato", { limit: 10 });
    const documents = await storage.database
        .snapshot()
        .read(searchDocumentTable)
        .findMany({ where: { type: "task" } });

    expect({
        before: before.hits.map((hit) => [hit.reference.type, hit.row?.["title"]]),
        after: after.hits,
        documents,
    }).toEqual({ before: [["task", "Order tomato seeds"]], after: [], documents: [] });
});

test("search the stored types that live in a scope, without extensions", () => {
    // find pages in a space, leaving out unstored cursors, page covers and the universe's decks
    const cursor = defineObject({
        name: "cursor",
        plural: "cursors",
        title: t`${plural(argument("count"), { one: "cursor", other: "cursors" })}`,
        scope: [space],
        storage: "ephemeral",
        fields: {},
        traits: [searchable({ text: [] })],
    });
    const deck = defineObject({
        name: "deck",
        plural: "decks",
        title: t`${plural(argument("count"), { one: "deck", other: "decks" })}`,
        scope: Scope.universe.id,
        fields: { title: field.string(schema.string()) },
        traits: [searchable({ text: ["title"] })],
    });
    const cover = defineObject({
        name: "cover",
        plural: "covers",
        title: t`${plural(argument("count"), { one: "cover", other: "covers" })}`,
        scope: [space],
        fields: { title: field.string(schema.string()) },
        traits: [searchable({ text: ["title"] }), nested({ in: page, once: true, add: "write" })],
    });
    const types = [page, cursor, cover, deck];
    const searched = (scope: string) =>
        types.filter((type) => type.isSearchableIn(scope)).map(({ name }) => name);

    // expect a space's pages, the universe's decks, and none of them in a user's scope
    expect([
        searched("space-01a28725-0000-7000-8000-000000000001"),
        searched(Scope.universe.id),
        searched("user-01a28725-0000-7000-8000-000000000001"),
    ]).toEqual([["page"], ["deck"], []]);
});

test("rebuild an older document once a store declares its type", async () => {
    // serve tasks, and create one
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [objectPackage, { objects: { task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [task.call("create", { spaceId, title: "Venue", summary: "Book the venue soon" })],
    });

    // project its document, then write it and its checkpoint as an older release did
    await store.search(alice, spaceId, "venue", { limit: 10 });
    const [document] = await storage.database
        .snapshot()
        .read(searchDocumentTable)
        .findMany({ where: { type: "task" } });
    const older = { ...present(document, "the task's document"), body: "Book the venue￼ soon" };
    await storage.database.transaction(async (transaction) => {
        await transaction.upsert(searchDocumentTable, [older]);
        await transaction.log.advance({ name: "destack:search", tables: [task.table] }, 0, 0, {});
    });

    // open a fresh store on the same database: it rebuilds the older document once
    const restarted = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const found = await restarted.search(alice, spaceId, "venue soon", { limit: 10 });

    expect(found.hits.map((hit) => hit.excerpt)).toEqual([[{ text: "Book the venue soon" }]]);
});

test("blend recency, context boost, exact key, and weak-hit typo fallback in SQL ranking", async () => {
    // declare a numbered object in a second package beside pages
    const trackerPackage = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e1",
        name: "@example/tracker",
        version: "2026.12.0",
    });
    const ticket = defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
            scope: space,
            fields: {
                title: field.string().labeled(t.context("label")`title`),
                summary: field
                    .string()
                    .optional()
                    .labeled(t.context("label")`summary`),
            },
            traits: [
                shareable({}),
                numbered({ prefix: "TSK-" }),
                presentable({ title: "title", subtitle: "summary" }),
                searchable({}),
            ],
        },
        (method) => ({
            create: method.create({ permission: "manage" }),
        }),
        { package: trackerPackage },
    );

    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [
                    objectPackage,
                    { objects: { page }, tables: [] },
                    { objects: { ticket }, tables: [] },
                ],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([page, ticket]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: page.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();

    // create an older page and a stray body typo match, then advance 14 days
    const [stalePage, strayTypo] = await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            page.call("create", { spaceId, title: "Launch plan", summary: "Mentions TSK-1 here" }),
            page.call("create", {
                spaceId,
                title: "Notes",
                summary: "Mentioned archtecture in passing",
            }),
        ],
    });
    await simulation.jump(14 * 24 * 60 * 60 * 1000);

    // create a fresh ticket with the same title and a clean Architecture page
    const [freshTicket, architecturePage] = await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [
            ticket.call("create", { spaceId, title: "Launch plan", summary: "Fresh ticket" }),
            page.call("create", { spaceId, title: "Architecture", summary: "System design" }),
        ],
    });

    // recency lifts the fresh ticket above the 14-day-old page with the same title
    const byRecency = await store.search(alice, spaceId, "launch plan", { limit: 10 });
    expect(byRecency.hits.map((hit) => hit.reference.id)).toEqual([freshTicket?.id, stalePage?.id]);

    // context boost floats the boosted package's hit above the fresher rival
    const byContext = await store.search(alice, spaceId, "launch plan", {
        limit: 10,
        boost: { packageId: page.package.id },
    });
    expect(byContext.hits.map((hit) => hit.reference.id)).toEqual([stalePage?.id, freshTicket?.id]);

    // exact numbered key pins the ticket above a page mentioning the key in its subtitle
    const byKey = await store.search(alice, spaceId, "tsk-1", { limit: 10 });
    expect(byKey.hits[0]?.reference.id).toBe(freshTicket?.id);

    // weak body-only exact match still triggers typo correction to surface the title hit
    const byTypo = await store.search(alice, spaceId, "archtecture", {
        limit: 10,
        typos: "correct",
        facets: true,
    });
    expect(byTypo.hits.map((hit) => hit.reference.id)).toEqual([
        architecturePage?.id,
        strayTypo?.id,
    ]);

    // count the exact match and the corrected one
    expect(byTypo.facets).toEqual({
        type: { page: 2 },
        app: { [page.package.id]: 2 },
        creator: { [users.alice]: 2 },
    });
});

test("skip backfilling already indexed types on a fresh store", async () => {
    // create and index a task on a first store
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search-bookmark",
            ...tablesOf({
                packages: [objectPackage, { objects: { task }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const first = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    await first.mutate(alice, {
        id: RequestId.create(world),
        calls: [task.call("create", { spaceId, title: "Bookmark", summary: "Already indexed" })],
    });
    await first.search(alice, spaceId, "bookmark", { limit: 10 });

    // mutate search_document directly to prove a fresh store skips backfilling the indexed type
    const [existing] = await storage.database
        .snapshot()
        .read(searchDocumentTable)
        .findMany({ where: { type: "task" } });
    const marker = { ...present(existing, "the task's document"), title: "Bookmark kept" };
    await storage.database.transaction((transaction) =>
        transaction.upsert(searchDocumentTable, [marker]),
    );

    // open a fresh store on the same database: it keeps the indexed document without backfilling
    const second = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    await second.search(alice, spaceId, "bookmark", { limit: 10 });
    const [after] = await storage.database
        .snapshot()
        .read(searchDocumentTable)
        .findMany({ where: { type: "task" } });
    expect(after?.title).toBe("Bookmark kept");
});

test.for([
    { name: "without a write", missed: [], isServed: true, writes: [], found: ["Water the seeds"] },
    {
        name: "with a write its documents lack",
        missed: ["Order seeds"],
        isServed: true,
        writes: ["insert"],
        found: ["Order seeds", "Water the seeds"],
    },
    { name: "whose package goes", missed: [], isServed: false, writes: ["delete"], found: [] },
])("restart a store with a late type, $name", async ({ missed, isServed, writes, found }) => {
    // serve letters and tasks, and index a task
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "search",
            ...tablesOf({
                packages: [
                    objectPackage,
                    { objects: { letter }, tables: [] },
                    { objects: { task }, tables: [] },
                ],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const open = async (types: readonly ObjectType[]) =>
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf(types),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
            origin: { package: letter.package },
        });
    const first = await open([letter, task]);
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const create = (store: ObjectStore, type: typeof letter | typeof task, title: string) =>
        store.mutate(alice, {
            id: RequestId.create(world),
            calls: [type.call("create", { spaceId, title })],
        });
    await create(first, task, "Water the seeds");
    await first.search(alice, spaceId, "seeds", { limit: 10 });

    // write tasks the index lacks at the stop
    for (const title of missed) {
        await create(first, task, title);
    }
    const { sequence } = await storage.database.log.position();

    // start again with letters alone, and index one
    const second = await open([letter]);
    const installation = Identifier.create("installation", world);
    second.setPending(new Map([[installation, task.package.id]]));
    await create(second, letter, "Dear gardener");
    const early = await second.search(alice, spaceId, "gardener", { limit: 10 });

    // serve the tasks or remove their package
    if (isServed) {
        second.apply(serversOf([letter, task]), second.handlerClients);
    }
    second.setPending(new Map());
    const late = await second.search(alice, spaceId, "seeds", { limit: 10 });

    // read the writes of the tasks' documents since the stop
    const { changes } = await storage.database.log.read({
        after: sequence,
        tables: [searchDocumentTable],
        limit: 100,
    });
    const written = changes.filter(
        (change) => (change.operation === "delete" ? change.before : change.after)?.type === "task",
    );

    expect({
        early: early.hits.map((hit) => hit.row["title"]),
        writes: written.map((change) => change.operation),
        found: late.hits.map((hit) => schema.string().parse(hit.row["title"])).toSorted(),
    }).toEqual({ early: ["Dear gardener"], writes, found });
});

test("stop a projector while it catches up", async () => {
    // run a projector without types over an empty store
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([searchDocumentTable], { environment: world });
    onTestFinished(() => storage.close());
    await storage.database.migrate([searchDocumentTable], { scope: spaceId });
    const projector = new SearchProjector(storage.database, [], () => false);
    const stopping = new AbortController();
    const running = projector.run(stopping.signal);

    // stop it before its first catch-up ends
    stopping.abort();
    await expect(running).resolves.toBeUndefined();
});
