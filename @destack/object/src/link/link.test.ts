import { PRESENT, principal, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { argument, plural, t } from "@destack/locale";
import { JsonValue, schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { DeviceReplica } from "../device/index.ts";
import {
    ActionInput,
    comment,
    defineObject,
    definePackage,
    field,
    link,
    ObjectType,
    Place,
    presentable,
    RICH_TEXT,
    shareable,
} from "../index.ts";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import objectPackage from "../package.ts";
import { TestCaller, TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { Subscription } from "../client/index.ts";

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

/** Contacts, related to each other by kinds of their own and to anything else directly. */
const contact = defineObject(
    {
        name: "contact",
        plural: "contacts",
        title: t`${plural(argument("count"), { one: "contact", other: "contacts" })}`,
        scope: [principal.space],
        fields: { name: field.string(schema.string().min(1)) },
        attachments: [
            link.attach({
                by: "write",
                kinds: {
                    manager: {
                        title: t.context("option")`Manager`,
                        inverse: t.context("option")`Manages`,
                        types: { target: ["self"] },
                    },
                    partner: {
                        title: t.context("option")`Partner`,
                        types: { target: ["self"] },
                    },
                },
            }),
        ],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** Tasks beside the platform's own types, links among them. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, note, contact],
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
            target: Subject.object(reference(ids.build)),
        });
    await relate();
    await relate();
    await work.link.create({
        ...request(),
        ...from(ids.build),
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
        kind: "direct",
        target: Subject.object(reference(ids.build)),
    });

    expect({
        buildBacklinks,
        related: await pointing(ids.ship),
        count: all.length,
        unlinked: await pointing(ids.build),
    }).toEqual({
        buildBacklinks: ["Design direct Build"],
        related: ["Build direct Ship"],
        count: 2,
        unlinked: [],
    });
});

test("refuse unlinking a mention", async () => {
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

    // find no link a person added, and leave the mention its text has
    await expect(
        client.link.unlink({ scope, parent, kind: "mention", target }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const kinds = (await client.link.findMany({ scope })).map((each) => [each.kind, each.field]);

    expect(kinds).toEqual([["mention", "body"]]);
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

test("relate contacts by the kinds their type adds", async () => {
    // serve alice's space with two contacts and a note
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const { scope } = objects;
    const [ben, anna] = await Promise.all(
        ["Ben", "Anna"].map((name) => work.contact.create({ scope, name })),
    );
    const idea = await work.note.create({ scope, title: "Idea" });
    const at = (id: string | undefined) => contact.reference(scope, id ?? "");
    const relate = (kind: string, target: Subject) =>
        work.link.create({ scope, parent: at(ben?.id), kind, target });

    // relate ben to anna twice over, and ben to a note directly
    await relate("manager", Subject.object(at(anna?.id)));
    await relate("partner", Subject.object(at(anna?.id)));
    await relate("direct", Subject.object(note.reference(scope, idea.id)));
    const kinds = async () => {
        const links = await work.link.findMany({ where: { parent: at(ben?.id) }, scope });

        return links.map(({ kind, target }) => `${kind} ${target.type}`).toSorted();
    };
    const related = await kinds();

    // refuse a kind contacts lack, one only text makes, and a manager who is a note
    const refusals = await Promise.allSettled([
        relate("sibling", Subject.object(at(anna?.id))),
        relate("mention", Subject.object(at(anna?.id))),
        relate("manager", Subject.object(note.reference(scope, idea.id))),
    ]);
    const messages = refusals.map((each) =>
        each.status === "rejected" ? schema.instanceof(Error).parse(each.reason).message : "made",
    );

    // remove one relation and keep the others
    await work.link.unlink({
        scope,
        parent: at(ben?.id),
        kind: "partner",
        target: Subject.object(at(anna?.id)),
    });

    expect({ related, messages, remaining: await kinds() }).toEqual({
        related: ["direct note", "manager contact", "partner contact"],
        messages: [
            "invalid input: kind: one of the kinds contact takes, direct, manager, partner",
            "invalid input: kind: one of the kinds contact takes, direct, manager, partner",
            "'target' note is invalid: contact takes 'contact'",
        ],
        remaining: ["direct note", "manager contact"],
    });
});

test("offer contacts alone as a manager", () => {
    // read the types the target takes for each kind given
    const input = link.action("create", contact).call?.inputs.find(({ name }) => name === "target");
    const target = input === undefined ? undefined : ActionInput.from(input.describe());
    const types = [{}, { kind: "direct" }, { kind: "manager" }].map((values) => {
        const given = target?.objectTypes(values);

        return given === "any" ? given : given?.map((each) => each.type);
    });

    expect(types).toEqual(["any", "any", ["contact"]]);
});

test("offer the kinds a type adds in its link form", () => {
    // read the choices of each type's link form
    const offered = [contact, task].map((type) =>
        (link.action("create", type).call?.inputs ?? []).flatMap((input) =>
            input.type.kind === "choice" ? input.type.choices : [],
        ),
    );

    expect(offered).toEqual([
        [
            { value: "direct", title: t.context("option")`Related to` },
            {
                value: "manager",
                title: t.context("option")`Manager`,
                inverse: t.context("option")`Manages`,
            },
            { value: "partner", title: t.context("option")`Partner` },
        ],
        [],
    ]);
});

test("describe the kinds a type adds and the types they take", () => {
    // let a project have notes as its briefs
    const project = defineObject({
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        access: { permissions: ["write"] },
        attachments: [
            link.attach({
                by: "write",
                kinds: {
                    brief: {
                        title: t.context("option")`Brief`,
                        inverse: t.context("option")`Brief of`,
                        types: { target: [note] },
                    },
                },
            }),
        ],
    });

    // declare it from its description beside the types it refers to
    const known = ObjectType.dependencies([project]);
    const [declared] = ObjectTypePool.of(known).declare([ObjectDescription.of(project)]);

    expect({
        kinds: declared?.kinds(link),
        types: declared?.narrowed(link, "target", "brief"),
        isListed: known.includes(note),
    }).toEqual({
        kinds: project.kinds(link),
        types: [note.typeReference],
        isListed: true,
    });
});

test("refuse kinds a type cannot add", () => {
    // add a kind links have, one that is no property name, and one to a type without kinds
    const title = t.context("option")`Manager`;

    expect(() => link.attach({ by: "write", kinds: { embed: { title } } })).toThrow(
        new TypeError("object 'link' already has a kind 'embed'"),
    );
    expect(() => link.attach({ by: "write", kinds: { "line manager": { title } } })).toThrow(
        new TypeError("kind 'line manager' of 'link' is not a property name"),
    );
    expect(() => comment.attach({ by: "write", kinds: { manager: { title } } })).toThrow(
        new TypeError("object 'comment' takes no kinds from its hosts"),
    );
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
        ["task.link.create", t.context("action")`Add link`],
        ["task.link.unlink", t.context("action")`Remove link`],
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
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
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
        fields: { title: field.string(schema.string().min(1)).labeled(t.context("label")`title`) },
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
                    value: {
                        object: subpageReference,
                        layout: "card",
                        width: null,
                        align: "start",
                    },
                },
            },
            {
                node: {
                    type: "embed",
                    depth: 0,
                    value: {
                        object: subpageReference,
                        layout: "table",
                        width: null,
                        align: "start",
                    },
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

    // remove the body mention and one embed view, and find the summary's mention and the other view
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "body",
        text: [
            {
                node: {
                    type: "embed",
                    depth: 0,
                    value: {
                        object: subpageReference,
                        layout: "card",
                        width: null,
                        align: "start",
                    },
                },
            },
        ],
        run: "body-2",
    });
    const afterPartial = {
        issue: await readKinds("issue", ticket.id),
        subpage: await readKinds("page", subpage.id),
    };

    // remove the remaining mention, and the embed by a splice, which a replacement cannot drop
    await client.page.replace({
        scope,
        id: roadmap.id,
        field: "summary",
        text: [],
        run: "summary-2",
    });
    const body = { scope, id: roadmap.id, field: "body" as const, run: "body-3" };
    const refused = await refusal(client.page.replace({ ...body, text: [] }));
    await client.page.splice({
        ...body,
        replacements: [
            {
                find: [
                    {
                        node: {
                            type: "embed",
                            depth: 0,
                            value: {
                                object: subpageReference,
                                layout: "card",
                                width: null,
                                align: "start",
                            },
                        },
                    },
                ],
                text: [],
            },
        ],
    });

    expect({
        initial,
        afterPartial,
        refused,
        afterCleared: {
            issue: await readKinds("issue", ticket.id),
            subpage: await readKinds("page", subpage.id),
        },
    }).toEqual({
        initial: {
            issue: [`${roadmap.id}:mention`, `${roadmap.id}:mention`],
            subpage: [`${roadmap.id}:embed`],
            total: 3,
        },
        afterPartial: {
            issue: [`${roadmap.id}:mention`],
            subpage: [`${roadmap.id}:embed`],
        },
        refused: [
            "BAD_REQUEST",
            "TEXT_EDIT_INVALID",
            `text of 'body' is invalid: leaves out the embedded page '${subpage.id}', which only 'splice' removes`,
        ],
        afterCleared: {
            issue: [],
            subpage: [],
        },
    });
});

test("read backlinks and live presentations through PRESENT", async () => {
    // serve alice's space with a page mentioning an issue
    await using objects = await TestObjectStore.open({
        packages: [workspacePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(workspacePackage);
    const { scope, store } = objects;
    const roadmap = await alice.page.create({ scope, title: "Roadmap" });
    const ticket = await alice.issue.create({ scope, title: "Ship links" });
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
        object: ticketReference,
        role: Role.VIEWER,
        subject: principal.user.reference(Scope.universe.id, users.bob),
    });

    // grant a tasks frame read on issue and link, and only PRESENT on pages
    const app = principal.client.reference(Scope.universe.id, "tasks-frame");
    await new TestAccess(store.database, store.environment).replicateGrant(
        principal.user.reference(Scope.universe.id, users.alice),
        app,
        [
            { permission: issue.permission("read"), scope },
            { permission: link.permission("read"), scope },
            { permission: PRESENT, scope },
        ],
    );

    // alice's PRESENT-only frame sees the backlink and presentation; Bob sees neither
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
    // replicate the frame's issues, links and pages on a device
    const deviceStorage = await TestDatabase.create(DeviceReplica.tables({ issue, link, page }), {
        environment: store.environment,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(deviceStorage.database, scope, { issue, link, page });
    const device = await DeviceReplica.open({
        environment: store.environment,
        database: deviceStorage.database,
        objects: { issue, link, page },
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

    // follow the page the frame may only present, its other columns concealed, live as alice renames it
    const shown = device.page.get({ id: roadmap.id }).subscribe();
    await shown.ready;
    const stop = new AbortController();
    onTestFinished(() => stop.abort());
    const watched = Subscription.watch(shown, stop.signal);
    const first = await watched.next();
    await alice.page.update({ scope, id: roadmap.id, title: "Q4 Roadmap" });
    const renamed = await watched.next();

    // deleting the page cascades its derived mention link
    await alice.page.delete({ scope, id: roadmap.id });
    const afterDelete = await alice.link.findMany({ scope });

    expect({
        frameBacklinks,
        bobBacklinks,
        first: first.done === true ? null : first.value.value,
        renamed: renamed.done === true ? null : JsonValue.object(renamed.value.value)["title"],
        afterDeleteCount: afterDelete.length,
    }).toEqual({
        frameBacklinks: [`${roadmap.id}:mention`],
        bobBacklinks: [],
        first: {
            id: roadmap.id,
            scope,
            title: "Roadmap",
            icon: null,
            color: null,
            body: [],
            summary: [],
            owner: null,
            access: "open",
            labels: null,
            revision: null,
            createdAt: null,
            createdBy: null,
            updatedAt: null,
            updatedBy: null,
            detachedAt: null,
            detachedFields: null,
            managerInstallationId: null,
            managerName: null,
            managerObject: null,
            managerPackageId: null,
        },
        renamed: "Q4 Roadmap",
        afterDeleteCount: 0,
    });
});
