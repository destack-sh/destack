import { accessRelationship, anyone, principal, Role, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { and, eq, Expression } from "@destack/db";
import { t } from "@destack/locale";
import { Identifier, schema } from "@destack/schema";
import { type ObjectReference, Scope } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import {
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    link,
    ListPage,
    nested,
    reaction,
    RICH_TEXT,
    searchable,
    shareable,
} from "../index.ts";
import { role } from "../access/index.ts";
import { ObjectFileClient } from "../file/index.ts";
import objectPackage from "../package.ts";
import { settleControl, TEST_ORIGIN, TestObjectStore, testIdentity } from "../test/index.ts";
import { VISITOR_ROLE } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** A page of text, its sub-pages nested in it. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`Page`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            body: field.text(RICH_TEXT).labeled(t.context("label")`body`),
        },
        attachments: [comment.attach({ by: "comment" }), link.attach({ by: "write" })],
        traits: [
            nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
            authored({ by: "write" }),
            searchable({ text: ["title", "body"] }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create({ permission: "write" }), update: method.update() }),
);

/** A canvas of shapes, which may belong to a page. */
const canvas = defineObject(
    {
        name: "canvas",
        plural: "canvases",
        title: t`Canvas`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            page: field
                .reference(page, { delete: "cascade" })
                .local()
                .optional()
                .labeled(t.context("label")`page`),
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [authored({ by: "write" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "write" }), update: method.update() }),
);

/** A shape on a canvas, which it refers to rather than nests in. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`Shape`,
        scope: [principal.space],
        access: {
            permissions: {
                read: through("canvas", "read"),
                write: through("canvas", "write"),
                comment: through("canvas", "comment"),
            },
        },
        fields: {
            canvas: field
                .reference(canvas, { delete: "cascade" })
                .local()
                .labeled(t.context("label")`canvas`),
            title: field.string().labeled(t.context("label")`title`),
            image: field
                .file()
                .optional()
                .labeled(t.context("label")`image`),
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [authored({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** The types of the test beside the platform's own. */
const insidePackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), page, canvas, shape],
});

/** Open alice's space with two objects of each type, one of each open and one private. */
async function openInside() {
    // serve the space, then bind dave to view and carol to edit all of it
    const objects = await TestObjectStore.open({
        packages: [insidePackage],
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const share = async (object: ObjectReference, given: { readonly id: string }, user: string) =>
        await alice.relationship.create({
            object,
            role: role.reference(scope, given.id),
            subject: principal.user.reference(Scope.universe.id, user),
        });
    const access = new TestAccess(objects.database, objects.environment);
    const bind = async (given: { readonly id: Identifier<"role"> }, user: string) =>
        await access.relate({
            id: Identifier.create("relationship", objects.environment),
            object: principal.space.reference(Scope.universe.id, scope),
            role: given.id,
            subject: principal.user.reference(Scope.universe.id, user),
            createdAt: 0,
            expiresAt: null,
        });
    await bind(Role.VIEWER, users.dave);
    await bind(Role.EDITOR, users.carol);

    // let anyone see the space, which makes nobody a member
    const opened = principal.space.reference(Scope.universe.id, scope);
    await access.replicateRole(opened, VISITOR_ROLE, anyone.reference("*", "*"), 0);

    // write a page, its sub-page, a canvas and its shape, each with a comment
    const write = async (kind: "open" | "private") => {
        const body = [{ text: kind }];
        const top = await alice.page.create({ scope, title: kind, body, access: kind });
        const at = page.reference(scope, top.id);
        const sub = await alice.page.create({ scope, parent: at, title: kind, body });
        const board = await alice.canvas.create({ scope, title: kind, access: kind });
        const drawn = await alice.shape.create({
            scope,
            canvas: { id: board.id },
            title: kind,
        });
        const parents = {
            page: at,
            subPage: page.reference(scope, sub.id),
            shape: shape.reference(scope, drawn.id),
        };
        for (const parent of Object.values(parents)) {
            await alice.comment.create({ scope, parent, body });
        }
        await alice.link.create({ scope, parent: at, target: parents.shape });

        return { ...parents, canvas: canvas.reference(scope, board.id) };
    };
    const open = await write("open");
    const secret = await write("private");

    // share the private page and canvas with bob alone
    await share(secret.page, Role.VIEWER, users.bob);
    await share(secret.canvas, Role.VIEWER, users.bob);

    return { objects, scope, open, secret };
}

/** Write the refusal of a person opening a page they cannot read, which says that it exists. */
function unreadable(user: string, scope: string, id: string): string[] {
    return [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'page.read' is forbidden: user 'universe/${user}' cannot read page '${scope}/${id}'`,
    ];
}

/** Write the refusal of a person counting a space's calls. */
function uncounted(user: string, scope: string): string[] {
    return [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'call.list' is forbidden: user 'universe/${user}' cannot list calls in '${scope}'`,
    ];
}

/** Expect a refusal of something the caller cannot see. */
function missing(what: string): readonly string[] {
    return ["NOT_FOUND", "OBJECT_NOT_FOUND", `${what} not found`];
}

test("take a space's roles only through what an object is in", async () => {
    // count the rows each person lists of each type
    const { objects, scope } = await openInside();
    await using _objects = objects;
    const count = async (user: keyof typeof users) => {
        const client = objects.as(users[user]).client(insidePackage);
        const given = { scope };
        const rows = {
            page: client.page.findMany(given),
            canvas: client.canvas.findMany(given),
            shape: client.shape.findMany(given),
            comment: client.comment.findMany(given),
            link: client.link.findMany(given),
            revision: client.revision.findMany(given),
        };

        return {
            page: (await rows.page).length,
            canvas: (await rows.canvas).length,
            shape: (await rows.shape).length,
            comment: (await rows.comment).length,
            link: (await rows.link).length,
            revision: (await rows.revision).length,
        };
    };

    expect({
        alice: await count("alice"),
        bob: await count("bob"),
        carol: await count("carol"),
        dave: await count("dave"),
    }).toEqual({
        // everything, as its owner
        alice: { page: 4, canvas: 2, shape: 2, comment: 6, link: 2, revision: 16 },
        // the private page and canvas shared with bob, with what is in them
        bob: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 9 },
        // the open ones, by the space's roles
        carol: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 7 },
        dave: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 7 },
    });
});

