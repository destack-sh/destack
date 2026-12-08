import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { expect, test } from "@destack/test";
import { defineObject, definePackage, field, link, Place, shareable } from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Notes, which tasks never link to. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** Tasks, which their writers link to other tasks. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [link.attach({ by: "write", types: { target: ["self"] } })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** Tasks beside the platform's own types, links among them. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, note],
});

/** A link as its target's backlinks read it: its kind and the object linking. */
const Backlink = schema.looseObject({
    kind: schema.string(),
    parent: schema.looseObject({ id: schema.string() }),
});

test("link and unlink tasks", async () => {
    // serve alice's space with three tasks
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const request = () => ({ scope });
    const [design, build, ship] = await Promise.all(
        ["Design", "Build", "Ship"].map((title) => work.task.create({ ...request(), title })),
    );
    const reference = (id: string) => ({
        packageId: task.policy.definition.packageId,
        type: task.name,
        scope,
        id,
    });
    const ids = { design: design?.id ?? "", build: build?.id ?? "", ship: ship?.id ?? "" };

    // design blocks build, twice, and build relates to ship
    const blocks = () =>
        work.link.create({
            ...request(),
            ...from(ids.design),
            kind: "blocks",
            target: Subject.object(reference(ids.build)),
        });
    await blocks();
    await blocks();
    await work.link.create({
        ...request(),
        ...from(ids.build),
        kind: "related",
        target: Subject.object(reference(ids.ship)),
    });

    // read the links pointing at a task as its backlinks, then unlink design from build
    const titleOf = new Map([
        [ids.design, "Design"],
        [ids.build, "Build"],
        [ids.ship, "Ship"],
    ]);
    const pointing = async (id: string) => {
        const found = await work.task.get({ scope, id }, { with: { backlinks: true } });
        const backlinks = schema.array(Backlink).parse(Reflect.get(found, "backlinks"));

        return backlinks.map(
            (each) => `${titleOf.get(each.parent.id)} ${each.kind} ${titleOf.get(id)}`,
        );
    };
    const blocking = await pointing(ids.build);
    const all = await work.link.findMany({ scope: scope });
    await work.link.unlink({
        ...request(),
        ...from(ids.design),
        kind: "blocks",
        target: Subject.object(reference(ids.build)),
    });

    expect({
        blocking,
        related: await pointing(ids.ship),
        count: all.length,
        unlinked: await pointing(ids.build),
    }).toEqual({
        blocking: ["Design blocks Build"],
        related: ["Build related Ship"],
        count: 2,
        unlinked: [],
    });
});

test("refuse links from tasks to notes", async () => {
    // serve alice's space with a task and a note
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const { scope } = objects;
    const design = await work.task.create({ scope, title: "Design" });
    const idea = await work.note.create({ scope, title: "Idea" });

    // link a task to a note
    const linked = work.link.create({
        scope,
        ...from(design?.id ?? ""),
        kind: "related",
        target: Subject.object({
            packageId: note.policy.definition.packageId,
            type: note.name,
            scope,
            id: idea?.id ?? "",
        }),
    });

    await expect(linked).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "'target' note is invalid: task takes 'task'",
    });
});

test("offer tasks as link targets", () => {
    // read the types of the link inputs on a task
    const inputs = link.action("create", task).call?.inputs ?? [];
    const types = inputs.flatMap(({ name, value }) =>
        value.kind === "object" && value.types !== "any"
            ? [[name, value.types.map((type) => type.name)]]
            : value.kind === "object"
              ? [[name, "any"]]
              : [],
    );

    expect(types).toEqual([
        ["tasks", ["task"]],
        ["target", ["task"]],
    ]);
});

test("fill the page's task as the parent only", () => {
    // open the link action on a task's page
    const at = task.policy.reference("space-1", "task-1");
    const resolved = link.action("create", task).call?.resolve([Place.current(at)], {});

    expect(resolved?.values).toEqual({ tasks: [at] });
});

test("offer link actions", () => {
    // read the link actions a selected task offers
    const context = {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    };
    const row = { id: "task-1", scope: "space-1", title: "Design" };
    const offered = task
        .actions([row], [], context)
        .filter((action) => action.call?.object === link)
        .map((action) => [action.name, action.title]);

    expect(offered).toEqual([
        ["link.create", t.context("action")`Link`],
        ["link.unlink", t.context("action")`Remove link`],
    ]);
});

/** Link from a task as the parent. */
function from(id: string) {
    return { parent: { packageId: task.policy.definition.packageId, type: task.name, id } };
}
