import { DESCRIBE, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { type ObjectReference, Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { DeviceReplica } from "../device/index.ts";
import {
    defineObject,
    definePackage,
    field,
    link,
    Place,
    presentable,
    RICH_TEXT,
    shareable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestCaller, TestObjectStore, testIdentity } from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** Notes, which tasks never link to. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** Tasks, which their writers link to other tasks. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [link.attach({ by: "write", types: { target: ["self"] } })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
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

    // design relates to build, twice, and build relates to ship
    const relate = () =>
        work.link.create({
            ...request(),
            ...from(ids.design),
            kind: "related",
            target: Subject.object(reference(ids.build)),
        });
    await relate();
    await relate();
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
    const buildBacklinks = await pointing(ids.build);
    const all = await work.link.findMany({ scope: scope });
    await work.link.unlink({
        ...request(),
        ...from(ids.design),
        kind: "related",
        target: Subject.object(reference(ids.build)),
    });

    expect({
        buildBacklinks,
        related: await pointing(ids.ship),
        count: all.length,
        unlinked: await pointing(ids.build),
    }).toEqual({
        buildBacklinks: ["Design related Build"],
        related: ["Build related Ship"],
        count: 2,
        unlinked: [],
    });
});

test("refuse derived link kinds on create and unlink", async () => {
    // serve alice's space with a page mentioning an issue
    await using objects = await TestObjectStore.open({
        packages: [workspacePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(workspacePackage);
    const { scope } = objects;
    const roadmap = await client.page.create({ scope, title: "Roadmap" });
    const ticket = await client.issue.create({ scope, title: "Ship links" });
    const target = Subject.object(issue.reference(scope, ticket.id));
    const parent = {
        packageId: page.policy.definition.packageId,
        type: page.name,
        id: roadmap.id,
    };
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [{ node: { type: "mention", value: target } }],
        run: "body-1",
    });

    // refuse creating derived kinds directly and unlinking an existing derived link
    for (const kind of ["mentions", "embeds"] as const) {
        await expect(client.link.create({ scope, parent, kind, target })).rejects.toMatchObject({
            code: "BAD_REQUEST",
        });
    }
    await expect(
        client.link.unlink({ scope, parent, kind: "mentions", target }),
    ).rejects.toMatchObject({
        code: "BAD_REQUEST",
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
    const types = inputs.flatMap(({ name, type }) =>
        type.kind === "object" && type.types !== "any"
            ? [[name, type.types.map((each) => each.type)]]
            : type.kind === "object"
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

/** Presentable pages with two rich-text fields for mention and embed tests. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            summary: field.text(RICH_TEXT),
            body: field.text(RICH_TEXT),
        },
        attachments: [link.attach({ by: "write" })],
        traits: [shareable({}), presentable()],
    },
    (method) => ({ create: method.create(), update: method.update(), delete: method.delete() }),
);

/** Presentable issues that pages mention and embed. */
const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        traits: [shareable({}), presentable()],
    },
    (method) => ({ create: method.create(), update: method.update(), delete: method.delete() }),
);

/** Pages and issues beside the platform's own types. */
const workspacePackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), page, issue],
});

test("derive mention and embed links from text across fields and views", async () => {
    // serve alice's space with a page, a sub-page and an issue
    await using objects = await TestObjectStore.open({
        packages: [workspacePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(workspacePackage);
    const { scope } = objects;
    const roadmap = await client.page.create({ scope, title: "Roadmap" });
    const subpage = await client.page.create({ scope, title: "Details" });
    const ticket = await client.issue.create({ scope, title: "Ship links" });
    const ticketReference = issue.reference(scope, ticket.id);
    const subpageReference = page.reference(scope, subpage.id);
    const personReference = principal.user.reference(Scope.universe.id, users.bob);

    // mention the issue in both fields, mention a person, and embed the sub-page under two views
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "summary",
        text: [{ node: { type: "mention", value: ticketReference } }],
        run: "summary-1",
    });
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [
            { node: { type: "mention", value: ticketReference } },
            { node: { type: "mention", value: personReference } },
            {
                node: {
                    type: "embed",
                    depth: 0,
                    value: { object: subpageReference, layout: "card" },
                },
            },
            {
                node: {
                    type: "embed",
                    depth: 0,
                    value: { object: subpageReference, layout: "table" },
                },
            },
        ],
        run: "body-1",
    });

    // read derived backlinks on the issue and sub-page, and confirm no link was created for the person
    const readKinds = async (target: "issue" | "page", id: string) => {
        const found =
            target === "issue"
                ? await client.issue.get({ scope, id }, { with: { backlinks: true } })
                : await client.page.get({ scope, id }, { with: { backlinks: true } });

        return schema
            .array(Backlink)
            .parse(Reflect.get(found, "backlinks"))
            .map((each) => `${each.parent.id}:${each.kind}`);
    };
    const initial = {
        issue: await readKinds("issue", ticket.id),
        subpage: await readKinds("page", subpage.id),
        total: (await client.link.findMany({ scope })).length,
    };

    // remove the body mention and one embed view: both links remain while another reference exists
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [
            {
                node: {
                    type: "embed",
                    depth: 0,
                    value: { object: subpageReference, layout: "card" },
                },
            },
        ],
        run: "body-2",
    });
    const afterPartial = {
        issue: await readKinds("issue", ticket.id),
        subpage: await readKinds("page", subpage.id),
    };

    // remove the remaining mention and embed: both derived links are deleted
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "summary",
        text: [],
        run: "summary-2",
    });
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [],
        run: "body-3",
    });

    expect({
        initial,
        afterPartial,
        afterCleared: {
            issue: await readKinds("issue", ticket.id),
            subpage: await readKinds("page", subpage.id),
        },
    }).toEqual({
        initial: {
            issue: [`${roadmap.id}:mentions`],
            subpage: [`${roadmap.id}:embeds`],
            total: 2,
        },
        afterPartial: {
            issue: [`${roadmap.id}:mentions`],
            subpage: [`${roadmap.id}:embeds`],
        },
        afterCleared: {
            issue: [],
            subpage: [],
        },
    });
});

