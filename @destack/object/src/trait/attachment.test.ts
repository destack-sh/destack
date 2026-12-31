import { installation } from "../test/installed.ts";
import { invitation } from "../access/invitation.ts";
import { relationship } from "../access/relationship.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import {
    testSimulation,
    testEvents,
    serversOf,
    TestObjectStore,
    testIdentity,
} from "../test/index.ts";
import { present, schema, type Identifier, Uuid } from "@destack/schema";
import { expect, refusal, onTestFinished, test } from "@destack/test";
import {
    InstallationId,
    installedPackage,
    intersection,
    permission,
    principal,
    relation,
    subjectSet,
    through,
    union,
} from "@destack/access";
import { asc, eq, defineDatabase, Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { TestAccess } from "@destack/access/test";
import { PackageVersion, PackageId } from "@destack/package";
import { RequestId, Scope, Subject } from "@destack/sync";
import {
    defineObject,
    field,
    ParentInput,
    type CallableName,
    ObjectType,
    tablesOf,
    authored,
    nested,
    shareable,
    definePackage,
    tagging,
    tracked,
} from "../index.ts";
import { user } from "../../tests/fixture/schema.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { testCallKey } from "@destack/object/test";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space containing the objects. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000003");

/** A package other than the one declaring the remarks. */
const OTHER_PACKAGE = PackageId.parse("package-019f5530-8000-7000-8000-0000000000b7");

/** The package of tags, which posters let its installations attach. */
const TAGS = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-0000000000b8",
    name: "@example/tags",
    version: "2026.10.0",
});

/** Tags on any object that takes them, readable by whoever reads it. */
const tag = defineObject(
    {
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
        scope: space,
        fields: { text: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "tag") },
        },
        traits: [nested({ in: "any", add: "tag" })],
    },
    (method) => ({ create: method.create() }),
    { package: TAGS },
);

/** Posters their owner reads, taking tags from readers and the tags package's installations. */
const poster = defineObject(
    {
        name: "poster",
        plural: "posters",
        title: t`${plural(argument("count"), { one: "poster", other: "posters" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        attachments: [tag.attach({ by: "read" })],
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
        },
    },
    (method) => ({ create: method.create({ permission: "read" }) }),
);

/** Remarks on any object that takes them, readable by whoever reads it. */
const remark = defineObject(
    {
        name: "remark",
        plural: "remarks",
        title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
        scope: space,
        fields: { text: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "remark") },
        },
        traits: [nested({ in: "any", add: "remark" })],
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
        /** Count the remarks on a parent, checked as on a new remark there. */
        count: method.query({
            title: t`Count`,
            permission: "read",
            target: "scope",
            input: schema.object({ parent: ParentInput }),
            output: schema.object({ count: schema.int() }),
        }),
    }),
);

/** Markers that protect any hosting object from deletion. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
        scope: space,
        fields: {},
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "mark") },
        },
        traits: [nested({ in: "any", delete: "restrict", add: "mark" })],
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
    }),
);

/** Articles taking remarks. */
const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            remarkCount: field.rollup("count", "remarks"),
        },
        attachments: [remark.attach({ by: "write" })],
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
    }),
);

/** Photos their owner remarks on and marks by reading them. */
const photo = defineObject(
    {
        name: "photo",
        plural: "photos",
        title: t`${plural(argument("count"), { one: "photo", other: "photos" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            remarkCount: field.rollup("count", "remarks"),
        },
        attachments: [remark.attach({ by: "read" }), marker.attach({ by: "read" })],
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
        },
    },
    (method) => ({
        create: method.create({ permission: "read" }),
        delete: method.delete({ permission: "read" }),
    }),
);

/** Tasks taking no remarks. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
        },
    },
    (method) => ({ create: method.create({ permission: "read" }) }),
);

/** A reader's private mark, one per object, as a favorite. */
const mark = defineObject(
    {
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
        scope: space,
        fields: { reader: field.reference(principal.user).caller() },
        constraints: {
            reader: {
                kind: "unique",
                on: ["parent", "reader"],
            },
        },
        access: {
            permissions: {
                read: intersection(relation("reader"), through("parent", "favorite")),
                write: intersection(relation("reader"), through("parent", "favorite")),
            },
        },
        traits: [nested({ in: "any", add: "favorite" })],
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
    }),
);

