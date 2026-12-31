import { PRESENT, principal, relation, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test, vi } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import {
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    link,
    mergeable,
    presentable,
    RICH_TEXT,
    searchable,
    shareable,
    TextSequence,
} from "../index.ts";
import objectPackage from "../package.ts";
import { RelationGraph } from "../query/query.ts";
import { Follower } from "./follower.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { textChunk, textNode } from "../text/object.ts";
import { textChunkTable } from "../text/table.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** Reports whose findings and budget only their author reads, and whose verdict they write. */
const report = defineObject(
    {
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: [principal.space],
        fields: {
            author: field
                .reference(principal.user)
                .caller()
                .relate("author")
                .labeled(t.context("label")`author`),
            title: field.string().labeled(t.context("label")`title`),
            outline: field.text(RICH_TEXT).labeled(t.context("label")`outline`),
            findings: field
                .text(RICH_TEXT)
                .guard({ read: "audit" })
                .labeled(t.context("label")`findings`),
            verdict: field
                .text(RICH_TEXT)
                .guardWrite("audit")
                .labeled(t.context("label")`verdict`),
            budget: field
                .string()
                .default("")
                .guard({ read: "audit" })
                .labeled(t.context("label")`budget`),
        },
        access: {
            relations: { author: { subjects: [principal.user] } },
            permissions: { audit: relation("author") },
            reserved: ["audit"],
        },
        attachments: [comment.attach({ by: "comment" }), link.attach({ by: "write" })],
        traits: [
            authored({ by: "write" }),
            mergeable({ by: "write" }),
            presentable({ title: "title" }),
            searchable({ text: ["findings"], filter: ["budget"] }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        copy: method.copy({ permission: "write" }),
        get: method.get(),
        list: method.list(),
    }),
);

/** Replies of the reports. */
const reply = defineObject(
    {
        name: "reply",
        plural: "replies",
        title: t`${plural(argument("count"), { one: "reply", other: "replies" })}`,
        scope: [principal.space],
        fields: {
            report: field
                .reference(report)
                .inverse("replies")
                .labeled(t.context("label")`report`),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), get: method.get(), list: method.list() }),
);

/** Reports and their replies beside the platform's own types. */
const reportPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), report, reply],
});