test("refuse a space's editor what is in a private object", async () => {
    // change and comment on what is in the open page and canvas, then in the private ones
    const { objects, scope, open, secret } = await openInside();
    await using _objects = objects;
    const carol = objects.as(users.carol).client(insidePackage);
    const body = [{ text: "carol" }];
    const attempt = async ({ page: at, subPage, shape: drawn, canvas: board }: typeof open) => ({
        get: await refusal(carol.page.get({ scope, id: subPage.id })),
        rename: await refusal(carol.page.update({ scope, id: subPage.id, title: "carol" })),
        nest: await refusal(carol.page.create({ scope, parent: at, title: "carol", body })),
        draw: await refusal(
            carol.shape.create({ scope, canvas: { id: board.id }, title: "carol" }),
        ),
        move: await refusal(carol.shape.update({ scope, id: drawn.id, title: "carol" })),
        comment: await refusal(carol.comment.create({ scope, parent: drawn, body })),
        link: await refusal(carol.link.create({ scope, parent: subPage, target: drawn })),
    });

    // expect the private ones to look missing, but a page opened by its identifier to exist
    const done = "done";
    expect({ open: await attempt(open), secret: await attempt(secret) }).toEqual({
        open: {
            get: done,
            rename: done,
            nest: done,
            draw: done,
            move: done,
            comment: done,
            link: done,
        },
        secret: {
            get: unreadable(users.carol, scope, secret.subPage.id),
            rename: missing(`page '${secret.subPage.id}'`),
            nest: missing(`page '${secret.page.id}'`),
            draw: missing("shape"),
            move: missing(`shape '${secret.shape.id}'`),
            comment: missing(`shape '${secret.shape.id}'`),
            link: missing(`page '${secret.subPage.id}'`),
        },
    });
});