/** Boards shared with viewers who may mark them as a favorite. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        attachments: [mark.attach({ by: "read" })],
        access: {
            relations: { viewer: { subjects: [user] } },
            permissions: {
                read: union(relation("owner"), relation("viewer")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        delete: method.delete({ permission: "manage" }),
    }),
);

test("map attached types", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve photos alone over a database with their remarks and markers
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { photo, remark, marker }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([photo]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: photo.package },
    });

    // map the remarks and markers whose permissions read through their photo
    expect(
        [remark, marker].map(
            (type) => store.authorizer.schema.mapping(type.typeReference)?.table === type.table,
        ),
    ).toEqual([true, true]);
});

test("attach and count remarks", async () => {
    const { storage, store, context, call, host, as } = await serveObjects({
        remark,
        marker,
        article,
        photo,
        task: task,
    });

    // remark on alice's article and photo, and count the remarks on each
    const draft = await call(article, "create", {});
    const snapshot = await call(photo, "create", {});
    const task1 = await call(task, "create", {});
    await call(remark, "create", { ...host(article, draft.id), text: "Tighten the intro" });
    await call(remark, "create", { ...host(article, draft.id), text: "Cite the source" });
    const caption = await call(remark, "create", { ...host(photo, snapshot.id), text: "Crop" });
    const counts = async () => [
        (await call(article, "get", { id: draft.id })).remarkCount,
        (await call(photo, "get", { id: snapshot.id })).remarkCount,
    ];
    expect(await counts()).toEqual([2, 1]);

    // refuse invalid, missing and unreadable hosts
    const missing = `article-01996ab0-0000-7000-8000-00000000a007`;
    expect(
        await refusal(call(remark, "create", { ...host(task, task1.id), text: "Nope" })),
    ).toEqual([
        "BAD_REQUEST",
        "PARENT_TYPE_INVALID",
        "parent task is invalid: cannot have 'remarks'",
    ]);
    expect(
        await refusal(call(remark, "create", { ...host(article, missing), text: "Nope" })),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `article '${missing}' not found`]);
    as(users.bob);
    expect(
        await refusal(call(remark, "create", { ...host(article, draft.id), text: "Nope" })),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `article '${draft.id}' not found`]);
    as(users.alice);

    // refuse a host whose installation starts as unavailable
    const starting = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-00000000a008");
    const sketch = { type: "sketch", id: "sketch-01996ab0-0000-7000-8000-00000000a009" };
    store.setPending(new Map([[starting, article.package.id]]));
    expect(
        await refusal(
            call(remark, "create", {
                parent: { ...host(article, draft.id).parent, ...sketch },
                text: "Wait",
            }),
        ),
    ).toEqual([
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        `server '${article.package.id}' is unavailable: the store does not serve its sketch until '${starting}' start`,
    ]);
    store.setPending(new Map());

    // include each article's remarks, and only those, sharing identifiers with no photo
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: {
                    queries: {
                        articles: article.query({ with: { remarks: {} } }),
                    },
                },
            }),
            revision: FOLLOWER_REVISION,
        },
        context(),
    );
    const read = await pages.next();
    if (read.done === true) {
        throw new TypeError("the sync stream ended before its first page");
    }
    expect(
        read.value.changes
            .filter((change) => change.table === "destack__object__remark")
            .map((change) => schema.string().parse(change.row["text"]))
            .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["Cite the source", "Tighten the intro"]);

    // delete the article's remarks with it, leaving the marked photo with its remark
    const marked = await call(marker, "create", host(photo, snapshot.id));
    await call(article, "delete", { id: draft.id });
    expect(await refusal(call(photo, "delete", { id: snapshot.id }))).toEqual([
        "PRECONDITION_FAILED",
        "REFERENCE_BLOCKED",
        "cannot change the record: the change would leave a reference to a missing record",
    ]);
    const remaining = await storage.database
        .select({ id: remark.table.id })
        .from(remark.table)
        .orderBy(asc(remark.table.id));
    expect(remaining.map((row) => row.id)).toEqual([caption.id]);
    expect((await call(photo, "get", { id: snapshot.id })).remarkCount).toBe(1);

    // delete the photo with its remark once unpinned
    await call(marker, "delete", { id: marked.id });
    await call(photo, "delete", { id: snapshot.id });
    expect([
        await storage.database
            .select()
            .from(photo.table)
            .where(eq(photo.table.id, schema.identifier("photo").parse(snapshot.id))),
        await storage.database.select().from(remark.table),
    ]).toEqual([[], []]);
});

test("attach across packages", async () => {
    const { storage, environment, store, call, host } = await serveObjects({
        poster,
        tag,
        installation,
    });

    // write alice's poster, and an installation of the tags' package beside another package's
    const drawn = await call(poster, "create", {});
    const scope = space.reference(Scope.universe.id, spaceId);
    const own = await InstallationId.of(scope, "tags", environment.crypto);
    const other = await InstallationId.of(scope, "other", environment.crypto);
    const at = environment.clock.now();
    const rows = [
        { id: own, name: "tags", packageId: TAGS.id },
        { id: other, name: "other", packageId: OTHER_PACKAGE },
    ].map((installed) =>
        Table.complete(installation.table, {
            ...installed,
            scope: spaceId,
            createdAt: at,
            updatedAt: at,
            createdBy: Subject.object(spacePrincipal(spaceId)),
            updatedBy: Subject.object(spacePrincipal(spaceId)),
        }),
    );
    await storage.database.transaction(
        async (transaction) =>
            await transaction
                .insert(installation.table)
                .values(
                    rows.map((each) =>
                        Table.completeRow(
                            installation.table,
                            Table.values(installation.table, each),
                        ),
                    ),
                ),
    );

    // tag as each installation, which reads no poster, closing its servers after
    const tagAs = async (id: Identifier<"installation">) => {
        await using served = TestObjectStore.serve(store);

        return await served
            .as(principal.installation.reference(spaceId, id))
            .call(tag.call("create", { spaceId, ...host(poster, drawn.id), text: "Featured" }));
    };
    const tagged = await tagAs(own);
    expect([tagged.text, await refusal(tagAs(other))]).toEqual([
        "Featured",
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `poster '${drawn.id}' not found`],
    ]);
});

/** Slips on a folder, written by whoever writes the folder. */
const slip = defineObject(
    {
        name: "slip",
        plural: "slips",
        title: t`${plural(argument("count"), { one: "slip", other: "slips" })}`,
        scope: space,
        fields: { text: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: "any", add: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Folders their owner reads and writes, taking slips. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        attachments: [slip.attach({ by: "write" })],
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create({ permission: "read" }) }),
);

