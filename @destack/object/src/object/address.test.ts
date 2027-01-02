import { principal } from "@destack/access";
import { expect, test } from "@destack/test";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    definePackage,
    field,
    numbered,
    presentable,
    shareable,
    trashable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";

/** The space of the objects. */
const SCOPE = "space-01996ab0-0000-7000-8000-000000000321";

/** The UUID of each object. */
const UUID = "01a2ce80-1d4f-7c3e-a51b-903c9fe2a741";

/** The UUID in an address. */
const COMPACT = "01mb7807affgzaa6wg7jfy59t1";

/** A page addressed by its title. */
const page = defineObject({
    name: "page",
    plural: "pages",
    title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
    scope: space,
    fields: { title: field.string() },
});

/** A letter addressed by its identifier alone. */
const letter = defineObject({
    name: "letter",
    plural: "letters",
    title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
    scope: space,
    fields: { title: field.string() },
    traits: [presentable({ address: "identifier" })],
});

/** A project addressed by its key, also a former one, else by its title. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        key: { on: "key", renamed: "former" },
        fields: {
            title: field.string(),
            key: field.string(schema.string().regex(/^[A-Z]+$/u)).optional(),
        },
        traits: [shareable({}), trashable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["key"] }),
    }),
);

/** The package of the projects. */
const projectsPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), project],
});

/** A tag addressed by its required key. */
const tag = defineObject({
    name: "tag",
    plural: "tags",
    title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
    scope: space,
    key: { on: "name" },
    fields: { name: field.string() },
});

/** A task addressed by its number. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    scope: space,
    fields: { title: field.string() },
    traits: [numbered({ defaultKey: "TASK", identifier: "live" })],
});

test("write the address of each type", () => {
    // address a page by the words of its title, up to ten or so, and its identifier
    const pageOf = (title: string) => page.address.write({ id: `page-${UUID}`, title });
    expect([
        pageOf("One home per person"),
        pageOf("  Caf\u00e9 & Cr\u00e8me, 2nd draft!  "),
        pageOf("\u6771\u4eac \u65c5\u884c"),
        pageOf("?!"),
        pageOf("word ".repeat(40)),
        pageOf("a".repeat(80)),
        page.address.write({ id: `page-${UUID}` }),
    ]).toEqual([
        `one-home-per-person-${COMPACT}`,
        `cafe-creme-2nd-draft-${COMPACT}`,
        `\u6771\u4eac-\u65c5\u884c-${COMPACT}`,
        COMPACT,
        `${"word-".repeat(12)}${COMPACT}`,
        COMPACT,
        COMPACT,
    ]);

    // address a letter, a project with, without and after its key, and a task before and after its number
    const title = "Launch day";
    const projectId = `project-${UUID}`;
    const taskId = `task-${UUID}`;
    expect([
        letter.address.write({ id: `letter-${UUID}`, title }),
        project.address.write({ id: projectId, title, key: "LAUNCH" }),
        project.address.write({ id: projectId, title, key: null }),
        project.address.write({ id: projectId, title, key: "LAUNCH", deletedAt: 1 }),
        task.address.write({ id: taskId, title, number: null, identifier: null }),
        task.address.write({ id: taskId, title, number: 27, identifier: "TASK-27" }),
    ]).toEqual([
        COMPACT,
        "launch",
        `launch-day-${COMPACT}`,
        `launch-day-${COMPACT}`,
        `launch-day-${COMPACT}`,
        "TASK-27",
    ]);
});

test("read the address of each type", () => {
    // read the identifier after any words, a whole one, and none in other words
    const id = `page-${UUID}`;
    expect(
        [COMPACT, `one-home-${COMPACT}`, `another-${COMPACT}`, id, "one-home"].map((text) =>
            page.address.parse(text),
        ),
    ).toEqual([id, id, id, id, undefined]);

    // read a key in either case, else the identifier of a project without one
    const projectId = `project-${UUID}`;
    expect([
        project.address.parse("launch"),
        project.address.parse(`launch-day-${COMPACT}`),
        project.address.parse("launch day"),
    ]).toEqual(["LAUNCH", projectId, undefined]);

    // read a required key alone, writing the whole identifier of a row without one
    const tagId = `tag-${UUID}`;
    expect([
        tag.address.write({ id: tagId, name: "urgent" }),
        tag.address.write({ id: tagId }),
        tag.address.parse(tagId),
        tag.address.parse(COMPACT),
    ]).toEqual(["urgent", tagId, tagId, COMPACT]);

    // read a number with its key as typed, and alone in a path
    expect([
        task.address.parse("TASK-27"),
        task.address.parsePath("TASK-27"),
        task.address.parsePath("former-27"),
        task.address.parsePath("27"),
        task.address.parsePath(`launch-day-${COMPACT}`),
    ]).toEqual(["TASK-27", "#27", "#27", "#27", `task-${UUID}`]);
    expect(task.address.match(SCOPE, "#27")).toEqual({ scope: SCOPE, number: 27 });
});

test("find a renamed key by its former address", async () => {
    // address a project, then rename its key
    await using objects = await TestObjectStore.open({
        packages: [projectsPackage],
        scope: space.reference(Scope.universe.id, SCOPE),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(projectsPackage);
    const spaceId = objects.scope;
    const created = await client.project.create({ spaceId, title: "Launch day", key: "LAUNCH" });
    const former = project.address.write(created);
    const renamed = await client.project.update({ spaceId, id: created.id, key: "RELEASE" });

    // read it by both addresses at its home
    const read = async (text: string) =>
        await client.project.get({
            scope: spaceId,
            id: present(project.address.parsePath(text), `the address '${text}'`),
        });
    const current = project.address.write(renamed);
    expect([former, current]).toEqual(["launch", "release"]);
    expect([(await read(former)).id, (await read(current)).id]).toEqual([created.id, created.id]);
});