test("end an owner's access to their pages with their role on the space", async () => {
    // give everyone signed in a role on the universe, as the platform does
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const grants = new TestAccess(objects.database, objects.environment);
    const signedIn = principal.user.reference("*", "*");
    await grants.replicateRole(
        Scope.universe,
        {
            name: "signed-in",
            description: "Read the roles",
            permissions: [role.permission("read")],
        },
        signedIn,
    );

    // create an open, a nested and a private page as carol, an editor of the space
    const alice = objects.as(users.alice).client(insidePackage);
    const carol = objects.as(users.carol).client(insidePackage);
    const body = [{ text: "carol" }];
    const own = {
        open: await carol.page.create({ scope, title: "open", body }),
        nested: await carol.page.create({ scope, parent: open.page, title: "nested", body }),
        secret: await carol.page.create({ scope, title: "private", body, access: "private" }),
    };
    const access = async (client: typeof carol) => {
        const listed = new Set((await client.page.findMany({ scope })).map(({ id }) => id));
        const attempts = Object.entries(own).map(async ([name, { id }]) => {
            const read = await refusal(client.page.get({ scope, id }));
            const write = await refusal(client.page.update({ scope, id, title: "changed" }));

            return [name, [read === "done", write === "done", listed.has(id)]] as const;
        });

        return Object.fromEntries(await Promise.all(attempts));
    };

    // take her role on the space, then give her one that names no page
    const before = await access(carol);
    const bound = and(
        eq(accessRelationship.objectId, scope),
        eq(accessRelationship.subjectId, users.carol),
    );
    const bindings = await objects.database.select().from(accessRelationship).where(bound);
    await objects.database.transaction(
        async (transaction) => await transaction.delete(accessRelationship).where(bound),
    );
    const without = { carol: await access(carol), alice: await access(alice) };
    const drawing = await alice.role.create({
        scope,
        name: "Drawing",
        permissions: [shape.permission("read")],
    });
    await objects.database.transaction(
        async (transaction) =>
            await transaction
                .insert(accessRelationship)
                .values(bindings.map((row) => ({ ...row, roleId: drawing.id }))),
    );

    const narrow = await access(carol);

    // take it too, and make her a member of a group that may view the space, then not
    await objects.database.transaction(
        async (transaction) => await transaction.delete(accessRelationship).where(bound),
    );
    const group = principal.group.reference(scope, Identifier.create("group", objects.environment));
    const subject = principal.user.reference(Scope.universe.id, users.carol);
    await grants.relate({
        id: Identifier.create("relationship", objects.environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.VIEWER.id,
        subject: { ...group, relation: "member" },
        createdAt: 0,
        expiresAt: null,
    });
    await grants.replicateRelationship(group, "member", subject);
    const grouped = await access(carol);
    await objects.database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.objectId, group.id)),
    );

    const left = await access(carol);

    // let anyone view the space
    await grants.relate({
        id: Identifier.create("relationship", objects.environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.VIEWER.id,
        subject: anyone.reference("*", "*"),
        createdAt: 0,
        expiresAt: null,
    });

    // expect her to have them while she has any role there, and the space's owner always, and to
    //  read the open ones like anyone once the space is public
    const read = [true, false, true];
    const whole = {
        open: [true, true, true],
        nested: [true, true, true],
        secret: [true, true, true],
    };
    const none = {
        open: [false, false, false],
        nested: [false, false, false],
        secret: [false, false, false],
    };
    expect({ before, without, narrow, grouped, left, open: await access(carol) }).toEqual({
        before: whole,
        without: { carol: none, alice: whole },
        narrow: whole,
        grouped: whole,
        left: none,
        open: { open: read, nested: read, secret: [false, false, false] },
    });
});

/** Refer to a person. */
function person(user: string) {
    return principal.user.reference(Scope.universe.id, user);
}

test("end a member's shares with their role on the space, and a guest's never", async () => {
    // share a private page with carol, an editor of the space, and with bob, who has no role
    const { objects, scope, secret } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const carol = objects.as(users.carol).client(insidePackage);
    const bob = objects.as(users.bob).client(insidePackage);
    const given = { object: secret.page, role: Role.EDITOR };
    await alice.relationship.create({ ...given, subject: person(users.carol) });
    const search = async (user: Identifier<"user">) => {
        const caller = userContext(user, scope, { environment: objects.environment }).access();
        const { hits } = await objects.store.search(caller, scope, "private", { limit: 10 });

        return hits.length;
    };
    const reads = async (client: typeof carol, user: Identifier<"user">) => ({
        search: await search(user),
        get: (await refusal(client.page.get({ scope, id: secret.page.id }))) === "done",
        list: (await client.page.findMany({ scope })).some(({ id }) => id === secret.page.id),
        nested: (await refusal(client.page.get({ scope, id: secret.subPage.id }))) === "done",
        comments: (await client.comment.findMany({ scope, where: { parent: secret.page } })).length,
    });
    const every = async () => ({
        bob: await reads(bob, users.bob),
        carol: await reads(carol, users.carol),
    });
    await settleControl(objects.store);
    const before = await every();

    // take carol's role on the space, then share the page with her again as with anyone outside
    await objects.database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(
                    and(
                        eq(accessRelationship.objectId, scope),
                        eq(accessRelationship.subjectId, users.carol),
                    ),
                ),
    );
    const without = await every();
    await alice.relationship.touch({ ...given, subject: person(users.carol) });

    const whole = { search: 2, get: true, list: true, nested: true, comments: 1 };
    const guest = { ...whole, search: 4 };
    const none = { search: 0, get: false, list: false, nested: false, comments: 0 };
    expect({ before, without, again: await every() }).toEqual({
        before: { bob: guest, carol: whole },
        without: { bob: guest, carol: none },
        again: { bob: guest, carol: whole },
    });
});