test("write an attached object under a grant on its parent", async () => {
    const { storage, environment, store, call, host } = await serveObjects({ folder, slip });

    // write alice's folder and a slip on it
    const created = await call(folder, "create", {});
    const written = await call(slip, "create", { ...host(folder, created.id), text: "Draft" });

    // grant an app the folders alone, acting for alice
    const app = principal.installation.reference(spaceId, `installation-${Uuid.v7(environment)}`);
    const access = new TestAccess(storage.database, environment);
    await access.approve(app);
    const granted = await access.replicateGrant(
        principal.user.reference("universe", users.alice),
        app,
        [folder.permission("read"), folder.permission("write")].map((each) => ({
            permission: each,
            scope: spaceId,
        })),
    );
    const context = userContext(users.alice, spaceId, {
        environment,
        actors: [app],
        grants: [granted],
    });

    // expect the app to write the slip through its folder
    const updated = await request(
        store,
        slip,
        "update",
        spaceId,
        { requestId: RequestId.create(environment), id: written.id, text: "Final" },
        context,
    );
    expect(updated.text).toBe("Final");
});

test("keep marks private", async () => {
    const { call, host, as } = await serveObjects({ mark, board, relationship });

    // let the owner and a viewer each mark the board, once
    const plans = await call(board, "create", {});
    const shared = await call(relationship, "create", {
        object: board.reference(spaceId, plans.id),
        relation: "viewer",
        subject: principal.user.reference("universe", users.bob),
    });
    const mine = await call(mark, "create", host(board, plans.id));
    expect(await refusal(call(mark, "create", host(board, plans.id)))).toEqual([
        "CONFLICT",
        "OBJECT_EXISTS",
        "'mark' with the same 'parent and reader' already exists",
    ]);
    as(users.bob);
    const theirs = await call(mark, "create", host(board, plans.id));

    // show each reader only their mark, and refuse one to a reader of nothing
    const listed = async () => (await call(mark, "list", {})).items.map((item) => item.id);
    expect(await listed()).toEqual([theirs.id]);
    as(users.alice);
    expect(await listed()).toEqual([mine.id]);
    as(users.carol);
    expect(await refusal(call(mark, "create", host(board, plans.id)))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `board '${plans.id}' not found`,
    ]);

    // hide a mark from a reader who lost the board, and delete the marks with the board
    as(users.alice);
    await call(relationship, "delete", { id: shared.id });
    as(users.bob);
    expect(await listed()).toEqual([]);
    as(users.alice);
    await call(board, "delete", { id: plans.id });
    expect(await listed()).toEqual([]);
});

