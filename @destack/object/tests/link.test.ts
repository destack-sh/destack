import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { ObjectReference, RequestId, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { defineObject, definePackage, field, link, shareable } from "../src/index.ts";
import objectPackage from "../src/package.ts";
import { TestObjectStore, testIdentity } from "../src/test/index.ts";
import { users } from "./fixture/user.ts";

/** Tasks, which their writers link to other objects. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [link.attach({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** Tasks beside the platform's own types, links among them. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task],
});

/** A link's source and target as titles, and its kind. */
const Linked = schema.looseObject({
    kind: schema.string(),
    parent: schema.looseObject({ title: schema.string() }),
    targetId: schema.string(),
});

test("link tasks, read what each blocks and what blocks it, link once, and unlink", async () => {
    // serve alice's space with three tasks
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const request = () => ({ requestId: RequestId.create(objects.environment), scope });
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
            ...ObjectReference.columns("target", reference(ids.build)),
        });
    await blocks();
    await blocks();
    await work.link.create({
        ...request(),
        ...from(ids.build),
        kind: "related",
        ...ObjectReference.columns("target", reference(ids.ship)),
    });

    // read what links point at build, each with its source, then unlink design from build
    const titleOf = new Map([
        [ids.design, "Design"],
        [ids.build, "Build"],
        [ids.ship, "Ship"],
    ]);
    const pointing = async (id: string) => {
        const listed = await work.link.list({
            scope,
            where: { targetId: id },
            with: { parent: true },
        });

        return listed.items.map((item) => {
            const { kind, parent, targetId } = Linked.parse({
                ...item,
                parent: listed.included?.["parent"]?.[item.id],
            });

            return `${parent.title} ${kind} ${titleOf.get(targetId) ?? targetId}`;
        });
    };
    const blocking = await pointing(ids.build);
    const all = await work.link.list({ scope });
    await work.link.unlink({
        ...request(),
        ...from(ids.design),
        kind: "blocks",
        ...ObjectReference.columns("target", reference(ids.build)),
    });

    expect({
        blocking,
        related: await pointing(ids.ship),
        count: all.items.length,
        unlinked: await pointing(ids.build),
    }).toEqual({
        blocking: ["Design blocks Build"],
        related: ["Build related Ship"],
        count: 2,
        unlinked: [],
    });
});

test("offer linking and unlinking selected tasks, derived from the link's titled methods", () => {
    // read the link actions a selected task offers
    const moment = { now: 0, timeZone: "UTC" };
    const row = { id: "task-1", scope: "space-1", title: "Design" };
    const offered = task
        .actions([row], [], moment)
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