test("take what is in an object along when it becomes private", async () => {
    // read as dave what the open page has, then make it private
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const dave = objects.as(users.dave).client(insidePackage);
    const see = async () => ({
        pages: (await dave.page.findMany({ scope })).map(({ title }) => title),
        comments: (await dave.comment.findMany({ scope })).map(({ parent }) => parent.type),
    });
    const before = await see();
    await alice.page.update({ scope, id: open.page.id, access: "private" });
    const during = await see();
    await alice.page.update({ scope, id: open.page.id, access: "open" });

    expect({ before, during, after: await see() }).toEqual({
        before: { pages: ["open", "open"], comments: ["page", "page", "shape"] },
        during: { pages: [], comments: ["shape"] },
        after: { pages: ["open", "open"], comments: ["page", "page", "shape"] },
    });
});

test("drop what is in a private object from a device", async () => {
    // copy the open page with its comments to dave's device
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const device = await objects.replicate(
        { page, comment, reaction },
        { scope, caller: principal.user.reference(Scope.universe.id, users.dave) },
    );
    const pages = device.page.findMany({});
    const comments = device.comment.findMany({});
    pages.subscribe();
    comments.subscribe();
    const see = async () => ({
        pages: (await device.$database.select().from(page.table)).length,
        comments: (await device.$database.select().from(comment.table)).length,
    });
    await vi.waitFor(async () => expect(await see()).toEqual({ pages: 2, comments: 3 }));

    // make the page private, which leaves the shape's comment alone
    const alice = objects.as(users.alice).client(insidePackage);
    await alice.page.update({ scope, id: open.page.id, access: "private" });
    await vi.waitFor(async () => expect(await see()).toEqual({ pages: 0, comments: 1 }));
});

test("search only what a person may read", async () => {
    // find the open and the private pages by a word of their text, as each person
    const { objects, scope } = await openInside();
    await using _objects = objects;
    await settleControl(objects.store);
    const search = async (user: keyof typeof users, text: string) => {
        const caller = userContext(users[user], scope, {
            environment: objects.environment,
        }).access();
        const { hits } = await objects.store.search(caller, scope, text, { limit: 10 });

        return hits.length;
    };

    expect({
        alice: [await search("alice", "open"), await search("alice", "private")],
        bob: [await search("bob", "open"), await search("bob", "private")],
        dave: [await search("dave", "open"), await search("dave", "private")],
    }).toEqual({ alice: [4, 4], bob: [0, 4], dave: [4, 0] });
});

test("count only what a person may read", async () => {
    // count each person's comments whole, by the type of their parent, and by page
    const { objects, scope } = await openInside();
    await using _objects = objects;
    const count = async (user: keyof typeof users) => {
        const client = objects.as(users[user]).client(insidePackage);
        const values = { comments: { function: "count" } } as const;
        const [whole] = await client.comment.aggregate({ scope, values });
        const groups = await client.comment.aggregate({ scope, values, groupBy: ["parentType"] });

        // list them two at a time until no cursor is left
        const pages: number[] = [];
        let cursor: string | null = null;
        do {
            const after = cursor === null ? {} : { cursor };
            const listed = await objects
                .as(users[user])
                .call(comment.call("list", { scope, limit: 2, ...after }));
            const found = ListPage.schema(schema.unknown()).parse(listed);
            pages.push(found.items.length);
            cursor = found.cursor;
        } while (cursor !== null);

        return {
            whole: whole?.values.comments,
            groups: groups.map(({ group, values: found }) => [group.parentType, found.comments]),
            pages,
        };
    };

    expect({
        alice: await count("alice"),
        carol: await count("carol"),
        dave: await count("dave"),
    }).toEqual({
        alice: {
            whole: 6,
            groups: [
                ["page", 4],
                ["shape", 2],
            ],
            pages: [2, 2, 2],
        },
        carol: {
            whole: 3,
            groups: [
                ["page", 2],
                ["shape", 1],
            ],
            pages: [2, 1],
        },
        dave: {
            whole: 3,
            groups: [
                ["page", 2],
                ["shape", 1],
            ],
            pages: [2, 1],
        },
    });
});