test("authorize on the parent", async () => {
    const counted = remark.implement({
        methods: {
            count: async (call) => ({
                count: (
                    await call
                        .read(remark)
                        .findMany({ where: { parent: { id: call.input.parent.id } } })
                ).length,
            }),
        },
    });
    const { call, host, as } = await serveObjects({ remark: counted, article });

    // count the remarks on alice's article as alice, and refuse bob, who reads no article
    const draft = await call(article, "create", {});
    await call(counted, "create", { ...host(article, draft.id), text: "Tighten the intro" });
    const mine = await call(counted, "count", host(article, draft.id));
    as(users.bob);
    // compare the refusal without its message, which names an unused identifier (see authorizeScoped)
    const theirs = (await refusal(call(counted, "count", host(article, draft.id)))).slice(0, 2);
    expect([mine, theirs]).toEqual([{ count: 1 }, ["FORBIDDEN", "PERMISSION_DENIED"]]);
});

/** Serve object types over a new database to one user at a time. */
async function serveObjects(objects: Readonly<Record<string, ObjectType>>) {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store the objects and their requests in one database
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: objects, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // decide every call as the current user
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf(Object.values(objects)),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: present(Object.values(objects)[0], "a served object type").package,
        },
    });
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const sign = (caller: Identifier<"user">) =>
        userContext(caller, spaceId, { environment: world, signal: controller.signal });
    let context = sign(users.alice);

    return {
        environment: world,
        storage,
        store,
        /** Read the current caller's request context. */
        context: () => context,
        call: <Object extends ObjectType, Name extends CallableName<Object>>(
            object: Object,
            name: Name,
            input: NoInfer<RequestInput<Object, Name>>,
        ) =>
            request(
                store,
                object,
                name,
                spaceId,
                { requestId: RequestId.create(world), ...input },
                context,
            ),
        host: (object: ObjectType, id: string) => ({
            parent: { packageId: object.policy.definition.packageId, type: object.name, id },
        }),
        as: (caller: Identifier<"user">) => {
            context = sign(caller);
        },
    };
}

/** Tasks, each extending at most one object of any type, or none. */
const extendingTask = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            status: field.enum({ open: { title: t`Open` }, done: { title: t`Done` } }),
        },
        access: {
            permissions: {
                read: union(through("parent", "read"), through("scope", "read")),
                write: union(through("parent", "write"), through("scope", "write")),
            },
        },
        traits: [nested({ in: "any", once: true, optional: true, add: "write" })],
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
    }),
);

/** Emails, which can be tasks. */
const email = defineObject(
    {
        name: "email",
        plural: "emails",
        title: t`${plural(argument("count"), { one: "email", other: "emails" })}`,
        scope: [principal.space],
        fields: { subject: field.string(schema.string().min(1)) },
        attachments: [extendingTask.extend({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        delete: method.delete(),
    }),
);

/** Notes, which can be tasks too. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { text: field.string(schema.string().min(1)) },
        attachments: [extendingTask.extend({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** Emails and notes that can be tasks, beside the platform's own types. */
const mailPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), extendingTask, email, note],
});

/** The identifier and the shown field of an included object, without its record columns. */
const Picked = schema
    .looseObject({
        id: schema.string(),
        title: schema.string().exactOptional(),
        subject: schema.string().exactOptional(),
        text: schema.string().exactOptional(),
    })
    .transform(({ id, title, subject, text }) => ({
        id,
        ...(title === undefined ? {} : { title }),
        ...(subject === undefined ? {} : { subject }),
        ...(text === undefined ? {} : { text }),
    }));

