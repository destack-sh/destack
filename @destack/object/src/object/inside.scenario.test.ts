import { accessRelationship, anyone, principal, Role, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { and, eq, Expression } from "@destack/db";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, type JsonObject, present, schema } from "@destack/schema";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { expect, refusal, test, vi } from "@destack/test";
import {
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    file,
    link,
    ListPage,
    nested,
    type ObjectType,
    presence,
    cover,
    reaction,
    RICH_TEXT,
    searchable,
    shareable,
    tag,
    tagging,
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
            canvasCount: field.rollup("count", "canvases"),
        },
        attachments: [
            comment.attach({ by: "comment" }),
            link.attach({ by: "write" }),
            presence.attach({ by: "read" }),
            cover.attach({ by: "write" }),
            tag.attach({ by: "write" }),
            tagging.attach({ by: "write" }),
            file.attach({ by: "write" }),
        ],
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
                .reference(canvas, { delete: "cascade", history: true })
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

/** The identity of another package. */
const STENCILS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-000000000077",
    name: "@example/stencils",
    version: "2026.9.0",
});

/** A shape that another package draws on a canvas. */
const stencil = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`Shape`,
        scope: [principal.space],
        access: {
            permissions: { read: through("canvas", "read"), write: through("canvas", "write") },
        },
        fields: {
            canvas: field
                .reference(canvas, { delete: "cascade", history: true })
                .local()
                .labeled(t.context("label")`canvas`),
            title: field.string().labeled(t.context("label")`title`),
        },
        traits: [authored({ by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
    { package: STENCILS },
);

/** Another package, whose shapes are on the canvases too. */
const stencilPackage = definePackage(
    { ...testIdentity, objects: [stencil] },
    { package: STENCILS },
);

/** Open alice's space with two objects of each type, one of each open and one private. */
async function openInside() {
    // serve the space, then bind dave to view and carol to edit all of it
    const objects = await TestObjectStore.open({
        packages: [insidePackage, stencilPackage],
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
        alice: { page: 4, canvas: 2, shape: 2, comment: 6, link: 2, revision: 18 },
        // the private page and canvas shared with bob, with what is in them
        bob: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 8 },
        // the open ones, by the space's roles
        carol: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 8 },
        dave: { page: 2, canvas: 1, shape: 1, comment: 3, link: 1, revision: 8 },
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
        { page, canvas, comment, reaction },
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

test("comment on the shapes of a canvas", async () => {
    // draw another shape on the open canvas
    const { objects, scope, open, secret } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const other = await alice.shape.create({
        scope,
        canvas: { id: canvas.identifier(open.canvas.id) },
        title: "other",
    });
    const drawn = shape.reference(scope, other.id);
    const start = async (selected: readonly ObjectReference[]) =>
        await alice.comment.create({
            scope,
            parent: open.canvas,
            body: [{ text: "Move these" }],
            selection: { kind: "objects", objects: selected },
        });

    // comment on both shapes, then on objects the canvas lacks
    const { id } = await start([open.shape, drawn]);
    const refused = {
        elsewhere: await refusal(start([open.shape, secret.shape])),
        page: await refusal(start([open.page])),
        scope: await refusal(
            start([{ ...open.shape, scope: "space-01996ab0-0000-7000-8000-000000000009" }]),
        ),
    };

    // delete a shape, which the thread still selects
    await alice.shape.delete({ scope, id: other.id });
    const { selection } = await alice.comment.get({ scope, id });

    const host = `canvas '${open.canvas.id}'`;
    expect({ selection, refused }).toEqual({
        selection: { kind: "objects", objects: [open.shape, drawn] },
        refused: {
            elsewhere: [
                "BAD_REQUEST",
                "SELECTION_INVALID",
                `selection of 'shape' is invalid: unknown to ${host}`,
            ],
            page: [
                "BAD_REQUEST",
                "SELECTION_INVALID",
                `selection of 'page' is invalid: unknown to ${host}`,
            ],
            scope: [
                "BAD_REQUEST",
                "SELECTION_INVALID",
                `selection of 'shape' is invalid: unknown to ${host}`,
            ],
        },
    });
});

test("comment on shapes of two packages", async () => {
    // draw a shape of each package on one canvas
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const { id: drawn } = await objects
        .as(users.alice)
        .client(stencilPackage)
        .shape.create({
            scope,
            canvas: { id: canvas.identifier(open.canvas.id) },
            title: "stencil",
        });

    // comment on both
    const selected = [open.shape, stencil.reference(scope, drawn)];
    const { id } = await alice.comment.create({
        scope,
        parent: open.canvas,
        body: [{ text: "Move these" }],
        selection: { kind: "objects", objects: selected },
    });

    expect((await alice.comment.get({ scope, id })).selection).toEqual({
        kind: "objects",
        objects: selected,
    });
});

test("comment on a point of a canvas", async () => {
    // comment on a point of the open canvas, then of a page
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const start = async (parent: ObjectReference) =>
        await alice.comment.create({
            scope,
            parent,
            body: [{ text: "Draw the plan here" }],
            selection: { kind: "point", x: -40, y: 120.5 },
        });
    const { id } = await start(open.canvas);
    const refused = await refusal(start(open.page));

    // delete a shape, which leaves the point
    await alice.shape.delete({ scope, id: open.shape.id });
    const { selection } = await alice.comment.get({ scope, id });

    expect({ selection, refused }).toEqual({
        selection: { kind: "point", x: -40, y: 120.5 },
        refused: [
            "BAD_REQUEST",
            "SELECTION_INVALID",
            `selection of a point is invalid: page '${open.page.id}' has no objects`,
        ],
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

/** A day in milliseconds. */
const DAY = 86_400_000;

/** The most objects of a type to query. */
const MAX_OBJECTS = 4;

/** A page of a list, by its identifiers. */
const LISTED = ListPage.schema(schema.looseObject({ id: schema.string() }));

/** The inputs of the queries about a scope, for a person and a page. */
const SCOPE_INPUTS: Readonly<
    Record<string, (subject: Subject, object: ObjectReference) => JsonObject>
> = {
    "call.series": () => ({
        fold: "count",
        group: ["target"],
        from: 0,
        before: Number.MAX_SAFE_INTEGER,
    }),
    "relationship.check": (subject, object) => ({ subject, permission: "read", object }),
    "relationship.checkLookup": (_subject, object) => ({ object }),
    "relationship.lookup": ({ packageId, type }, object) => ({
        object,
        permission: "read",
        type: { packageId, type },
    }),
};

/** One answer of a query, absent when refused. */
interface Reply {
    /** The type and the query, such as page.get. */
    readonly name: string;
    /** The answer as JSON. */
    readonly answer: string | undefined;
}

/** Send every query of every type as a person, for a page and some objects of each type. */
async function queryAll(
    objects: TestObjectStore,
    user: Identifier<"user">,
    at: ObjectReference,
    ids: ReadonlyMap<string, readonly string[]>,
): Promise<readonly Reply[]> {
    // write the inputs of each query beside the identifier
    const from = objects.environment.clock.now() - DAY;
    const inputs: Readonly<Record<string, JsonObject>> = {
        contains: { field: "body", elements: [{ run: "a", offset: 0 }] },
        series: { measure: "canvasCount", from, before: from + 2 * DAY, step: DAY },
    };
    const types: readonly ObjectType[] = Object.values(insidePackage.objects);
    const queries = types.flatMap((type) =>
        Object.entries(type.methods)
            .filter(([, method]) => !method.mutates)
            .flatMap(([method, { kind, target }]) => {
                // ask a list once
                const name = `${type.name}.${method}`;
                const query = (input: JsonObject) => ({ type, method, name, input });
                if (kind === "list") {
                    return [query({})];
                }
                // ask about the page
                else if (target === "scope") {
                    const build = present(SCOPE_INPUTS[name], `the input of '${name}'`);

                    return [query(build(person(user), at))];
                }
                // ask about each object
                else {
                    const targets = type.name === page.name ? [at.id] : (ids.get(type.name) ?? []);

                    return targets.map((id) => query({ id, ...inputs[kind] }));
                }
            }),
    );

    return await Promise.all(
        queries.map(async ({ type, method, name, input }) => {
            const { environment } = objects;
            const sent = type.callFrom(method, input, objects.scope, environment);
            const query = sent.kind === "query" ? sent.call : undefined;
            const answer = await objects
                .as(user)
                .call(present(query, `the query '${name}'`))
                .then(
                    (value) => JSON.stringify(value),
                    () => undefined,
                );

            return { name, answer };
        }),
    );
}

/** List the names of some replies once. */
function namesOf(replies: readonly Reply[]): readonly string[] {
    return [...new Set(replies.map(({ name }) => name))];
}

test("answer every query as if a private page did not exist", async () => {
    // write a page with every kind of content
    const { objects, scope, open } = await openInside();
    await using _objects = objects;
    const alice = objects.as(users.alice).client(insidePackage);
    const files = new ObjectFileClient({
        url: TEST_ORIGIN,
        fetch: objects.as(users.alice).endpoint(insidePackage).fetch,
        environment: objects.environment,
    });
    const fill = async (
        at: ObjectReference,
        access: "open" | "private",
        reader: Identifier<"user">,
    ) => {
        // write what is in it, and a canvas on the open page
        const named = await alice.tag.create({ scope, name: access, parent: at });
        await alice.tagging.create({ scope, parent: at, tag: { id: named.id } });
        const said = await alice.comment.create({ scope, parent: at, body: [{ text: access }] });
        const parent = comment.reference(scope, said.id);
        await alice.reaction.create({ scope, parent, emoji: "👍" });
        const picture = { name: "page.webp", type: "image/webp" };
        const light = await files.upload(new Blob([access]), picture).done;
        await alice.cover.create({ scope, parent: at, light, dark: light });
        await alice.file.create({ scope, parent: at, name: access, content: light });
        await alice.receipt.create({ scope, object: at });
        await alice.presence.create({ scope, parent: at, status: "viewing" });
        await alice.canvas.create({ scope, title: access, page: { id: open.page.id }, access });

        // share it, and ask for it
        const given = { object: at, role: Role.VIEWER };
        await alice.relationship.create({ ...given, subject: person(reader) });
        await alice.invitation.create({ ...given, subject: person(users.ivan) });
        const judy = objects.as(users.judy).client(insidePackage);
        await judy.accessRequest.create({ scope, ...given });
    };
    await fill(open.page, "open", users.heidi);

    // find the newest objects of each type as the owner
    const find = async () =>
        new Map(
            (await queryAll(objects, users.alice, open.page, new Map()))
                .filter(({ name, answer }) => name.endsWith(".list") && answer !== undefined)
                .map(({ name, answer }) => [
                    name.replace(".list", ""),
                    LISTED.parse(JSON.parse(answer ?? ""))
                        .items.map(({ id }) => id)
                        .toSorted()
                        .toReversed(),
                ]),
        );
    const known = await find();
    const newest = new Map([...known].map(([type, ids]) => [type, ids.slice(0, 1)]));

    // ask as a viewer, a guest, a visitor and the owner
    const people = { dave: users.dave, heidi: users.heidi, frank: users.frank, alice: users.alice };
    const ask = async (at: ObjectReference, ids: ReadonlyMap<string, readonly string[]>) => ({
        dave: await queryAll(objects, people.dave, at, ids),
        heidi: await queryAll(objects, people.heidi, at, ids),
        frank: await queryAll(objects, people.frank, at, ids),
        alice: await queryAll(objects, people.alice, at, ids),
    });
    const before = await ask(open.page, newest);

    // write a private page with the same content
    const { id } = await alice.page.create({ scope, title: "private", access: "private" });
    const hidden = page.reference(scope, id);
    await fill(hidden, "private", users.grace);
    await alice.link.create({ scope, parent: open.page, target: hidden });
    await alice.link.create({ scope, parent: hidden, target: open.page });
    const after = await ask(open.page, newest);

    // ask about it directly
    const fresh = new Map(
        [...(await find())].map(([type, ids]) => [
            type,
            ids.filter((each) => known.get(type)?.includes(each) !== true).slice(0, MAX_OBJECTS),
        ]),
    );
    const direct = await ask(hidden, fresh);
    const see = (who: keyof typeof people) => ({
        changed: namesOf(
            after[who].filter(({ answer }, index) => answer !== before[who][index]?.answer),
        ),
        answered: direct[who]
            .filter(({ name, answer }) => !name.endsWith(".list") && answer !== undefined)
            .map(({ name, answer }) => `${name} ${answer}`),
    });

    // expect nothing new but for the owner, whose names show what the queries reach
    const nothing = {
        changed: [],
        answered: [
            'relationship.check {"isAllowed":false}',
            'relationship.checkLookup {"isAllowed":false}',
        ],
    };
    expect({ dave: see("dave"), heidi: see("heidi"), frank: see("frank") }).toEqual({
        dave: nothing,
        heidi: nothing,
        frank: nothing,
    });
    expect(see("alice").changed).toEqual([
        "call.list",
        "call.series",
        "relationship.list",
        "invitation.list",
        "access-request.list",
        "revision.list",
        "tag.list",
        "tagging.list",
        "receipt.list",
        "cover.list",
        "comment.list",
        "reaction.list",
        "file.list",
        "presence.list",
        "link.list",
        "text-chunk.list",
        "page.get",
        "page.list",
        "page.series",
        "canvas.list",
    ]);
});
