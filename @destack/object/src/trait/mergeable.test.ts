import { Step } from "../method/step.ts";
import { principal, Role, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { RequestId, Scope, Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import {
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    link,
    mergeable,
    nested,
    type ObjectType,
    RICH_TEXT,
    shareable,
    tagging,
    TextList,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { mergeChange } from "./mergeable.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** People, whose duplicates merge. */
const person = defineObject(
    {
        name: "person",
        plural: "people",
        title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
        scope: [principal.space],
        fields: {
            name: field.string(schema.string().min(1)).labeled(t.context("label")`name`),
            jobTitle: field
                .string()
                .default("")
                .labeled(t.context("label")`job title`),
            city: field
                .string()
                .optional()
                .labeled(t.context("label")`city`),
            notes: field.text(RICH_TEXT).labeled(t.context("label")`notes`),
            nicknames: field
                .json(TextList)
                .default([])
                .labeled(t.context("label")`nicknames`),
            salary: field
                .number()
                .optional()
                .guard({ read: "manage", write: "manage" })
                .labeled(t.context("label")`salary`),
            manager: field
                .reference((): ObjectType => person)
                .optional()
                .labeled(t.context("label")`manager`),
            mentor: field
                .reference((): ObjectType => person)
                .optional()
                .labeled(t.context("label")`mentor`),
        },
        attachments: [
            comment.attach({ by: "comment" }),
            tagging.attach({ by: "write" }),
            link.attach({ by: "write" }),
        ],
        traits: [authored({ by: "write" }), mergeable({ by: "write" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "write" }), update: method.update() }),
);

/** A follower of any tracked object, each once. */
const follow = defineObject(
    {
        name: "follow",
        plural: "follows",
        title: t`${plural(argument("count"), { one: "follow", other: "follows" })}`,
        scope: [principal.space],
        fields: {
            follower: field
                .subject()
                .caller()
                .labeled(t.context("label")`follower`),
        },
        constraints: { once: { kind: "unique", on: ["parent", "follower"] } },
        access: { permissions: { read: through("parent", "read") } },
        on: [{ trait: "tracked", by: "read" }],
        traits: [nested({ in: "any", add: "follow" })],
    },
    (method) => ({ create: method.create({ permission: "read" }), list: method.list() }),
);

/** Topics in a tree, whose duplicates merge in any direction. */
const topic = defineObject(
    {
        name: "topic",
        plural: "topics",
        title: t`${plural(argument("count"), { one: "topic", other: "topics" })}`,
        scope: [principal.space],
        fields: { name: field.string().labeled(t.context("label")`name`) },
        attachments: [comment.attach({ by: "comment" })],
        traits: [
            nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
            authored({ by: "write" }),
            mergeable({ by: "write" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** List sixty nicknames after a prefix, of which a person takes 64. */
function sixty(prefix: string): string[] {
    return Array.from({ length: 60 }, (_, index) => `${prefix}${index}`);
}

/** People beside the platform's own types. */
const peoplePackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), person, follow, topic],
});

test("merge a duplicate and undo it", async () => {
    // serve alice's space with ben, and carol twice
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const ben = await client.person.create({ scope, name: "Ben" });
    const carol = await client.person.create({
        scope,
        name: "Carol Meier",
        jobTitle: "Designer",
        nicknames: ["Caro"],
    });
    const other = await client.person.create({
        scope,
        name: "C. Meier",
        city: "Zurich",
        nicknames: ["Caro", "CM"],
    });
    const at = (id: string) => ({ packageId: person.package.id, type: "person", scope, id });

    // comment on, link and tag the duplicate, sharing one tag with carol
    const vip = await client.tag.create({ scope, name: "VIP" });
    const press = await client.tag.create({ scope, name: "Press" });
    await client.comment.create({ scope, parent: at(other.id), body: [{ text: "Met in Bern" }] });
    await client.link.create({ scope, parent: at(ben.id), target: at(other.id) });
    await client.tagging.create({ scope, parent: at(carol.id), tag: { id: vip.id } });
    await client.tagging.create({ scope, parent: at(other.id), tag: { id: vip.id } });
    await client.tagging.create({ scope, parent: at(other.id), tag: { id: press.id } });

    // read the people with what belongs to each
    const read = async () => {
        const names = new Map<string, string>([
            [ben.id, "ben"],
            [carol.id, "carol"],
            [other.id, "other"],
        ]);
        const label = (reference: unknown) =>
            names.get(schema.looseObject({ id: schema.string() }).parse(reference).id);
        const people = await client.person.findMany({ scope, orderBy: { name: "asc" } });

        return {
            people: people.map(({ name, jobTitle, city, nicknames }) => [
                name,
                jobTitle,
                city,
                nicknames,
            ]),
            comments: (await client.comment.findMany({ scope })).map((each) => label(each.parent)),
            links: (await client.link.findMany({ scope })).map((each) => label(each.target)),
            taggings: (await client.tagging.findMany({ scope }))
                .map((each) => `${label(each.parent)} ${each.tag.id === vip.id ? "VIP" : "Press"}`)
                .toSorted(),
        };
    };
    const before = await read();

    // merge the duplicate, then undo that request
    const request = RequestId.create(objects.store.environment);
    const caller = userContext(users.alice, scope, {
        environment: objects.store.environment,
    }).access();
    await objects.store.mutate(caller, {
        id: request,
        calls: [
            person.record(
                "merge",
                { id: carol.id, duplicate: person.reference(scope, other.id) },
                scope,
            ),
        ],
    });
    const merged = await read();
    const revisions = await client.revision.findMany({ scope, orderBy: { startedAt: "asc" } });
    const histories = [carol.id, other.id].map((id) => [
        id,
        revisions.filter(({ parent }) => parent.id === id).map(({ kind }) => kind),
    ]);
    await objects.store.mutate(caller, {
        id: RequestId.create(objects.store.environment),
        calls: [person.record("undo", { id: carol.id, request }, scope)],
    });

    expect({ histories, merged, undone: await read() }).toEqual({
        histories: [
            [carol.id, ["create", "update"]],
            [other.id, ["create"]],
        ],
        merged: {
            people: [
                ["Ben", "", null, []],
                ["Carol Meier", "Designer", "Zurich", ["Caro", "CM"]],
            ],
            comments: ["carol"],
            links: ["carol"],
            taggings: ["carol Press", "carol VIP", "other VIP"],
        },
        undone: before,
    });
});

test("keep what people changed after a merge", async () => {
    // merge a duplicate into a person without a city
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const kept = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({
        scope,
        name: "C. Meier",
        jobTitle: "Designer",
        city: "Zurich",
    });
    await client.person.merge({
        scope,
        id: kept.id,
        duplicate: person.reference(scope, other.id),
        take: ["name"],
    });

    // move her to Bern, then separate the two
    await client.person.update({ scope, id: kept.id, city: "Bern" });
    await client.person.unmerge({
        scope,
        id: kept.id,
        duplicate: person.reference(scope, other.id),
    });
    const people = await client.person.findMany({ scope, orderBy: { name: "asc" } });

    // take back the name and the title, and leave the city people changed
    expect(people.map(({ name, jobTitle, city }) => [name, jobTitle, city])).toEqual([
        ["C. Meier", "Designer", "Zurich"],
        ["Carol", "", "Bern"],
    ]);
});

test("refuse merging a person the caller only reads", async () => {
    // share one person with bob to edit and the other to view
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(peoplePackage);
    const kept = await alice.person.create({ scope, name: "Carol" });
    const other = await alice.person.create({ scope, name: "C. Meier" });
    const hidden = await alice.person.create({ scope, name: "Dora" });
    const subject = principal.user.reference(Scope.universe.id, users.bob);
    for (const [id, role] of [
        [kept.id, Role.EDITOR],
        [other.id, Role.VIEWER],
    ] as const) {
        await alice.relationship.create({ object: person.reference(scope, id), role, subject });
    }

    // refuse bob's merge either way round and of a person hidden from him, and change nobody
    const bob = objects.as(users.bob).client(peoplePackage);
    const refused = [
        await refusal(
            bob.person.merge({ scope, id: kept.id, duplicate: person.reference(scope, other.id) }),
        ),
        await refusal(
            bob.person.merge({ scope, id: other.id, duplicate: person.reference(scope, kept.id) }),
        ),
        await refusal(
            bob.person.merge({ scope, id: kept.id, duplicate: person.reference(scope, hidden.id) }),
        ),
        await refusal(
            alice.person.merge({ scope, id: kept.id, duplicate: person.reference(scope, kept.id) }),
        ),
        await refusal(
            alice.person.merge({
                scope,
                id: kept.id,
                duplicate: follow.reference(scope, other.id),
            }),
        ),
    ];
    const people = await alice.person.findMany({ scope, orderBy: { name: "asc" } });
    const denial = [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'person.write' is forbidden: user 'universe/${users.bob}' cannot write person '${scope}/${other.id}'`,
    ];

    expect({ refused, names: people.map(({ name }) => name) }).toEqual({
        refused: [
            denial,
            denial,
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `person '${hidden.id}' not found`],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: duplicate: another person of the same scope",
            ],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: duplicate: another person of the same scope",
            ],
        ],
        names: ["C. Meier", "Carol", "Dora"],
    });
});

test("refuse merging a field the caller cannot write and a list past its limit", async () => {
    // share a person and a duplicate with a salary with bob, who edits both
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(peoplePackage);
    const kept = await alice.person.create({ scope, name: "Carol", nicknames: sixty("a") });
    const paid = await alice.person.create({ scope, name: "C. Meier", salary: 100 });
    const named = await alice.person.create({ scope, name: "Caro", nicknames: sixty("b") });
    const plain = await alice.person.create({ scope, name: "Meier", city: "Zurich" });
    const subject = principal.user.reference(Scope.universe.id, users.bob);
    for (const { id } of [kept, paid, named, plain]) {
        const object = person.reference(scope, id);
        await alice.relationship.create({ object, role: Role.EDITOR, subject });
    }

    // refuse both merges, and merge the duplicate without either
    const bob = objects.as(users.bob).client(peoplePackage);
    const merge = async (id: string) =>
        await bob.person.merge({ scope, id: kept.id, duplicate: person.reference(scope, id) });
    const refused = [await refusal(merge(paid.id)), await refusal(merge(named.id))];
    const merged = await merge(plain.id);
    const people = await alice.person.findMany({ scope, orderBy: { name: "asc" } });

    expect({
        refused,
        merged: [merged.id, merged.city, "salary" in merged],
        people: people.map(({ name, salary, nicknames }) => [name, salary, nicknames.length]),
    }).toEqual({
        refused: [
            ["FORBIDDEN", "FIELD_DENIED", "field 'salary' is forbidden: not readable"],
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: nicknames: too big: expected array to have <=64 items",
            ],
        ],
        merged: [kept.id, "Zurich", false],
        people: [
            ["C. Meier", 100, 0],
            ["Caro", null, 60],
            ["Carol", null, 60],
        ],
    });
});

test("join notes and separate them after an edit", async () => {
    // merge two people with notes
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const kept = await client.person.create({
        scope,
        name: "Carol",
        notes: [{ text: "Met in Bern" }],
    });
    const other = await client.person.create({
        scope,
        name: "C. Meier",
        notes: [{ text: "Likes tea" }],
    });
    const read = async () => (await client.person.get({ scope, id: kept.id })).notes;
    const before = await read();
    await client.person.merge({ scope, id: kept.id, duplicate: person.reference(scope, other.id) });
    const merged = await read();

    // write more, then separate the two
    await client.person.splice({
        scope,
        id: kept.id,
        field: "notes",
        replacements: [{ find: [{ text: "Met in Bern" }], text: [{ text: "Met in Bern in May" }] }],
        run: "alice",
    });
    await client.person.unmerge({
        scope,
        id: kept.id,
        duplicate: person.reference(scope, other.id),
    });

    // keep what she wrote, without the duplicate's notes
    expect({ before, merged, separated: await read() }).toEqual({
        before: [{ text: "Met in Bern" }],
        merged: [
            { text: "Met in Bern" },
            { node: { type: "paragraph", value: null, depth: 0 } },
            { text: "Likes tea" },
        ],
        separated: [{ text: "Met in Bern in May" }],
    });
});

test("move mentions with their links and undo them", async () => {
    // mention a duplicate in ben's notes, and ben in the duplicate's
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const mention = (id: string) => ({
        node: { type: "mention", value: Subject.object(person.reference(scope, id)) },
    });
    const ben = await client.person.create({ scope, name: "Ben" });
    const kept = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({ scope, name: "Caro", notes: [mention(ben.id)] });
    await client.person.replace({
        scope,
        id: ben.id,
        field: "notes",
        text: [{ text: "Ask " }, mention(other.id), { text: " in May" }],
        run: "alice",
    });

    // read the notes of each, and the links they make
    const read = async () => ({
        notes: (await client.person.findMany({ scope, orderBy: { createdAt: "asc" } })).map(
            ({ id, notes }) => [id, notes],
        ),
        links: (await client.link.findMany({ scope }))
            .map(({ parent, kind, target }) => `${parent.id} ${kind} ${target.id}`)
            .toSorted(),
    });
    const before = await read();
    const duplicate = person.reference(scope, other.id);
    await client.person.merge({ scope, id: kept.id, duplicate });
    const merged = await read();
    await client.person.unmerge({ scope, id: kept.id, duplicate });

    expect({ merged, undone: await read() }).toEqual({
        merged: {
            notes: [
                [ben.id, [{ text: "Ask " }, mention(kept.id), { text: " in May" }]],
                [kept.id, [mention(ben.id)]],
            ],
            links: [
                `${ben.id} mention ${kept.id}`,
                `${kept.id} mention ${ben.id}`,
                `${other.id} mention ${ben.id}`,
            ].toSorted(),
        },
        undone: before,
    });
});

test("undo a merge after a mention it moved was deleted", async () => {
    // mention a duplicate in ben's notes
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const mention = (id: string) => ({
        node: { type: "mention", value: Subject.object(person.reference(scope, id)) },
    });
    const ben = await client.person.create({ scope, name: "Ben" });
    const kept = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({ scope, name: "Caro" });
    await client.person.replace({
        scope,
        id: ben.id,
        field: "notes",
        text: [{ text: "Ask " }, mention(other.id), { text: " in May" }],
        run: "alice",
    });

    // merge it, delete the mention, then separate the two
    const duplicate = person.reference(scope, other.id);
    await client.person.merge({ scope, id: kept.id, duplicate });
    await client.person.replace({
        scope,
        id: ben.id,
        field: "notes",
        text: [{ text: "Ask in May" }],
        run: "alice-2",
    });
    await client.person.unmerge({ scope, id: kept.id, duplicate });
    const { notes } = await client.person.get({ scope, id: ben.id });

    expect({ notes, links: await client.link.findMany({ scope }) }).toEqual({
        notes: [{ text: "Ask in May" }],
        links: [],
    });
});

test("move two references of one person and leave those of the kept person to itself", async () => {
    // manage and mentor ben by a duplicate, who manages carol and is linked with her
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const other = await client.person.create({ scope, name: "Caro" });
    const by = person.reference(scope, other.id);
    const kept = await client.person.create({ scope, name: "Carol", manager: by });
    await client.person.create({ scope, name: "Ben", manager: by, mentor: by });
    const parent = person.reference(scope, kept.id);
    await client.link.create({ scope, parent, target: by });
    await client.link.create({ scope, parent: by, target: parent });

    // read who each refers to
    const read = async () => ({
        people: (await client.person.findMany({ scope, orderBy: { name: "asc" } })).map(
            ({ name, manager, mentor }) => [name, manager?.id, mentor?.id],
        ),
        links: (await client.link.findMany({ scope }))
            .map((each) => `${each.parent.id} ${each.target.id}`)
            .toSorted(),
    });
    const before = await read();
    await client.person.merge({ scope, id: kept.id, duplicate: by });
    const merged = await read();
    await client.person.unmerge({ scope, id: kept.id, duplicate: by });

    expect({ merged, undone: await read() }).toEqual({
        merged: {
            people: [
                ["Ben", kept.id, kept.id],
                ["Carol", other.id, undefined],
            ],
            links: before.links,
        },
        undone: before,
    });
});

test("open a restored duplicate after the kept person is purged", async () => {
    // merge a duplicate, then delete the kept person for good
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, store } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const kept = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({ scope, name: "Caro" });
    await client.person.merge({
        scope,
        id: kept.id,
        duplicate: person.reference(scope, other.id),
    });
    await client.person.delete({ scope, id: kept.id });
    await client.person.purge({ scope, id: kept.id });

    // restore the duplicate, and open it at its address
    const restored = await client.person.restore({ scope, id: other.id });
    const context = userContext(users.alice, scope, { environment: store.environment });
    const opened = await store.resolve(scope, [other.id], {}, context);

    expect([restored.name, opened.object.id]).toEqual(["Caro", other.id]);
});

test("open the kept person at a duplicate's address", async () => {
    // merge a first duplicate into a second, and that one into carol
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, store } = objects;
    const alice = objects.as(users.alice);
    const client = alice.client(peoplePackage);
    const carol = await client.person.create({ scope, name: "Carol" });
    const second = await client.person.create({ scope, name: "C. Meier" });
    const first = await client.person.create({ scope, name: "Meier" });
    await client.person.merge({
        scope,
        id: second.id,
        duplicate: person.reference(scope, first.id),
    });
    await client.person.merge({
        scope,
        id: carol.id,
        duplicate: person.reference(scope, second.id),
    });
    const context = userContext(users.alice, scope, { environment: store.environment });
    const open = async (id: string) => (await store.resolve(scope, [id], {}, context)).object.id;
    const merged = [await open(first.id), await open(second.id)];

    // separate the second again, and refuse separating what was never merged
    await client.person.unmerge({
        scope,
        id: carol.id,
        duplicate: person.reference(scope, second.id),
    });
    const refused = await refusal(
        client.person.unmerge({
            scope,
            id: second.id,
            duplicate: person.reference(scope, carol.id),
        }),
    );

    expect({ merged, separated: [await open(first.id), await open(second.id)], refused }).toEqual({
        merged: [carol.id, carol.id],
        separated: [second.id, second.id],
        refused: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: duplicate: a duplicate merged into this person",
        ],
    });
});

test.for([
    {
        title: "beside it",
        kept: "Travel",
        duplicate: "Trips",
        merged: ["Bern < Italy", "Italy < Travel", "Spain < Travel", "Travel"],
    },
    {
        title: "below it",
        kept: "Trips",
        duplicate: "Italy",
        merged: ["Bern < Trips", "Spain < Trips", "Travel", "Trips"],
    },
    {
        title: "above it",
        kept: "Italy",
        duplicate: "Trips",
        merged: ["Bern < Italy", "Italy", "Spain < Italy", "Travel"],
    },
    {
        title: "far above it",
        kept: "Bern",
        duplicate: "Trips",
        merged: ["Bern", "Italy < Bern", "Spain < Bern", "Travel"],
    },
])("merge a topic $title and undo it", async ({ kept, duplicate, merged }) => {
    // file two topics below trips, and one below italy
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const create = async (name: string, parent?: { readonly id: string }) =>
        await client.topic.create({
            scope,
            name,
            ...(parent === undefined ? {} : { parent: { id: parent.id } }),
        });
    await create("Travel");
    const trips = await create("Trips");
    const italy = await create("Italy", trips);
    await create("Spain", trips);
    await create("Bern", italy);

    // merge the duplicate, then separate it, listing the topics in use after each
    const topics = await client.topic.findMany({ scope });
    const find = (name: string) => present(topics.find((each) => each.name === name)?.id, name);
    const read = async () =>
        (await client.topic.findMany({ scope }))
            .map(({ name, parent }) => {
                const above = topics.find((each) => each.id === parent?.id);

                return above === undefined ? name : `${name} < ${above.name}`;
            })
            .toSorted();
    const input = { scope, id: find(kept), duplicate: topic.reference(scope, find(duplicate)) };
    await client.topic.merge(input);
    const after = await read();
    await client.topic.unmerge(input);

    expect({ merged: after, undone: await read() }).toEqual({
        merged,
        undone: ["Bern < Italy", "Italy < Trips", "Spain < Trips", "Travel", "Trips"],
    });
});

test("release what a merge recorded as each person is purged", async () => {
    // merge a first duplicate into a second, and that one into carol, with notes and cities
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, store } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const create = async (name: string, city: string) =>
        await client.person.create({ scope, name, city, notes: [{ text: `Met in ${city}` }] });
    const carol = await create("Carol", "Bern");
    const second = await create("Caro", "Zurich");
    const first = await create("C. Meier", "Basel");
    const merge = async (id: string, duplicateId: string) => {
        const duplicate = person.reference(scope, duplicateId);
        await client.person.merge({ scope, id, duplicate, take: ["city"] });
    };
    await merge(second.id, first.id);
    await merge(carol.id, second.id);

    // purge the second, then carol, listing what stays recorded after each
    const recorded = async () =>
        (await store.database.snapshot().read(mergeChange).findMany({ where: { scope } }))
            .map((each) => `${each.duplicateId} ${each.mergedId} ${each.type}.${each.field}`)
            .toSorted();
    const merged = await recorded();
    await client.person.purge({ scope, id: second.id });
    const purged = await recorded();
    await client.person.delete({ scope, id: carol.id });
    await client.person.purge({ scope, id: carol.id });

    expect({ merged, purged, emptied: await recorded() }).toEqual({
        merged: [
            ...["city", "deletedAt", "notes"].map(
                (name) => `${first.id} ${second.id} person.${name}`,
            ),
            ...["city", "deletedAt", "notes"].map(
                (name) => `${second.id} ${carol.id} person.${name}`,
            ),
        ].toSorted(),
        purged: [
            `${first.id} ${carol.id} person.deletedAt`,
            `${second.id} ${carol.id} person.deletedAt`,
        ].toSorted(),
        emptied: [],
    });
});

test("follow the kept person after the duplicate is purged", async () => {
    // follow a duplicate, merge it and delete it for good
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope, store } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const carol = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({ scope, name: "C. Meier" });
    const parent = person.reference(scope, other.id);
    await client.follow.create({ scope, parent });
    await client.person.merge({
        scope,
        id: carol.id,
        duplicate: person.reference(scope, other.id),
    });
    await client.person.purge({ scope, id: other.id });

    // open the old address, and refuse separating what is gone
    const context = userContext(users.alice, scope, { environment: store.environment });
    const opened = await store.resolve(scope, [other.id], {}, context);
    const follows = await client.follow.findMany({ scope });
    const refused = await refusal(
        client.person.unmerge({
            scope,
            id: carol.id,
            duplicate: person.reference(scope, other.id),
        }),
    );

    expect({
        opened: opened.object.id,
        follows: follows.map((each) => each.parent.id),
        refused,
    }).toEqual({
        opened: carol.id,
        follows: [carol.id],
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `person '${other.id}' not found`],
    });
});

test("restore a merged duplicate with its follower, then redo a merge", async () => {
    // merge a followed duplicate, taking its name
    await using objects = await TestObjectStore.open({
        packages: [peoplePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(peoplePackage);
    const carol = await client.person.create({ scope, name: "Carol" });
    const other = await client.person.create({ scope, name: "C. Meier" });
    await client.follow.create({ scope, parent: person.reference(scope, other.id) });
    const merge = {
        scope,
        id: carol.id,
        duplicate: person.reference(scope, other.id),
        take: ["name"],
    };
    const read = async () => ({
        names: (await client.person.findMany({ scope, orderBy: { name: "asc" } })).map(
            ({ name }) => name,
        ),
        follows: (await client.follow.findMany({ scope })).map((each) => each.parent.id),
    });
    await client.person.merge(merge);
    const merged = await read();

    // restore the duplicate from the trash
    await client.person.restore({ scope, id: other.id });
    const restored = await read();

    // read what redoes the merge once undone
    const step = { object: person, name: "unmerge", input: merge };
    const redo = Step.inverse(step, undefined, 0).map(({ method, input }) => ({ method, input }));

    expect({ merged, restored, redo }).toEqual({
        merged: { names: ["C. Meier"], follows: [carol.id] },
        restored: { names: ["C. Meier", "Carol"], follows: [other.id] },
        redo: [{ method: "merge", input: merge }],
    });
});