/** Open alice's space with the mail package, and a client and request maker for it. */
async function open() {
    const objects = await TestObjectStore.open({
        packages: [mailPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const mail = objects.as(users.alice).client(mailPackage);
    const input = () => ({
        scope: objects.scope,
    });

    return {
        objects,
        mail,
        request: input,
        [Symbol.asyncDispose]: () => objects[Symbol.asyncDispose](),
    };
}

test("extend an email with a task", async () => {
    // make an email a task, then try to make it a task again
    await using store = await open();
    const { mail, request: input } = store;
    const invoice = await mail.email.create({ ...input(), subject: "Invoice" });
    const pay = await mail.task.create({
        ...input(),
        ...parent(email, invoice.id),
        title: "Pay",
        status: "open",
    });
    const again = await refusal(
        mail.task.create({
            ...input(),
            ...parent(email, invoice.id),
            title: "Pay twice",
            status: "open",
        }),
    );

    // read the email with its task, then delete the email
    const read = await mail.email.findMany({ scope: store.objects.scope, with: { task: true } });
    await mail.email.delete({ ...input(), id: invoice.id });
    const left = await mail.task.findMany({ scope: store.objects.scope });

    expect({
        task: Picked.parse(read.find((item) => item["id"] === invoice.id)?.["task"]),
        again,
        left: left.length,
    }).toEqual({
        task: { id: pay.id, title: "Pay" },
        again: ["CONFLICT", "OBJECT_EXISTS", "'task' with the same 'parent' already exists"],
        left: 0,
    });
});

test("read extended objects", async () => {
    // make an email and a note tasks, and keep a third task on its own
    await using store = await open();
    const { mail, request: input } = store;
    const invoice = await mail.email.create({ ...input(), subject: "Invoice" });
    const idea = await mail.note.create({ ...input(), text: "Idea" });
    const pay = await mail.task.create({
        ...input(),
        ...parent(email, invoice.id),
        title: "Pay",
        status: "open",
    });
    const draft = await mail.task.create({
        ...input(),
        ...parent(note, idea.id),
        title: "Draft",
        status: "done",
    });
    const call = await mail.task.create({ ...input(), title: "Call", status: "open" });

    // read every task with its object
    const read = await mail.task.findMany({ scope: store.objects.scope, with: { parent: true } });
    const parentOf = (id: string) =>
        Picked.nullable().parse(read.find((item) => item["id"] === id)?.["parent"]);

    expect([parentOf(pay.id), parentOf(draft.id), parentOf(call.id)]).toEqual([
        { id: invoice.id, subject: "Invoice" },
        { id: idea.id, text: "Idea" },
        null,
    ]);
});

test("find emails that are tasks", async () => {
    // make one email an open task, another a done one, and leave a third alone
    await using store = await open();
    const { mail, request: input } = store;
    const subjects = ["Invoice", "Receipt", "Newsletter"];
    const [invoice, receipt] = await Promise.all(
        subjects.map((subject) => mail.email.create({ ...input(), subject })),
    );
    for (const [each, status] of [
        [invoice, "open"],
        [receipt, "done"],
    ] as const) {
        await mail.task.create({
            ...input(),
            ...parent(email, each?.id ?? ""),
            title: "Do",
            status,
        });
    }

    // list the emails whose task is open
    const tasked = await mail.email.findMany({
        scope: store.objects.scope,
        where: { task: { status: "open" } },
    });

    expect(tasked.map((item) => item.subject)).toEqual(["Invoice"]);
});

test("refuse invalid extensions", () => {
    expect(
        [() => extendingTask.attach({ by: "write" }), () => tagging.extend({ by: "write" })].map(
            (declare) => {
                try {
                    declare();

                    return "declared";
                } catch (error) {
                    return String(error);
                }
            },
        ),
    ).toEqual([
        "TypeError: object 'task' is once per parent: extend with it",
        "TypeError: object 'tagging' is not once per parent: attach it",
    ]);
});

test("derive announce for an attachment", () => {
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [authored({ by: "write" })],
    });
    const bulletin = defineObject({
        name: "bulletin",
        plural: "bulletins",
        title: t`${plural(argument("count"), { one: "bulletin", other: "bulletins" })}`,
        scope: [principal.space],
        fields: { body: field.string().labeled(t.context("label")`body`) },
        access: { permissions: { read: through("parent", "read") } },
        on: [{ trait: "authored", by: "read" }],
        traits: [nested({ in: "any", add: "announce" })],
    });
    const [composed] = ObjectType.compose([memo, bulletin]);
    const { permissions } = present(composed, "the composed memo").policy.definition;

    // expect create at write and announce at read
    expect([permissions["create"], permissions["announce"]]).toEqual([
        { kind: "permission", name: "write" },
        union(
            permission("read"),
            subjectSet(
                installedPackage,
                bulletin.policy.definition.packageId,
                "installation",
                "row",
            ),
        ),
    ]);
});

/** Define a tracked type, silent or not. */
function sheetOf(name: string, isSilent: boolean) {
    return defineObject({
        name,
        plural: `${name}s`,
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [tracked({ by: "write", isSilent })],
    });
}

test("skip a host with an excluded option", () => {
    // attach a footnote to a tracked type, a silent one, and one it lists itself
    const [heard, silent, listed] = [
        sheetOf("heard", false),
        sheetOf("silent", true),
        sheetOf("listed", true),
    ];
    const footnote = defineObject({
        name: "footnote",
        plural: "footnotes",
        title: t`${plural(argument("count"), { one: "footnote", other: "footnotes" })}`,
        scope: [principal.space],
        fields: { body: field.string().labeled(t.context("label")`body`) },
        access: { permissions: { read: through("parent", "read") } },
        on: [
            { trait: "tracked", by: "read", except: "isSilent" },
            { object: heard, by: "read" },
            { object: listed, by: "read" },
        ],
        traits: [nested({ in: "any", add: "read" })],
    });

    // expect it on the first and the last
    const composed = ObjectType.compose([heard, silent, listed, footnote]);
    expect(composed.map((type) => type.attachments.map(({ object }) => object.name))).toEqual([
        ["footnote"],
        [],
        ["footnote"],
        [],
    ]);

    // expect each of them to delete it once, although two entries match the first
    const { table } = footnote;
    const hosts = [heard, silent, listed, footnote].map((type) =>
        Table.dependents(type.table, [table]).filter((dependent) => dependent.from() === table),
    );
    expect(hosts.map((dependents) => dependents.length)).toEqual([1, 0, 1, 0]);
});

test("share what a host derives across compositions and implementations", () => {
    // compose one implemented memo for two stores
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: [principal.space],
            fields: { title: field.string().labeled(t.context("label")`title`) },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create() }),
    );
    const compose = () => {
        const implemented = memo.implement({ methods: { create: (_call, next) => next() } });
        const [composed] = ObjectType.compose([implemented, relationship.implement({})]);

        return present(composed, "the composed memo");
    };
    const [first, second] = [compose(), compose()];

    // share the policy and procedures, each keeping its own handler
    expect({
        isPolicyShared: first.policy === second.policy,
        isProcedureShared: first.procedure("create") === second.procedure("create"),
        isHandlerOwn: first.method("create") !== second.method("create"),
        phases: [memo.phases, first.phases, second.phases],
        attachments: first.attachments.map(({ object }) => object === relationship),
    }).toEqual({
        isPolicyShared: true,
        isProcedureShared: true,
        isHandlerOwn: true,
        phases: [{}, { create: ["handle"] }, { create: ["handle"] }],
        attachments: [true],
    });
});

