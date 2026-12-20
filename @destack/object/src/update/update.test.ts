import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { defineObject, definePackage, field, shareable, tracked, update } from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Projects, which their writers post updates on. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            health: field.rollup("last", "updates", { column: "health", by: "createdAt" }),
        },
        attachments: [update.attach({ by: "write" })],
        traits: [shareable({}), tracked({ by: "read" })],
    },
    (method) => ({ create: method.create() }),
);

/** Projects beside the platform's own types. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), project],
});

test("post updates, read the latest health and its rollup, edit and delete one", async () => {
    // serve alice's space with a project
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const { scope } = objects;
    const launch = await work.project.create({ scope, title: "Launch" });
    const parent = project.reference(scope, launch.id);

    // post an update on track, then one at risk
    const first = await work.update.create({
        scope,
        parent,
        health: "onTrack",
        body: [{ text: "Venue booked" }],
    });
    const second = await work.update.create({
        scope,
        parent,
        health: "atRisk",
        body: [{ text: "Speaker dropped out" }],
    });

    // read the project's newest update and its health rollup, then mark it off track
    const latest = async () => {
        const read = await work.project.get(
            { scope, id: launch.id },
            { with: { updates: { orderBy: { createdAt: "desc", id: "desc" }, limit: 1 } } },
        );

        return [...read.updates.map((each) => each.health), read.health];
    };
    const posted = await latest();
    await work.update.update({ scope, id: second.id, health: "offTrack" });
    const edited = await latest();

    // delete the newest, which leaves the first as the newest
    await work.update.delete({ scope, id: second.id });
    const deleted = await latest();

    expect({ posted, edited, deleted, author: first.author }).toEqual({
        posted: ["atRisk", "atRisk"],
        edited: ["offTrack", "offTrack"],
        deleted: ["onTrack", "onTrack"],
        author: principal.user.reference(Scope.universe.id, users.alice),
    });
});