/** Serve alice's private space with bob as an editor. */
async function serveReports() {
    const objects = await TestObjectStore.open({
        packages: [reportPackage],
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, environment } = objects;
    await new TestAccess(objects.database, environment).relate({
        id: Identifier.create("relationship", environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, users.bob),
        createdAt: 0,
        expiresAt: null,
    });
    const access = (user: Identifier<"user">) =>
        userContext(user, scope, { environment: objects.store.environment }).access();

    return {
        objects,
        scope,
        access,
        alice: objects.as(users.alice).client(reportPackage),
        bob: objects.as(users.bob).client(reportPackage),
    };
}

/** Tell what a call answers: whether it shows the secret, or the message it is refused with. */
async function outcomeOf(call: PromiseLike<unknown>): Promise<string> {
    try {
        return (JSON.stringify(await call) ?? "").includes("zinc") ? "shown" : "left out";
    } catch (error) {
        return error instanceof Error ? error.message : "not an error";
    }
}

/** Write a report twice, a duplicate and a reply, and tell what each method answers a person. */
async function callReports(
    served: Awaited<ReturnType<typeof serveReports>>,
    person: "alice" | "bob",
) {
    // write a report twice, and a duplicate, each with a secret
    const { objects, scope, access, alice } = served;
    const secret = { findings: [{ text: "zinc" }], budget: "zinc" };
    const first = await alice.report.create({ scope, title: "First", ...secret });
    const at = await objects.database.log.position();
    const target = { scope, id: first.id };
    const latest = [{ text: "zinc zinc" }];
    await alice.report.replace({ ...target, field: "findings", text: latest, run: "a" });
    await alice.report.replace({ ...target, field: "verdict", text: [{ text: "Pass" }], run: "b" });
    const other = await alice.report.create({ scope, title: "Other", ...secret });
    await alice.reply.create({ scope, report: report.reference(scope, first.id) });

    // find the revision that wrote both texts
    const [texts] = await alice.revision.findMany({
        scope,
        where: { parent: report.parentOf(report, first.id), kind: "update" },
    });

    // call each method as a person
    const written = { ...target, field: "findings" } as const;
    const insert = new TextSequence().change(
        { from: 0, to: 0, insert: "a" },
        { run: "c", offset: 0 },
    );
    const client = served[person];
    const query = async (type: typeof textChunk | typeof textNode) =>
        await objects.store.query(access(users[person]), type.call("list", type.in(scope)));
    const duplicate = report.reference(scope, other.id);
    const calls = {
        get: () => client.report.get(target),
        list: () => client.report.findMany({ scope }),
        included: () => client.reply.findMany({ scope, with: { report: true } }),
        revertRevision: () =>
            client.report.revert({
                ...target,
                of: schema.identifier("revision").parse(texts?.id),
            }),
        update: () => client.report.update({ ...target, title: "First" }),
        copy: () => client.report.copy({ ...target, title: "Copy" }),
        contains: () => client.report.contains({ ...written, elements: [{ run: "a", offset: 0 }] }),
        edit: () => client.report.edit({ ...written, edits: insert }),
        splice: () =>
            client.report.splice({
                ...written,
                replacements: [{ text: [{ text: "b" }] }],
                run: "d",
            }),
        replace: () => client.report.replace({ ...written, text: latest, run: "e" }),
        revert: () => client.report.revert({ ...target, at }),
        merge: () => client.report.merge({ ...target, duplicate }),
        delete: () => client.report.delete(target),
        restore: () => client.report.restore(target),
        revisions: () => client.revision.findMany({ scope }),
        chunks: () => query(textChunk),
    };
    const answers: Record<string, string> = {};
    for (const [name, call] of Object.entries(calls)) {
        answers[name] = await outcomeOf(call());
    }

    return { target, answers, texts: texts?.id };
}

test("answer every method without the fields hidden from the caller", async () => {
    // call each method as bob, then read the report as alice
    const served = await serveReports();
    await using _objects = served.objects;
    const { target, answers, texts } = await callReports(served, "bob");
    const { findings, verdict } = await served.alice.report.get(target);

    // expect the secret and the verdict as alice left them
    const denied = "field 'findings' is forbidden: not readable";
    expect({ findings, verdict, answers }).toEqual({
        findings: [{ text: "zinc zinc" }],
        verdict: [{ text: "Pass" }],
        answers: {
            get: "left out",
            list: "left out",
            included: "left out",
            revertRevision: `cannot revert revision '${texts}': it left nothing to take back`,
            update: "left out",
            copy: "left out",
            contains: denied,
            edit: denied,
            splice: denied,
            replace: denied,
            revert: "left out",
            merge: denied,
            delete: "left out",
            restore: "left out",
            revisions: "left out",
            chunks: "left out",
        },
    });

    // expect no method but these uncalled, which answer the caller's own report, a filtered one or none
    const called = new Set(Object.keys(answers));
    expect(Object.keys(report.methods).filter((name) => !called.has(name))).toEqual([
        "create",
        "purge",
        "unmerge",
        "series",
        "detach",
        "attach",
        "undo",
    ]);
});

test("answer every method with the fields its caller reads", async () => {
    // call each method as alice
    const served = await serveReports();
    await using _objects = served.objects;
    const { answers } = await callReports(served, "alice");

    // expect the secret from each method that answers the report
    expect(answers).toEqual({
        get: "shown",
        list: "shown",
        included: "shown",
        revertRevision: "left out",
        update: "shown",
        copy: "shown",
        contains: "left out",
        edit: "left out",
        splice: "left out",
        replace: "shown",
        revert: "shown",
        merge: "shown",
        delete: "left out",
        restore: "shown",
        revisions: "left out",
        chunks: "shown",
    });
});

/** Search four reports as a person, with or without their secrets. */
async function searchReports(user: Identifier<"user">, hasSecrets: boolean) {
    // write the reports as alice
    const { objects, scope, access, alice } = await serveReports();
    await using _objects = objects;
    const written = { Plan: "", "Plan B": "plan plan zinc", Harbour: "margin", Marvin: "" };
    for (const [title, secret] of Object.entries(written)) {
        const budget = hasSecrets ? secret : "";
        await alice.report.create({ scope, title, findings: [{ text: budget }], budget });
    }

    // read each result with its facets, correction, order and excerpts
    const search = async (text: string, limit = 10) => {
        const { hits, ...result } = await objects.store.search(access(user), scope, text, {
            limit,
            types: [report],
            facets: true,
            typos: "correct",
        });
        const shown = hits.map(({ row, excerpt }) => [row["title"], row["budget"], excerpt]);

        return { ...result, hits: shown };
    };

    return {
        hidden: await search("zinc"),
        open: await search("plan"),
        limited: await search("plan", 1),
        phrase: await search('"plan zinc"'),
        typo: await search("zimc"),
        near: await search("marxin"),
    };
}

test("search as if a hidden match did not exist", async () => {
    // expect bob's results the same either way, and alice's to find the secrets
    const forBob = await searchReports(users.bob, true);
    const forAlice = await searchReports(users.alice, true);
    const titles = (results: typeof forBob) =>
        Object.fromEntries(
            Object.entries(results).map(([name, { text, hits }]) => [
                name,
                [text, ...hits.map(([title]) => title)],
            ]),
        );
    expect(forBob).toEqual(await searchReports(users.bob, false));
    expect({ forBob: titles(forBob), forAlice: titles(forAlice) }).toEqual({
        forBob: {
            hidden: ["zinc"],
            open: ["plan", "Plan", "Plan B"],
            limited: ["plan", "Plan"],
            phrase: ["plan", "Plan", "Plan B"],
            typo: ["zimc"],
            near: ["marvin", "Marvin"],
        },
        forAlice: {
            hidden: ["zinc", "Plan B"],
            open: ["plan", "Plan", "Plan B"],
            limited: ["plan", "Plan"],
            phrase: ['"plan zinc"', "Plan B"],
            typo: ["zinc", "Plan B"],
            near: ["margin", "Harbour"],
        },
    });
});

test("list forty reports in the statements of one", async () => {
    const { objects, scope, alice, bob } = await serveReports();
    await using _objects = objects;

    // count the statements of a list by operation and table
    const count = async () => {
        const before = await Recording.read(objects.simulation.telemetry);
        const { length } = await bob.report.findMany({ scope });
        const { points } = (await Recording.read(objects.simulation.telemetry)).since(before);
        const statements = points
            .filter((point) => point.name === TestDatabase.statements(objects.database).name)
            .map(({ attributes, value }) => [
                attributes["db.operation.name"],
                attributes["db.collection.name"],
                value,
            ]);

        return { length, statements };
    };

    // list one report, then forty, each once the idle store listed them before
    await alice.report.create({ scope, title: "Report" });
    await objects.store.idle();
    await count();
    const one = await count();
    for (let index = 1; index < 40; index += 1) {
        await alice.report.create({ scope, title: "Report" });
    }
    await objects.store.idle();
    await count();

    // expect the same statements for both
    const statements = [["SELECT", "destack__access__relationship", 4]];
    expect([one, await count()]).toEqual([
        { length: 1, statements },
        { length: 40, statements },
    ]);
});

test("sync a device without the texts hidden from its person", async () => {
    const { objects, scope, alice } = await serveReports();
    await using _objects = objects;
    const secret = { findings: [{ text: "zinc" }], budget: "zinc" };
    const outline = [{ text: "Scope" }];
    const { id } = await alice.report.create({ scope, title: "First", outline, ...secret });

    // follow the reports on a device of each person
    const follow = async (user: Identifier<"user">) => {
        const caller = principal.user.reference(Scope.universe.id, user);
        const device = await objects.replicate({ report }, { scope, caller });
        const reports = device.report.findMany({});
        reports.subscribe();

        return async () => ({
            rows: (await reports).map(({ title, budget, outline: scoped, findings }) => ({
                title,
                budget,
                outline: scoped,
                findings,
            })),
            chunks: Object.fromEntries(
                (await device.$database.select().from(textChunkTable)).map(
                    ({ field: name, runs }) => [name, JSON.stringify(runs).includes("zinc")],
                ),
            ),
        });
    };
    const [forAlice, forBob] = [await follow(users.alice), await follow(users.bob)];

    // change the secret while they follow
    const titles = async () =>
        (await Promise.all([forAlice(), forBob()])).map(({ rows }) => rows[0]?.title);
    await vi.waitFor(async () => expect(await titles()).toEqual(["First", "First"]));
    await alice.report.update({ scope, id, title: "Second", budget: "zinc two" });
    await vi.waitFor(async () => expect(await titles()).toEqual(["Second", "Second"]));

    // expect the secrets on alice's device alone
    const outlined = { title: "Second", outline };
    expect({ alice: await forAlice(), bob: await forBob() }).toEqual({
        alice: {
            rows: [{ ...outlined, budget: "zinc two", findings: secret.findings }],
            chunks: { outline: false, findings: true },
        },
        bob: {
            rows: [{ ...outlined, budget: null, findings: [] }],
            chunks: { outline: false },
        },
    });
});

test("point a guarded text's mention at the merged object, linked for its readers alone", async () => {
    const { objects, scope, alice, bob } = await serveReports();
    await using _objects = objects;

    // mention a duplicate in the secret of a third report, and in the open outline of a fourth
    const target = await alice.report.create({ scope, title: "First" });
    const other = await alice.report.create({ scope, title: "Other" });
    const node = { type: "mention", value: report.reference(scope, other.id) } as const;
    const third = await alice.report.create({ scope, title: "Third", findings: [{ node }] });
    const fourth = await alice.report.create({ scope, title: "Fourth", outline: [{ node }] });

    // merge the duplicate, and read the mention
    const duplicate = report.reference(scope, other.id);
    await alice.report.merge({ scope, id: target.id, duplicate });
    const { findings } = await alice.report.get({ scope, id: third.id });

    // read what links to the merged report as the author and as an editor
    const fields = { [third.id]: "third", [fourth.id]: "fourth" };
    const readLinks = async (client: typeof alice) => {
        const links = await client.link.findMany({ scope });
        const { backlinks } = await client.report.get(
            { scope, id: target.id },
            { with: { backlinks: true } },
        );

        return {
            links: links.map((each) => `${fields[each.parent.id]} ${each.field}`).toSorted(),
            backlinks: backlinks.map((each) => String(fields[each.parent.id])).toSorted(),
        };
    };

    expect({ findings, alice: await readLinks(alice), bob: await readLinks(bob) }).toEqual({
        findings: [{ node: { type: "mention", value: report.reference(scope, target.id) } }],
        alice: {
            links: ["fourth outline", "third findings"],
            backlinks: ["fourth", "third"],
        },
        bob: { links: ["fourth outline"], backlinks: ["fourth"] },
    });
});

test("link the guarded texts of a type without an open one", () => {
    // describe a memo whose one text only its author reads
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: [principal.space],
            fields: {
                author: field
                    .reference(principal.user)
                    .caller()
                    .relate("author")
                    .labeled(t.context("label")`author`),
                secret: field
                    .text(RICH_TEXT)
                    .guard({ read: "audit" })
                    .labeled(t.context("label")`secret`),
            },
            access: {
                relations: { author: { subjects: [principal.user] } },
                permissions: { audit: relation("author") },
                reserved: ["audit"],
            },
            attachments: [link.attach({ by: "write" })],
            traits: [shareable({})],
        },
        (method) => ({ create: method.create({ permission: "write" }), list: method.list() }),
    );

    // expect its links for the text's readers alone
    const given = (memo.policy.definition.contributes ?? [])
        .filter(({ type }) => type === link.name)
        .map(({ permissions }) => Object.keys(permissions ?? {}));
    expect(given).toEqual([["read-source"]]);
});

