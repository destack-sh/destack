import { AccessContext, Caller, principal } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import {
    CallSite,
    defineObject,
    definePackage,
    field,
    RICH_TEXT,
    shareable,
    tagging,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { ObjectFormat } from "./format.ts";

/** A project tasks belong to. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** A task with a value of each kind that reads as a word, and tags. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            notes: field.text(RICH_TEXT),
            project: field.reference(project).optional(),
            assignee: field.subject().optional(),
            estimate: field.duration("millisecond").optional(),
            isPinned: field.boolean().default(false),
            place: field
                .struct({ city: field.string(), floor: field.number().optional() })
                .optional(),
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** The types with this package's tags beside them, as this test module belongs to it. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), project, task],
});

test("write tasks by titles, a handle, tags and Markdown", async () => {
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const { scope } = objects;
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    const launch = await work.project.create({ scope, title: "Launch" });
    const urgent = await work.tag.create({ scope, name: "Urgent" });
    const full = await work.task.create({
        scope,
        title: "Post",
        notes: [
            { text: "Ship in " },
            { text: "May", marks: { bold: true } },
            { text: " with " },
            { node: { type: "mention", value: alice } },
            { text: " for " },
            { node: { type: "mention", value: project.reference(scope, launch.id) } },
        ],
        project: project.reference(scope, launch.id),
        assignee: alice,
        estimate: 5_400_000,
        place: { city: "Zurich" },
        taggings: [{ id: urgent.id }],
    });
    const bare = await work.task.create({ scope, title: "Run", assignee: bob });

    // read titles as alice, whose handle alone is known
    const caller = AccessContext.of(Caller.of(alice), objects.environment.clock.now());
    const format = new ObjectFormat({
        relations: objects.store.relations,
        localization: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        timeZone: "UTC",
        list: async (type, where) => {
            const call = type.call("list", { scope, where });
            const listed = await objects.store.query(caller, call, CallSite.client);

            return schema.looseObject({ items: schema.array(schema.jsonObject()) }).parse(listed)
                .items;
        },
        address: async ({ id }) => (id === users.alice ? "@alice" : undefined),
    });
    const rows = schema.array(schema.jsonObject()).parse([full, bare]);

    expect(
        await format.format(task, rows, [...task.properties, ...ObjectFormat.texts(task)]),
    ).toEqual([
        {
            id: full.id,
            title: "Post",
            project: "Launch",
            assignee: "@alice",
            estimate: "1h 30m",
            isPinned: false,
            place: { city: "Zurich" },
            notes: `Ship in **May** with @alice for @${launch.id}`,
            owner: "@alice",
            inheritance: "inherit",
            tags: ["Urgent"],
        },
        // leave out what has no value, and write a person without a handle by identifier
        {
            id: bare.id,
            title: "Run",
            assignee: users.bob,
            isPinned: false,
            owner: "@alice",
            inheritance: "inherit",
        },
    ]);
});