test("offer share and invite on a shareable host", () => {
    // compose a shareable memo with the types that attach to it by its trait
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [shareable({})],
    });
    const [composed] = ObjectType.compose([memo, relationship, invitation]);
    const host = present(composed, "the composed memo");

    // expect each to take the memos as its object, and the memo's own permissions unchanged
    expect({
        attachments: host.attachments.map(({ object, input, by }) => [object.name, input, by]),
        actions: host
            .attachers()
            .map(({ name, title, inputs }) => [
                name,
                title,
                inputs.filter((input) => input.presence === "required").map((input) => input.name),
            ]),
        permissions: host.policy.definition.permissions,
    }).toEqual({
        attachments: [
            ["relationship", "object", "share"],
            ["invitation", "object", "share"],
        ],
        actions: [
            ["memo.relationship.create", t.context("action")`Share`, ["memos", "subject"]],
            ["memo.relationship.unshare", t.context("action")`Unshare`, ["memos", "subject"]],
            ["memo.invitation.create", t.context("action")`Invite`, ["memos", "subject"]],
        ],
        permissions: memo.policy.definition.permissions,
    });
});

test("refuse an attachment deriving a standard permission", () => {
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
        traits: [authored({ by: "write" })],
    });
    const bulletin = defineObject({
        name: "bulletin",
        plural: "bulletins",
        title: t`${plural(argument("count"), { one: "bulletin", other: "bulletins" })}`,
        scope: [principal.space],
        fields: { body: field.string().labeled(t.context("label")`body`) },
        access: { permissions: { read: through("parent", "read") } },
        on: [{ trait: "authored", by: "read" }],
        traits: [nested({ in: "any", add: "create" })],
    });

    // refuse deriving create
    expect(() => ObjectType.compose([memo, bulletin]).map((each) => each.policy)).toThrow(
        "object memo must declare permission 'create' to take 'bulletins'",
    );
});

/** Point at an object of a type as a parent. */
function parent(type: ObjectType, id: string) {
    return { parent: { packageId: type.policy.definition.packageId, type: type.name, id } };
}