test("refuse an editor the link of a guarded text", async () => {
    const { objects, scope, alice, bob } = await serveReports();
    await using _objects = objects;

    // mention a report in the secret of another
    const target = await alice.report.create({ scope, title: "First" });
    const value = report.reference(scope, target.id);
    const secret = await alice.report.create({
        scope,
        title: "Second",
        findings: [{ node: { type: "mention", value } }],
    });
    const { packageId, type, id } = report.reference(scope, secret.id);
    const key = { scope, parent: { packageId, type, id }, kind: "mention", target: value };

    // remove it by its key, then ask whether an absent link answers the same
    const removed = await outcomeOf(bob.link.unlink(key));
    const absent = await outcomeOf(bob.link.unlink({ ...key, kind: "embed" }));

    // link the same objects by hand, which stays beside the one from the text
    await bob.link.create({ ...key, kind: "direct" });
    const kinds = await Promise.all(
        [alice, bob].map(async (client) =>
            (await client.link.findMany({ scope })).map((each) => each.kind).toSorted(),
        ),
    );

    // follow the links on the editor's device
    const caller = principal.user.reference(Scope.universe.id, users.bob);
    const device = await objects.replicate({ report, link }, { scope, caller });
    const followed = device.link.findMany({});
    followed.subscribe();
    await vi.waitFor(async () => expect((await followed).length).toBeGreaterThan(0));
    const synced = (await followed).map((each) => each.kind);

    expect({ isSame: removed.replace("mention", "embed") === absent, kinds, synced }).toEqual({
        isSame: true,
        kinds: [["direct", "mention"], ["direct"]],
        synced: ["direct"],
    });
});

