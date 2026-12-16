import { principal, relation } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import {
    defineObject,
    definePackage,
    field,
    link,
    presentable,
    RICH_TEXT,
    TextSequence,
    trashable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** Tasks, which pages link to and mention. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({ create: method.create() }),
);

/** Pages with rich text, which link to tasks and mention them. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            body: field.text(RICH_TEXT),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        attachments: [link.attach({ by: "write", types: { target: [task] } })],
        traits: [presentable({ title: "title" }), trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Tasks and pages beside the platform's own types. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, page],
});

/** Serve Alice's space with tasks and pages, and her client of them. */
async function openStore() {
    // open the store, calling it as Alice through her client and her access
    const objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const alice = userContext(users.alice, objects.scope, {
        environment: objects.environment,
    }).access();

    return {
        objects,
        work,
        alice,
        scope: objects.scope,
        [Symbol.asyncDispose]: () => objects[Symbol.asyncDispose](),
    };
}

test("read the links and mentions into an object, newest first", async () => {
    // write a task, a page mentioning it, and a page that blocks it
    await using opened = await openStore();
    const { objects, work, alice, scope } = opened;
    const seeds = await work.task.create({ scope, title: "Order tomato seeds" });
    const target = task.reference(scope, seeds.id);
    const plan = await work.page.create({ scope, title: "Spring plan" });
    const typed = new TextSequence().change(
        { from: 0, to: 0, insert: "Before spring: " },
        { run: "r1", offset: 0 },
    );
    const mention = { type: "mention", value: Subject.object(target) };
    const mentioned = await work.page.edit({
        scope,
        id: plan.id,
        field: "body",
        edits: [
            ...typed,
            { insert: mention, run: "r2", start: 0, after: { run: "r1", offset: 14 } },
        ],
    });
    const shed = await work.page.create({ scope, title: "Shed" });
    await work.link.create({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: shed.id },
        kind: "blocks",
        target: Subject.object(target),
    });

    // act for Alice through an app granted only to describe
    const app = principal.client.reference(Scope.universe.id, "client-app");
    const granted = await new TestAccess(
        objects.store.database,
        objects.environment,
    ).replicateGrant(principal.user.reference("universe", users.alice), app, [
        { permission: { every: "describe" }, scope },
    ]);
    const described = userContext(users.alice, scope, {
        environment: objects.environment,
        actors: [app],
        grants: [granted],
    }).access();
    const read = async (caller: typeof alice) => {
        const { backlinks, total, isComplete } = await objects.store.backlinks(
            caller,
            scope,
            target,
        );

        return {
            total,
            isComplete,
            backlinks: backlinks.map(({ source, via }) => [
                source.row["title"],
                source.access,
                via,
            ]),
        };
    };

    // show both sources to Alice, and their titles alone to the app
    expect([await read(alice), await read(described)]).toEqual([
        {
            total: 2,
            isComplete: true,
            backlinks: [
                ["Shed", "read", { kind: "link", link: "blocks" }],
                ["Spring plan", "read", { kind: "mention", field: "body" }],
            ],
        },
        {
            total: 2,
            isComplete: true,
            backlinks: [
                ["Shed", "describe", { kind: "link", link: "blocks" }],
                ["Spring plan", "describe", { kind: "mention", field: "body" }],
            ],
        },
    ]);

    // show the app each source's presentation alone, its identifier and title
    const { backlinks: describedSources } = await objects.store.backlinks(described, scope, target);
    expect(describedSources.map(({ source }) => source.row)).toEqual([
        { id: shed.id, title: "Shed" },
        { id: plan.id, title: "Spring plan" },
    ]);

    // drop the shed once trashed, then the plan once its edit is undone
    await work.page.delete({ scope, id: shed.id });
    const trashed = await read(alice);
    await work.page.edit({
        scope,
        id: plan.id,
        field: "body",
        edits: mentioned.inverse,
    });
    expect([trashed, await read(alice)]).toEqual([
        {
            total: 1,
            isComplete: true,
            backlinks: [["Spring plan", "read", { kind: "mention", field: "body" }]],
        },
        { total: 0, isComplete: true, backlinks: [] },
    ]);
});

test("return no backlinks for an object the caller cannot see", async () => {
    // write Alice's task and a page of hers that blocks it
    await using opened = await openStore();
    const { objects, work, scope } = opened;
    const seeds = await work.task.create({ scope, title: "Order tomato seeds" });
    const target = task.reference(scope, seeds.id);
    const shed = await work.page.create({ scope, title: "Shed" });
    await work.link.create({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: shed.id },
        kind: "blocks",
        target: Subject.object(target),
    });

    // answer Bob, who sees neither, as for an object without backlinks
    const bob = userContext(users.bob, scope, { environment: objects.environment }).access();
    expect(await objects.store.backlinks(bob, scope, target)).toEqual({
        backlinks: [],
        total: 0,
        isComplete: true,
    });
});

test("mark backlinks incomplete past the scan bound", async () => {
    // block a task from two pages, then read with a scan of one edge per kind
    await using opened = await openStore();
    const { objects, work, alice, scope } = opened;
    const seeds = await work.task.create({ scope, title: "Order tomato seeds" });
    const target = task.reference(scope, seeds.id);
    for (const title of ["Shed", "Fence"]) {
        const blocking = await work.page.create({ scope, title });
        await work.link.create({
            scope,
            parent: {
                packageId: page.policy.definition.packageId,
                type: page.name,
                id: blocking.id,
            },
            kind: "blocks",
            target: Subject.object(target),
        });
    }
    const read = async (bounds: { readonly limit?: number; readonly scan?: number }) => {
        const { backlinks, total, isComplete } = await objects.store.backlinks(
            alice,
            scope,
            target,
            bounds,
        );

        return { titles: backlinks.map(({ source }) => source.row["title"]), total, isComplete };
    };

    // count what the scan read, limit what the answer lists, and say when edges went unread
    expect([await read({}), await read({ limit: 1 }), await read({ scan: 1 })]).toEqual([
        { titles: ["Fence", "Shed"], total: 2, isComplete: true },
        { titles: ["Fence"], total: 2, isComplete: true },
        { titles: ["Shed"], total: 1, isComplete: false },
    ]);
});

test("follow backlinks on a device as a page it does not hold links to the object", async () => {
    // follow a task's backlinks on Alice's device, which follows tasks alone, as a task page does
    await using opened = await openStore();
    const { objects, work, scope } = opened;
    const seeds = await work.task.create({ scope, title: "Order tomato seeds" });
    const target = task.reference(scope, seeds.id);
    const device = await objects.replicate(
        { task },
        { scope, caller: principal.user.reference(Scope.universe.id, users.alice) },
    );
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const followed = device.task.findMany().subscribe();
    onTestFinished(() => followed.close());
    await followed.read();
    const values = device.$backlinks(target).watch(stopping.signal);
    const until = async (isMet: (titles: readonly unknown[]) => boolean) => {
        for (let next = await values.next(); next.done !== true; next = await values.next()) {
            const titles = next.value.value.backlinks.map(({ source }) => source.row["title"]);
            if (isMet(titles)) {
                return titles;
            }
        }

        return [];
    };
    const before = await until(() => true);

    // show the page once it links to the task, as the home moves past its commit
    const shed = await work.page.create({ scope, title: "Shed" });
    await work.link.create({
        scope,
        parent: { packageId: page.policy.definition.packageId, type: page.name, id: shed.id },
        kind: "blocks",
        target: Subject.object(target),
    });
    const after = await objects.simulation.wait(until((titles) => titles.length > 0));
    expect([before, after]).toEqual([[], ["Shed"]]);
});
