import { AccessContext, Caller, Grant, none, principal } from "@destack/access";
import { eq, TABLE } from "@destack/db";
import { present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import objectPackage from "../package.ts";
import { CallError } from "../error/call.ts";
import {
    approval,
    branch,
    grantRequest,
    branchChange,
    defineObject,
    definePackage,
    field,
    numbered,
    type ObjectType,
    RICH_TEXT,
    TextEdit,
    TextSequence,
} from "../index.ts";
import { TextDocument } from "../client/index.ts";
import { role } from "../access/index.ts";
import type { JsonObject } from "@destack/schema";
import { Branch } from "./branch.ts";
import { branchType } from "./object.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { argument, plural, t } from "@destack/locale";

/** A note of a space, drafted on branches. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            permissions: ["manage"],
        },
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** A page of a space, its body written on branches as suggestions. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: { body: field.text(RICH_TEXT) },
        access: {
            permissions: ["manage"],
        },
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
);

/** A ticket of a space, numbered by its store on the main line and when a branch merges. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            permissions: ["manage"],
        },
        traits: [numbered()],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** The space as its managers approve for it, as the account package declares it. */
const space = defineObject(
    {
        name: "space",
        plural: "spaces",
        title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            represents: principal.space,
            contributes: [{ object: () => approval, relation: "approver", members: "manage" }],
            permissions: { manage: none() },
        },
    },
    () => ({}),
);

/** Object's package with the space's notes and tickets, as this test module belongs to it. */
const notesPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), note, page, ticket, space],
});