/** Emails of a thread, whose title alone a person sees without reading them. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            sender: field.string().labeled(t.context("label")`sender`),
            preview: field.string().labeled(t.context("label")`preview`),
            thread: field
                .reference(() => thread)
                .inverse("letters")
                .labeled(t.context("label")`thread`),
        },
        traits: [presentable({ title: "title" }), shareable({})],
    },
    (method) => ({ create: method.create(), get: method.get(), list: method.list() }),
);

/** Threads shown by the sender and preview of their newest letter. */
const thread = defineObject(
    {
        name: "thread",
        plural: "threads",
        title: t`${plural(argument("count"), { one: "thread", other: "threads" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            sender: field.rollup("last", "letters", { column: "sender", by: "createdAt" }),
            preview: field.rollup("last", "letters", { column: "preview", by: "createdAt" }),
        },
        traits: [
            presentable({ title: "title", byline: "sender", subtitle: "preview" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create(), get: method.get(), list: method.list() }),
);

test("hide a thread's newest letter from a caller seeing titles of letters", async () => {
    // write a thread with one letter as alice
    const threadPackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), thread, letter],
    });
    await using objects = await TestObjectStore.open({
        packages: [threadPackage],
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, environment } = objects;
    const alice = objects.as(users.alice).client(threadPackage);
    const { id } = await alice.thread.create({ scope, title: "Lease" });
    const from = { thread: thread.reference(scope, id), sender: "Mira", preview: "Sign here" };
    await alice.letter.create({ scope, title: "Lease", ...from });

    // act for alice through an app reading threads and presenting letters
    const app = principal.client.reference(Scope.universe.id, "client-app");
    const granted = await new TestAccess(objects.database, environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [
            { permission: PRESENT, scope },
            { permission: thread.permission("read"), scope },
        ],
    );
    const environmentOf = { environment: objects.store.environment };
    const reader = userContext(users.alice, scope, environmentOf).access();
    const viewer = userContext(users.alice, scope, {
        ...environmentOf,
        actors: [app],
        grants: [granted],
    }).access();
    const read = async (access: typeof reader) => {
        // list the thread, then by its sender
        const call = thread.in(scope);
        const { items } = await objects.store.query(access, thread.call("list", call));
        const { items: filtered } = await objects.store.query(
            access,
            thread.call("list", { ...call, where: { sender: "Mira" } }),
        );

        // get it by its identifier
        const got = await objects.store.query(access, thread.call("get", { scope, id }));

        return {
            listed: items.map(({ title, sender, preview }) => ({ title, sender, preview })),
            filtered: filtered.length,
            got: { title: got.title, sender: got.sender, preview: got.preview },
        };
    };

    // follow the threads while another letter comes
    const follow = async (access: typeof reader) => {
        const audience = await Follower.of(objects.store, scope, access);
        const stopping = new AbortController();
        const { relations } = new RelationGraph([thread, letter]);
        const query = {
            table: thread.table,
            scopes: [scope],
            relations,
            extras: thread.rollups,
        };
        const pages = objects.store.feed.subscribe({ query }, undefined, stopping.signal, {
            audience,
        });

        return async (title: string) => {
            // take the values sent until the titled thread comes
            const values: unknown[] = [];
            for await (const page of pages) {
                values.push(...(page.results ?? []).map((result) => result.values));
                if (page.changes.some((change) => change.row["title"] === title)) {
                    break;
                }
            }
            stopping.abort();

            return values;
        };
    };
    const [sentToReader, sentToViewer] = [await follow(reader), await follow(viewer)];
    const before = { reader: await read(reader), viewer: await read(viewer) };
    const newest = { count: 2, "max(createdAt)": environment.clock.now() };
    await alice.letter.create({ scope, title: "Lease", ...from, sender: "Noor" });
    await alice.thread.create({ scope, title: "Deposit" });

    // expect the values for the reader alone
    const shown = { title: "Lease", sender: "Mira", preview: "Sign here" };
    const hidden = { title: "Lease", sender: null, preview: null };
    expect({
        ...before,
        sent: [await sentToReader("Deposit"), await sentToViewer("Deposit")],
    }).toEqual({
        reader: {
            listed: [shown],
            filtered: 1,
            got: shown,
        },
        viewer: {
            listed: [hidden],
            filtered: 0,
            got: hidden,
        },
        sent: [
            [
                { ...newest, "last(sender, createdAt)": "Noor" },
                { ...newest, "last(preview, createdAt)": "Sign here" },
            ],
            [],
        ],
    });
});

test("list a thread without its byline and subtitle to a caller seeing titles alone", async () => {
    // write a thread with one letter as alice
    const threadPackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), thread, letter],
    });
    await using objects = await TestObjectStore.open({
        packages: [threadPackage],
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, environment } = objects;
    const alice = objects.as(users.alice).client(threadPackage);
    const { id } = await alice.thread.create({ scope, title: "Lease" });
    const from = { thread: thread.reference(scope, id), sender: "Mira", preview: "Sign here" };
    await alice.letter.create({ scope, title: "Lease", ...from });

    // act for alice through an app with PRESENT alone
    const app = principal.client.reference(Scope.universe.id, "client-app");
    const granted = await new TestAccess(objects.database, environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [{ permission: PRESENT, scope }],
    );
    const environmentOf = { environment: objects.store.environment };
    const reader = userContext(users.alice, scope, environmentOf).access();
    const viewer = userContext(users.alice, scope, {
        ...environmentOf,
        actors: [app],
        grants: [granted],
    }).access();
    const listed = async (access: typeof reader) => {
        const { items } = await objects.store.query(access, thread.call("list", thread.in(scope)));

        return items.map(({ title, sender, preview }) => ({ title, sender, preview }));
    };

    expect({ reader: await listed(reader), viewer: await listed(viewer) }).toEqual({
        reader: [{ title: "Lease", sender: "Mira", preview: "Sign here" }],
        viewer: [{ title: "Lease", sender: null, preview: null }],
    });
});

test("revert a revision without telling the fields hidden from the caller", async () => {
    // write a title, a hidden budget and findings, and a verdict only the author writes
    const served = await serveReports();
    await using _objects = served.objects;
    const { scope, alice, bob } = served;
    const { id } = await alice.report.create({ scope, title: "First" });
    const target = { scope, id };
    await alice.report.update({ ...target, title: "Second", budget: "zinc" });
    const [findings, verdict] = [[{ text: "zinc" }], [{ text: "Pass" }]];
    await alice.report.replace({ ...target, field: "findings", text: findings, run: "a" });
    await alice.report.replace({ ...target, field: "verdict", text: verdict, run: "b" });
    const [changed] = await alice.revision.findMany({
        scope,
        where: { parent: report.parentOf(report, id), kind: "update" },
    });

    // revert it as an editor who reads neither the budget nor the findings
    const of = present(changed, "the revision").id;
    const reversion = await bob.report.revert({ ...target, of });
    const { title, budget, ...after } = await alice.report.get(target);
    expect({ reversion, title, budget, texts: [after.findings, after.verdict] }).toEqual({
        reversion: { inverse: {}, relations: [], left: ["verdict"] },
        title: "First",
        budget: "zinc",
        texts: [findings, verdict],
    });
});