test("hide a private page that an open one links to and mentions", async () => {
    // link and mention the private page from the open one
    const { objects, scope, open, secret } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    await alice.link.create({ scope, parent: open.page, target: secret.page });
    await alice.comment.create({
        scope,
        parent: open.page,
        body: [{ text: "see " }, { node: { type: "mention", value: secret.page } }],
    });

    // read as each person the links of the open page and what the page it leads to tells
    const see = async (user: keyof typeof users) => {
        const client = objects.as(users[user]).client(insidePackage);
        const links = await client.link.findMany({
            scope,
            where: { parent: { id: open.page.id } },
        });
        const comments = await client.comment.findMany({
            scope,
            where: { parent: { id: open.page.id } },
        });

        return {
            links: links.map(({ target }) => target.type),
            page: await refusal(client.page.get({ scope, id: secret.page.id })),
            isTold: JSON.stringify([links, comments]).includes('"private"'),
        };
    };

    expect({ alice: await see("alice"), dave: await see("dave") }).toEqual({
        alice: { links: ["shape", "page"], page: "done", isTold: false },
        dave: {
            links: ["shape"],
            page: unreadable(users.dave, scope, secret.page.id),
            isTold: false,
        },
    });
});

test("read related objects only as a person may", async () => {
    // give the open page an open canvas and a private one
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    for (const kind of ["open", "private"] as const) {
        const on = { page: { id: open.page.id } };
        await alice.canvas.create({ scope, title: `${kind} plan`, access: kind, ...on });
    }

    // read the page with its canvases, by their count and by whether one has a title
    const see = async (user: keyof typeof users) => {
        const client = objects.as(users[user]).client(insidePackage);
        const where = { id: open.page.id };
        const [found] = await client.page.findMany({
            scope,
            where,
            with: { canvases: { orderBy: { title: "asc" } } },
            extras: { size: Expression.rollup("count", "canvases") },
        });
        const matched = await client.page.findMany({
            scope,
            where: { ...where, canvases: { title: "private plan" } },
        });

        return {
            canvases: found?.canvases.map(({ title }) => title),
            size: found?.size,
            matched: matched.length,
        };
    };

    expect({ alice: await see("alice"), dave: await see("dave") }).toEqual({
        alice: { canvases: ["open plan", "private plan"], size: 2, matched: 1 },
        dave: { canvases: ["open plan"], size: 1, matched: 0 },
    });
});

test("open files only of what a person may read", async () => {
    // put an image on the shape of each canvas
    const { objects, scope, open, secret } = await openInside();
    await using _objects = objects;
    const files = (user: keyof typeof users) =>
        new ObjectFileClient({
            url: TEST_ORIGIN,
            fetch: objects.as(users[user]).endpoint(insidePackage).fetch,
            environment: objects.environment,
        });
    const input = { name: "plan.png", type: "image/png" };
    const image = await files("alice").upload(new Blob(["image"]), input).done;
    const alice = objects.as(users.alice).client(insidePackage);
    for (const { shape: drawn } of [open, secret]) {
        await alice.shape.update({ scope, id: drawn.id, image });
    }

    // read each whole at its address
    const text = async (user: keyof typeof users, object: ObjectReference) =>
        await new Response(await files(user).open(object, "image")).text();
    const read = async (user: keyof typeof users) => ({
        open: await refusal(text(user, open.shape)),
        secret: await refusal(text(user, secret.shape)),
    });

    expect({ bob: await read("bob"), dave: await read("dave") }).toEqual({
        bob: { open: missing(`shape '${open.shape.id}'`), secret: "done" },
        dave: { open: "done", secret: missing(`shape '${secret.shape.id}'`) },
    });
});

test("list and count a space's calls only as its owner", async () => {
    // read the calls that wrote the space's pages, one by one and as a series by target
    const { objects, scope } = await openInside();
    await using _objects = objects;
    const read = async (user: keyof typeof users) => {
        const client = objects.as(users[user]).client(insidePackage);
        const where = { method: "page.create" };
        const calls = await client.call.findMany({ scope, where });
        const range = { from: 0, before: Number.MAX_SAFE_INTEGER };
        const counted = client.call.series({
            scope,
            where,
            fold: "count",
            group: ["target"],
            ...range,
        });

        return {
            calls: calls.length,
            series: await refusal(counted),
        };
    };

    // expect calls for the owner, and a refused series for the others
    expect({
        alice: await read("alice"),
        bob: await read("bob"),
        carol: await read("carol"),
        dave: await read("dave"),
    }).toEqual({
        alice: { calls: 4, series: "done" },
        bob: { calls: 0, series: uncounted(users.bob, scope) },
        carol: { calls: 0, series: uncounted(users.carol, scope) },
        dave: { calls: 0, series: uncounted(users.dave, scope) },
    });
});