test("read backlinks and live foreign presentations through DESCRIBE", async () => {
    // serve alice's space with a page mentioning an issue
    await using objects = await TestObjectStore.open({
        packages: [workspacePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(workspacePackage);
    const { scope, store } = objects;
    const roadmap = await alice.page.create({ scope, title: "Roadmap" });
    const ticket = await alice.issue.create({ scope, title: "Ship links" });
    const roadmapReference = page.reference(scope, roadmap.id);
    const ticketReference = issue.reference(scope, ticket.id);
    await alice.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [{ node: { type: "mention", value: ticketReference } }],
        run: "body-1",
    });

    // share the issue with Bob (not the page), so Bob can read the issue but not the mentioning page
    await alice.relationship.create({
        scope,
        object: ticketReference,
        relation: "viewer",
        subject: principal.user.reference(Scope.universe.id, users.bob),
    });

    // grant a tasks frame read on issue and link, and only DESCRIBE on pages
    const app = principal.client.reference(Scope.universe.id, "tasks-frame");
    const grant = await new TestAccess(store.database, store.environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [
            { permission: issue.permission("read"), scope },
            { permission: link.permission("read"), scope },
            { permission: DESCRIBE, scope },
        ],
    );
    const aliceFrame = userContext(users.alice, scope, {
        environment: store.environment,
        actors: [app],
        grants: [grant],
    }).access();
    const bobFrame = userContext(users.bob, scope, {
        environment: store.environment,
    }).access();

    // read the first yielded presentation snapshot from the stream
    const presentOnce = async (
        caller: typeof aliceFrame,
        references: readonly ObjectReference[],
    ) => {
        const once = new AbortController();
        try {
            for await (const result of store.present(caller, scope, references, once.signal)) {
                once.abort();

                return result;
            }
        } finally {
            once.abort();
        }

        return null;
    };

    // alice's DESCRIBE-only frame sees the backlink and presentation; Bob sees neither
    const frame = new TestCaller(objects, users.alice, false, [app]);
    const frameClient = frame.client(workspacePackage);
    const bob = objects.as(users.bob).client(workspacePackage);
    const frameIssue = await frameClient.issue.get(
        { scope, id: ticket.id },
        { with: { backlinks: true } },
    );
    const bobIssue = await bob.issue.get({ scope, id: ticket.id }, { with: { backlinks: true } });
    const frameBacklinks = schema
        .array(Backlink)
        .parse(Reflect.get(frameIssue, "backlinks"))
        .map((each) => `${each.parent.id}:${each.kind}`);
    const bobBacklinks = schema
        .array(Backlink)
        .parse(Reflect.get(bobIssue, "backlinks"))
        .map((each) => `${each.parent.id}:${each.kind}`);
    const presented = {
        alice: await presentOnce(aliceFrame, [roadmapReference, ticketReference]),
        bob: await presentOnce(bobFrame, [roadmapReference]),
    };

    // replicate only issue and link on a device, and watch a local issue plus foreign page live
    const deviceStorage = await TestDatabase.create(DeviceReplica.tables({ issue, link }), {
        environment: store.environment,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(deviceStorage.database, scope, { issue, link });
    const device = await DeviceReplica.open({
        environment: store.environment,
        database: deviceStorage.database,
        objects: { issue, link },
        scope,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        remote: frame.connect(workspacePackage),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$push(signal));
    tasks.run((signal) => device.$follow(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
        await deviceStorage.close();
    });

    // subscribe to the issue with backlinks and present its foreign page source live
    const liveIssue = device.issue
        .get({ id: ticket.id }, { with: { backlinks: true } })
        .subscribe();
    await liveIssue.ready;
    const shown = device.$present([ticketReference, roadmapReference]);
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    const watched = shown.watch(stop.signal);
    const first = await watched.next();
    await alice.page.update({ scope, id: roadmap.id, title: "Q4 Roadmap" });
    const renamed = await watched.next();

    // deleting the page cascades its derived mention link
    await alice.page.delete({ scope, id: roadmap.id });
    const afterDelete = await alice.link.findMany({ scope });

    expect({
        frameBacklinks,
        bobBacklinks,
        presented,
        first: first.done === true ? null : first.value.value,
        renamed: renamed.done === true ? null : renamed.value.value,
        afterDeleteCount: afterDelete.length,
    }).toEqual({
        frameBacklinks: [`${roadmap.id}:mentions`],
        bobBacklinks: [],
        presented: {
            alice: [
                { id: roadmap.id, title: "Roadmap", icon: null, color: null },
                { id: ticket.id, title: "Ship links", icon: null, color: null },
            ],
            bob: [null],
        },
        first: [
            { id: ticket.id, title: "Ship links", icon: null, color: null },
            { id: roadmap.id, title: "Roadmap", icon: null, color: null },
        ],
        renamed: [
            { id: ticket.id, title: "Ship links", icon: null, color: null },
            { id: roadmap.id, title: "Q4 Roadmap", icon: null, color: null },
        ],
        afterDeleteCount: 0,
    });
});