/** Serve alice's space with notes and branches, and read a branch with its changes. */
async function serveBranches() {
    const objects = await TestObjectStore.open({
        packages: [notesPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(notesPackage);
    const spaceId = objects.scope;
    const request = () => ({ scope: spaceId });
    const draft = note.call("create", { ...note.in(spaceId), title: "draft" });
    const read = async (id: string) => {
        const [opened] = await objects.database
            .select({ state: branch.table.state, tables: branch.table.tables })
            .from(branch.table)
            .where(eq(branch.table.id, schema.identifier("branch").parse(id)));
        const changes = await objects.database
            .select({ table: branchChange.table.table, after: branchChange.table.after })
            .from(branchChange.table)
            .where(eq(branchChange.table.parentId, schema.identifier("branch").parse(id)));
        const rows = await objects.database.select().from(note.table);
        const notes = rows.map((row) => note.table[TABLE].encode(row));

        return { branch: opened, changes, notes };
    };

    return { objects, client, request, draft, read };
}

/** Drop a row's identifier and times, which a replay writes anew. */
function replayed(row: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = row;

    return fields;
}

test("draft and merge a branch", async () => {
    // open a branch and push a note's creation onto it
    const { objects, client, request, draft, read } = await serveBranches();
    await using _objects = objects;
    const { id } = await client.branch.create({ ...request(), title: "drafts" });
    await client.branch.push({ ...request(), id, calls: [draft] });
    const drafted = await read(id);

    // merge the branch, writing the note to the main line
    await client.branch.merge({ ...request(), id });
    const merged = await read(id);

    // record the note as the branch's change, then write the same row to the main line and drop the change
    const table = note.table[TABLE].sqlName;
    const after = present(drafted.changes[0], "the drafted change").after;
    expect({
        drafted: { ...drafted, changes: drafted.changes.map((entry) => entry.table) },
        merged: { ...merged, notes: merged.notes.map(replayed) },
    }).toEqual({
        drafted: { branch: { state: "open", tables: [table] }, changes: [table], notes: [] },
        merged: {
            branch: { state: "merged", tables: [table] },
            changes: [],
            notes: [replayed(present(after, "the drafted note"))],
        },
    });
});

test("undo pushing to a branch", async () => {
    // push a note to a branch, then undo the push by its request
    const { objects, client, request, draft, read } = await serveBranches();
    await using _served = objects;
    const { id } = await client.branch.create({ ...request(), title: "Drafts" });
    const { store, environment, scope } = objects;
    const alice = userContext(users.alice, scope, { environment }).access();
    const pushed = RequestId.create(environment);
    const push = branch.record("push", { id, calls: [draft] }, scope);
    await store.mutate(alice, { id: pushed, calls: [push] });
    const undo = branch.record("undo", { id, request: pushed }, scope);
    await store.mutate(alice, { id: RequestId.create(environment), calls: [undo] });

    // expect an open branch without calls and changes
    const entries = await client.branchEntry.findMany(request());
    const { branch: opened, changes } = await read(id);
    expect([opened?.state, entries, changes]).toEqual(["open", [], []]);
});

test("pick one call of a branch, then drop the other", async () => {
    // push two notes' creations onto a branch
    const { objects, client, request, read } = await serveBranches();
    await using _objects = objects;
    const { id } = await client.branch.create({ ...request(), title: "drafts" });
    const first = note.call("create", { ...note.in(objects.scope), title: "first" });
    const second = note.call("create", { ...note.in(objects.scope), title: "second" });
    await client.branch.push({ ...request(), id, calls: [first, second] });

    // pick the first onto the main line, keeping the second on the branch
    await client.branch.pick({ ...request(), id, positions: [1] });
    const picked = await read(id);

    // drop the second, leaving the branch open and empty
    await client.branch.drop({ ...request(), id, positions: [2] });
    const dropped = await read(id);
    const titles = (state: typeof picked) => ({
        state: state.branch?.state,
        changes: state.changes.map((change) => change.after),
        notes: state.notes.map((row) => row["title"]),
    });
    expect({ picked: titles(picked), dropped: titles(dropped) }).toEqual({
        picked: {
            state: "open",
            changes: [expect.objectContaining({ title: "second" })],
            notes: ["first"],
        },
        dropped: { state: "open", changes: [], notes: ["first"] },
    });
});

test("suggest a branch's text, then pick and drop its calls", async () => {
    // write a page's body on the main line
    const { objects, client, request } = await serveBranches();
    await using _objects = objects;
    const alice = objects.as(users.alice);
    const created = await client.page.create({ ...request() });
    const edit = (edits: TextEdit[]) =>
        page.call("edit", { ...page.in(objects.scope), id: created.id, field: "body", edits });
    await alice.call(edit([{ insert: "Ship the beta", run: "main", start: 0 }]));

    // suggest replacing a word in one call and adding words in another
    const { id } = await client.branch.create({ ...request(), title: "suggestions" });
    const calls = [
        edit([
            { delete: [{ run: "main", start: 5, text: 3 }] },
            { insert: "our", run: "ada", start: 0, after: { run: "main", offset: 4 } },
        ]),
        edit([{ insert: " now", run: "ada", start: 3, after: { run: "main", offset: 12 } }]),
    ];
    await client.branch.push({ ...request(), id, calls });

    // read both versions, and find the calls behind each suggestion
    const asker = {
        $ask: (object: ObjectType, name: string, input: JsonObject) =>
            alice.call(object.record(name, input, objects.scope)),
    };
    const read = async (view: { readonly branch?: string }) =>
        (await TextDocument.read(asker, page, created.id, "body", view)).read();
    const suggested = (await read({})).suggest(await read({ branch: id }));
    const entries = await new Branch(branchType, objects.database.snapshot(), id).entries();
    const positions = suggested.marks
        .filter((mark) => mark.type === "suggestion")
        .map((mark) =>
            [...entries]
                .filter(([, entry]) =>
                    TextEdit.array()
                        .parse(entry.input["edits"])
                        .some((each) => TextSequence.touches(each, suggested.under(mark))),
                )
                .map(([position]) => position),
        );

    // pick the replacement onto the main line, then drop the added words
    await client.branch.pick({ ...request(), id, positions: positions[0] ?? [] });
    const picked = (await read({})).text();
    await client.branch.drop({ ...request(), id, positions: positions[2] ?? [] });
    const dropped = (await read({ branch: id })).text();
    expect({ text: suggested.text(), positions, picked, dropped }).toEqual({
        text: "Ship ourthe beta now",
        positions: [[1], [1], [2]],
        picked: "Ship our beta",
        dropped: "Ship our beta",
    });
});

test("discard a branch", async () => {
    // push a note's creation onto a branch and discard it
    const { objects, client, request, draft, read } = await serveBranches();
    await using _objects = objects;
    const { id } = await client.branch.create({ ...request(), title: "abandoned" });
    await client.branch.push({ ...request(), id, calls: [draft] });
    await client.branch.discard({ ...request(), id });

    // record no change and no note
    const table = note.table[TABLE].sqlName;
    expect(await read(id)).toEqual({
        branch: { state: "discarded", tables: [table] },
        changes: [],
        notes: [],
    });
});

test("merge once another approves", async () => {
    // let bob read, review and merge alice's branch once one other approves, with a note drafted on it
    const { objects, client, request, draft, read } = await serveBranches();
    await using _objects = objects;
    const { id } = await client.branch.create({ ...request(), title: "reviewed" });
    await client.branch.push({ ...request(), id, calls: [draft] });
    const contributor = await client.role.create({
        ...request(),
        name: "contributor",
        description: "Reviews branches and merges them once another approves",
        permissions: [
            branch.permission("read"),
            branch.permission("approve"),
            { ...branch.permission("merge"), mode: "approval" },
        ],
    });
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    await client.relationship.create({
        object: branch.reference(objects.scope, id),
        role: role.reference(contributor.scope, contributor.id),
        subject: bob,
    });

    // merge as bob, refused, and ask the space
    const merging = objects.as(users.bob).client(notesPackage);
    const denial = await refusal(merging.branch.merge({ ...request(), id }));
    await merging.grantRequest.create({
        ...request(),
        parent: { packageId: branch.package.id, type: branch.name, id },
        delegate: bob,
        permissions: [
            { permission: branch.permission("merge"), scope: objects.scope, objectId: id },
        ],
        reason: t`Merge the reviewed branch`,
    });

    // approve as alice, a manager, then merge as bob acting for the space
    await objects.simulation.idle();
    const [review] = await objects.database.select().from(approval.table);
    await client.approval.approve({
        ...approval.target(present(review, "alice's approval")),
    });
    await objects.simulation.idle();
    const [ask] = await objects.database.select().from(grantRequest.table);
    const now = objects.store.clock.now();
    const delegator = principal.space.reference(Scope.universe.id, objects.scope);
    const chain = await Grant.chain(
        objects.database.snapshot(),
        { subject: delegator, actors: [bob] },
        now,
    );
    const outcome = await objects.store
        .mutate(AccessContext.of(chain, now), {
            id: RequestId.create(objects.environment),
            calls: [branch.call("merge", { scope: objects.scope, id })],
        })
        .then(
            () => "merged",
            (error: unknown) => CallError.denial(error)?.message,
        );
    expect([denial, ask?.state, outcome, (await read(id)).branch?.state]).toEqual([
        [
            "FORBIDDEN",
            "APPROVAL_DENIED",
            `'merge' on branch '${id}' is forbidden: needs the scope's approval`,
        ],
        "approved",
        "merged",
        "merged",
    ]);
});

test("merge others' calls as a collaborator", async () => {
    // let bob merge through a role, with alice's draft on the branch
    const { objects, client, request, draft, read } = await serveBranches();
    await using _objects = objects;
    const { id } = await client.branch.create({ ...request(), title: "shared" });
    await client.branch.push({ ...request(), id, calls: [draft] });
    const merger = await client.role.create({
        ...request(),
        name: "merger",
        description: "Merges branches",
        permissions: [branch.permission("read"), branch.permission("merge")],
    });
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    await client.relationship.create({
        object: branch.reference(objects.scope, id),
        role: role.reference(merger.scope, merger.id),
        subject: bob,
    });

    // merge as bob, replaying alice's draft as hers
    const outcome = await objects.store
        .mutate(AccessContext.of(Caller.of(bob), objects.store.clock.now()), {
            id: RequestId.create(objects.environment),
            calls: [branch.call("merge", { scope: objects.scope, id })],
        })
        .then(
            () => "merged",
            (error: unknown) => CallError.denial(error)?.message,
        );
    expect([outcome, (await read(id)).branch?.state]).toEqual(["merged", "merged"]);
});

test("number tickets on merge", async () => {
    // create a ticket on the main line, and draft another on a branch
    const { objects, client, request } = await serveBranches();
    await using _objects = objects;
    const create = (title: string) => ticket.call("create", { ...ticket.in(objects.scope), title });
    await client.ticket.create({ ...request(), title: "Sign-up" });
    const { id } = await client.branch.create({ ...request(), title: "drafts" });
    await client.branch.push({ ...request(), id, calls: [create("Usage page")] });

    // create another on the main line meanwhile, then merge the branch
    await client.ticket.create({ ...request(), title: "Billing" });
    await client.branch.merge({ ...request(), id });
    const numbers = (await objects.database.select().from(ticket.table))
        .map((row) => [row.title, row.number] as const)
        .toSorted((left, right) => left[0].localeCompare(right[0]));

    expect(numbers).toEqual([
        ["Billing", 2],
        ["Sign-up", 1],
        ["Usage page", 3],
    ]);
});
