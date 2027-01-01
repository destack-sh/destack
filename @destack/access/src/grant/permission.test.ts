import { expect, test } from "@destack/test";
import { defineTable, text, type Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { AuthorizationEnvironment } from "../authorizer/authorization.ts";
import { PackageId } from "@destack/package";
import { type ObjectReference, Scope } from "@destack/sync";
import {
    grantersOf,
    none,
    permission,
    Policy,
    principal,
    relation,
    through,
    union,
    AccessContext,
    Caller,
    type AccessPermission,
    GrantPermission,
    AuthorizationDetail,
    type PermissionReference,
    ANY_SCOPE,
    type TableMapping,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { WILDCARD } from "../declare/grant.ts";
import { PRESENT } from "../declare/permission.ts";
import { accessTables } from "../replica/replica.ts";
import { module1, module2, space } from "../test/fixture.ts";
import { TestAccess } from "../test/access.ts";
import { isListed, listRows } from "../test/listing.ts";
import { openTables } from "../test/database.ts";

/** Give everything of a test package in a space. */
const everything = (number: 1 | 2): GrantPermission => ({
    permission: { packageId: (number === 1 ? module1 : module2).package.id },
    scope: "space-1",
});

/** List the rights on what refers to a package's objects. */
const referring = (packageId: string) =>
    ["invitation", "relationship", "star"].flatMap((type) =>
        ["list", "read"].map((name) => `${type}.${name} of ${packageId}`),
    );

/** Pages their owners read and write. */
const page = new Policy(module1.package, {
    name: "page",
    relations: { owner: { subjects: [principal.user] } },
    permissions: { read: relation("owner"), write: relation("owner") },
    reserved: ["read", "write"],
});

/** Sheets their owners read. */
const sheet = new Policy(module1.package, {
    name: "sheet",
    relations: { owner: { subjects: [principal.user] } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
});

/** Pieces of a page's or a sheet's text, read through their parent. */
const piece = new Policy(module1.package, {
    name: "piece",
    relations: { parent: { subjects: [page, sheet], grantedBy: null } },
    permissions: { read: through("parent", "read") },
});

/** Notes in any scope on a page in another, read through the page or by their editors. */
const note = new Policy(module1.package, {
    name: "note",
    relations: {
        page: { subjects: [page], grantedBy: null },
        editor: { subjects: [principal.user] },
    },
    permissions: { read: union(through("page", "read"), relation("editor")) },
});

/** Comments on a note, read through the note. */
const comment = new Policy(module1.package, {
    name: "comment",
    relations: { note: { subjects: [note], grantedBy: null } },
    permissions: { read: through("note", "read") },
});

/** Profiles in the universe, read by their owner. */
const profile = new Policy(module1.package, {
    name: "profile",
    relations: { owner: { subjects: [principal.user] } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
});

/** People: global scopes in the universe, read by their owner in their own scope. */
const person = new Policy(module1.package, {
    name: "person",
    relations: { owner: { subjects: [principal.user] } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
    scope: true,
    isGlobal: true,
});

/** Memos with an app attribute. */
const memo = new Policy(module1.package, {
    name: "memo",
    relations: { owner: { subjects: [principal.user] } },
    attributes: { app: "string" },
    permissions: { read: relation("owner") },
    reserved: ["read"],
});

/** Memos with an app attribute. */
const memoTable = defineTable("example_memo", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    owner: text("owner").notNull(),
    app: text("app").notNull(),
});

/** Pages, sheets, profiles and people, told apart by the table each lives in. */
const pageTable = ownedTable("example_page");

/** Sheets. */
const sheetTable = ownedTable("example_sheet");

/** Profiles. */
const profileTable = ownedTable("example_profile");

/** People. */
const personTable = ownedTable("example_person");

/** Pieces that store their parent's type in columns. */
const pieceTable = defineTable("example_piece", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    parentId: text("parent_id").notNull(),
    parentPackageId: text("parent_package_id").notNull(),
    parentType: text("parent_type").notNull(),
});

/** Notes that refer to their page in any scope. */
const noteTable = defineTable("example_note", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    pageId: text("page_id").notNull(),
});

/** Comments that refer to their note in their own scope. */
const commentTable = defineTable("example_comment", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    noteId: text("note_id").notNull(),
});

/** Define a table of owned objects: their identifier, scope and owner. */
function ownedTable(name: string) {
    return defineTable(name, {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        owner: text("owner").notNull(),
    });
}

/** Map a type onto its table, with an owner in the universe. */
function ownerMapping(policy: Policy, table: Table): TableMapping {
    return {
        policy,
        table,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { owner: { column: "owner", scope: "universe" } },
    };
}

/** Map each type onto its table. */
const mappings: TableMapping[] = [
    ownerMapping(page, pageTable),
    ownerMapping(sheet, sheetTable),
    {
        policy: piece,
        table: pieceTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {
            parent: {
                column: "parentId",
                subject: { packageId: "parentPackageId", type: "parentType", scope: "scope" },
            },
        },
    },
];

/** Grant one of alice's tokens one permission, on one object or in a whole scope. */
async function restricted(
    database: DatabaseConnection,
    environment: AuthorizationEnvironment,
    token: string,
    source: PermissionReference,
    entry: { readonly scope?: string; readonly objectId?: string },
): Promise<AccessContext> {
    return delegated(database, environment, token, [{ permission: source, ...entry }]);
}

/** Act as alice through a token she granted some grant permissions. */
async function delegated(
    database: DatabaseConnection,
    environment: AuthorizationEnvironment,
    token: string,
    gives: readonly GrantPermission[],
): Promise<AccessContext> {
    // store alice's grant to the token
    const alice = principal.user.reference("universe", "alice");
    const client = principal.client.reference(Scope.universe.id, token);
    const granted = await new TestAccess(database, environment).replicateGrant(
        alice,
        client,
        gives,
    );

    return {
        subject: alice,
        groups: [],
        actors: [client],
        attributes: {},
        now: 1000,
        grants: [granted.id],
        permissions: granted.permissions,
        contacts: [],
        linkSecrets: [],
    };
}

test("allow derived permissions", async () => {
    const { environment, database, access } = await openTables([
        pageTable,
        sheetTable,
        pieceTable,
        ...accessTables,
    ]);
    const authorizer = new Authorizer([page, sheet, piece], mappings);
    await access.replicateScope(space.reference(Scope.universe.id, "personal"), space);

    // insert two pages and a sheet of alice's, with one piece of text each
    await database.insert(pageTable).values([
        { id: "one", scope: "personal", owner: "alice" },
        { id: "two", scope: "personal", owner: "alice" },
    ]);
    await database.insert(sheetTable).values({ id: "grid", scope: "personal", owner: "alice" });
    await database.insert(pieceTable).values(
        [
            { id: "first", parentId: "one", parentType: "page" },
            { id: "second", parentId: "two", parentType: "page" },
            { id: "cell", parentId: "grid", parentType: "sheet" },
        ].map((row) => ({ ...row, scope: "personal", parentPackageId: module1.package.id })),
    );

    // grant alice's token one permission, on one object or in a whole scope
    const read = page.permission("read");
    const everyPage = await restricted(database, environment, "client-1", read, {
        scope: "personal",
    });
    const onePage = await restricted(database, environment, "client-2", read, {
        scope: "personal",
        objectId: "one",
    });
    const writing = await restricted(database, environment, "client-3", page.permission("write"), {
        scope: "personal",
    });
    const elsewhere = await restricted(database, environment, "client-4", read, { scope: "other" });

    // grant another token the wildcard of the scope
    const wildcard = await delegated(database, environment, "client-5", [
        { permission: WILDCARD, scope: "personal" },
    ]);
    expect(await decided(database, authorizer, wildcard, "piece")).toEqual({
        listed: ["cell", "first", "second"],
        permitted: ["cell", "first", "second"],
        checked: ["cell", "first", "second"],
    });
    expect(await decided(database, authorizer, wildcard, "page")).toEqual({
        listed: ["one", "two"],
        permitted: ["one", "two"],
        checked: ["one", "two"],
    });

    // allow pieces and page text as the pages' reading is allowed, by writing too, and never a sheet's
    const contexts = [everyPage, onePage, writing, elsewhere];
    expect(
        await Promise.all(
            contexts.map((context) => decided(database, authorizer, context, "piece")),
        ),
    ).toEqual([
        {
            listed: ["first", "second"],
            permitted: ["first", "second"],
            checked: ["first", "second"],
        },
        { listed: ["first"], permitted: ["first"], checked: ["first"] },
        {
            listed: ["first", "second"],
            permitted: ["first", "second"],
            checked: ["first", "second"],
        },
        { listed: [], permitted: [], checked: [] },
    ]);
    expect(
        await Promise.all(
            contexts.map((context) => decided(database, authorizer, context, "page")),
        ),
    ).toEqual([
        { listed: ["one", "two"], permitted: ["one", "two"], checked: ["one", "two"] },
        { listed: ["one"], permitted: ["one"], checked: ["one"] },
        { listed: ["one", "two"], permitted: ["one", "two"], checked: ["one", "two"] },
        { listed: [], permitted: [], checked: [] },
    ]);
});

test("allow through other scopes", async () => {
    const { environment, database, access } = await openTables([
        pageTable,
        noteTable,
        commentTable,
        ...accessTables,
    ]);
    await access.replicateScope(space.reference(Scope.universe.id, "personal"), space);
    await access.replicateScope(space.reference(Scope.universe.id, "shared"), space);
    const authorizer = new Authorizer(
        [page, note, comment],
        [
            ownerMapping(page, pageTable),
            {
                policy: note,
                table: noteTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { page: { column: "pageId", scope: ANY_SCOPE } },
            },
            {
                policy: comment,
                table: commentTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { note: { column: "noteId" } },
            },
        ],
    );

    // insert two of alice's pages in her scope, and a note on each in a shared one
    await database.insert(pageTable).values([
        { id: "one", scope: "personal", owner: "alice" },
        { id: "two", scope: "personal", owner: "alice" },
    ]);
    await database.insert(noteTable).values([
        { id: "on-one", scope: "shared", pageId: "one" },
        { id: "on-two", scope: "shared", pageId: "two" },
    ]);
    await database.insert(commentTable).values([
        { id: "reply-one", scope: "shared", noteId: "on-one" },
        { id: "reply-two", scope: "shared", noteId: "on-two" },
    ]);

    // grant reading page one by its identifier alone, and once within its scope
    const read = page.permission("read");
    const anywhere = await restricted(database, environment, "client-1", read, { objectId: "one" });
    const scoped = await restricted(database, environment, "client-2", read, {
        scope: "personal",
        objectId: "one",
    });

    // allow the note on page one and its comment under the grant anywhere, none where a scope is unprovable
    const snapshot = database.snapshot();
    const allowed = async (context: AccessContext) => {
        const resolved = await authorizer.resolve(snapshot, "shared", context);
        const targets = [
            ...["on-one", "on-two"].map((id) => note.reference("shared", id)),
            ...["reply-one", "reply-two"].map((id) => comment.reference("shared", id)),
        ];
        const checked: string[] = [];
        for (const target of targets) {
            const reading = { packageId: target.packageId, type: target.type, name: "read" };
            if ((await authorizer.check(snapshot, reading, target, resolved)).isAllowed) {
                checked.push(target.id);
            }
        }

        return checked;
    };
    expect([await allowed(anywhere), await allowed(scoped)]).toEqual([["on-one", "reply-one"], []]);
});

test("cap permissions by grant", async () => {
    const tables = [pageTable, profileTable, personTable, ...accessTables];
    const { database, access } = await openTables(tables);
    await access.replicateScope(space.reference(Scope.universe.id, "personal"), space);
    const authorizer = new Authorizer(
        [page, profile, person],
        [
            ownerMapping(page, pageTable),
            ownerMapping(profile, profileTable),
            ownerMapping(person, personTable),
        ],
    );

    // insert a page of alice's, her profile in the universe, and her and bob's people, global scopes
    const universe = Scope.universe.id;
    await database.insert(pageTable).values({ id: "one", scope: "personal", owner: "alice" });
    await database.insert(profileTable).values({ id: "alice", scope: universe, owner: "alice" });
    await database.insert(personTable).values([
        { id: "alice", scope: universe, owner: "alice" },
        { id: "bob", scope: universe, owner: "bob" },
    ]);
    for (const id of ["alice", "bob"]) {
        await access.replicateScope(person.reference(universe, id), person);
    }

    // grant alice's token reading her pages and, in every scope, reading people
    const alice = principal.user.reference(universe, "alice");
    const client = principal.client.reference(universe, "client-1");
    const gives = [
        { permission: page.permission("read"), scope: "personal" },
        { permission: person.permission("read") },
    ];
    const granted = await access.replicateGrant(alice, client, gives);
    const context: AccessContext = {
        subject: alice,
        groups: [],
        actors: [client],
        attributes: {},
        now: 1000,
        grants: [granted.id],
        permissions: granted.permissions,
        contacts: [],
        linkSecrets: [],
    };

    // check in the governing scope and list in the containing one
    const snapshot = database.snapshot();
    const decide = async (
        asked: PermissionReference,
        target: ObjectReference,
        table: typeof pageTable,
    ) => {
        const governing = await authorizer.resolve(
            snapshot,
            authorizer.chain.governingScope(target),
            context,
        );
        const containing = await authorizer.resolve(snapshot, target.scope, context);
        const checked = await authorizer.check(snapshot, asked, target, governing);
        const listed = (
            await listRows(authorizer, database.snapshot(), asked, containing, table)
        ).map((row) => ({ id: row["id"] }));

        return [checked.isAllowed, listed.map((row) => row.id)];
    };
    const outcomes = [
        await decide(page.permission("write"), page.reference("personal", "one"), pageTable),
        await decide(
            profile.permission("read"),
            profile.reference(universe, "alice"),
            profileTable,
        ),
        await decide(person.permission("read"), person.reference(universe, "alice"), personTable),
        await decide(person.permission("read"), person.reference(universe, "bob"), personTable),
    ];

    // refuse what the grant omits, even in the universe, and allow the granted person alice owns alone
    expect(outcomes).toEqual([
        [false, []],
        [false, []],
        [true, ["alice"]],
        [false, ["alice"]],
    ]);
});

test("limit a person to listed permissions", async () => {
    const tables = [pageTable, sheetTable, pieceTable, ...accessTables];
    const { database, access } = await openTables(tables);
    const authorizer = new Authorizer([page, sheet, piece], mappings);
    await access.replicateScope(space.reference(Scope.universe.id, "personal"), space);

    // insert two pages of alice's and one of bob's, with one piece of text each
    const pages = [
        { id: "one", owner: "alice" },
        { id: "two", owner: "alice" },
        { id: "three", owner: "bob" },
    ];
    await database.insert(pageTable).values(pages.map((row) => ({ ...row, scope: "personal" })));
    await database.insert(pieceTable).values(
        pages.map(({ id }) => ({
            id: `text-${id}`,
            scope: "personal",
            parentId: id,
            parentType: "page",
            parentPackageId: module1.package.id,
        })),
    );

    // limit alice to one page of hers, bob's page, and two texts, until 2000
    const listed = [
        { permission: page.permission("read"), scope: "personal", objectId: "one", until: 2000 },
        { permission: page.permission("read"), scope: "personal", objectId: "three", until: 2000 },
        {
            permission: piece.permission("read"),
            scope: "personal",
            objectId: "text-two",
            until: 2000,
        },
        {
            permission: piece.permission("read"),
            scope: "personal",
            objectId: "text-three",
            until: 2000,
        },
    ];
    const limited = (now: number) =>
        AccessContext.of(
            { ...Caller.of(principal.user.reference("universe", "alice")), permissions: listed },
            now,
        );

    // allow the text of a page she reads by herself, and nothing of bob's
    expect([
        await decided(database, authorizer, limited(1000), "page"),
        await decided(database, authorizer, limited(1000), "piece"),
        await decided(database, authorizer, limited(2000), "page"),
    ]).toEqual([
        { listed: ["one"], permitted: ["one"], checked: ["one"] },
        {
            listed: ["text-one", "text-two"],
            permitted: ["text-one", "text-two"],
            checked: ["text-one", "text-two"],
        },
        { listed: [], permitted: [], checked: [] },
    ]);
});

/** Decide a derived permission per row: listed, listed one row at a time, and checked. */
async function decided(
    database: DatabaseConnection,
    authorizer: Authorizer,
    context: AccessContext,
    type: "piece" | "page",
) {
    // read the rows and resolve the caller
    const [policy, table, derived] =
        type === "piece"
            ? [piece, pieceTable, piece.permission("read")]
            : [page, pageTable, page.permission("read")];
    const snapshot = database.snapshot();
    const access = await authorizer.resolve(snapshot, "personal", context);
    const column = table.id;
    const ids = (await database.select({ id: column }).from(table).orderBy(column)).map(
        (row) => row.id,
    );

    // decide each way
    const listed = await listRows(authorizer, snapshot, derived, access, table);
    const permitted: string[] = [];
    const checked: string[] = [];
    for (const id of ids) {
        const target = policy.reference("personal", id);
        if (await isListed(authorizer, snapshot, derived, access, table, id)) {
            permitted.push(id);
        }
        if ((await authorizer.check(snapshot, derived, target, access)).isAllowed) {
            checked.push(id);
        }
    }

    return { listed: listed.map((row) => row["id"]), permitted, checked };
}

test("include wider permissions", () => {
    // give reading every page of a scope, and writing one page each use approved
    const read = page.permission("read");
    const write = page.permission("write");
    const given: GrantPermission[] = [
        { permission: read, scope: "personal" },
        { permission: write, scope: "personal", objectId: "one", mode: "approval" },
    ];

    // want narrower, equal, wider and differently approved permissions
    const onePage = { permission: read, scope: "personal", objectId: "one" };
    const everyScope = { permission: read };
    const writeAtOnce = { permission: write, scope: "personal", objectId: "one" };
    const writeApproved = {
        permission: write,
        scope: "personal",
        objectId: "one",
        mode: "approval" as const,
    };

    // expect a narrower or equal selection included, a wider one or one used at once missing, and only those merged
    expect({
        narrower: GrantPermission.includes(given, [onePage]),
        approved: GrantPermission.includes(given, [writeApproved]),
        wider: GrantPermission.includes(given, [everyScope]),
        atOnce: GrantPermission.includes(given, [writeAtOnce]),
        merged: GrantPermission.merge(given, [onePage, everyScope, writeApproved, writeAtOnce]),
    }).toEqual({
        narrower: true,
        approved: true,
        wider: false,
        atOnce: false,
        merged: [...given, everyScope, writeAtOnce],
    });
});

test("intersect and bound grants", () => {
    const pageType = { packageId: module1.package.id, type: "page" };
    const read = { permission: { ...pageType, name: "read" }, scope: "space-1" };
    const write = { permission: { ...pageType, name: "write" }, scope: "space-1" };
    const one: GrantPermission[] = [{ ...read, objectId: "page-1" }, write];
    const every: GrantPermission[] = [read];
    const strong = { level: 3, authenticatedAt: 1000 };
    const weak = { level: 1, authenticatedAt: 2000 };

    expect([
        GrantPermission.intersect(one, every),
        GrantPermission.intersect(undefined, every),
        GrantPermission.intersect(undefined, undefined),
        GrantPermission.intersect([write], [{ ...write, scope: "space-2" }]),
        GrantPermission.intersect([{ ...read, method: "get" }], [{ ...read, method: "list" }]),
        GrantPermission.intersect([{ ...read, method: "get" }], every),
        GrantPermission.intersect([{ ...read, assurance: strong }], [{ ...read, assurance: weak }]),
        GrantPermission.intersect([{ ...read, assurance: strong }], every),
    ]).toEqual([
        [{ ...read, objectId: "page-1" }],
        every,
        undefined,
        [],
        [],
        [{ ...read, method: "get" }],
        // keep the weaker sign-in of both links, and none when one link has none
        [{ ...read, assurance: { level: 1, authenticatedAt: 1000 } }],
        [read],
    ]);

    // narrow a grant within a bound
    expect([
        GrantPermission.within([{ ...read, objectId: "page-1" }, write], [read]),
        GrantPermission.within([read], []),
        GrantPermission.within([{ ...read, assurance: strong }], [read]),
        GrantPermission.within([read], [{ ...read, assurance: weak }]),
        GrantPermission.within([read], [{ ...read, mode: "approval" }]),
    ]).toEqual([
        [{ ...read, objectId: "page-1" }],
        [],
        // keep the entry's own sign-in, which the bound neither adds nor removes
        [{ ...read, assurance: strong }],
        [read],
        [{ ...read, mode: "approval" }],
    ]);
});

test("give every permission of a package", () => {
    // declare albums, and stars of another package that refer to an object of any
    const album = new Policy(module1.package, {
        name: "album",
        permissions: { read: none(), write: none() },
    });
    const star = new Policy(module2.package, {
        name: "star",
        package: "object-package-id",
        relations: { object: { subjects: [album], grantedBy: null } },
        permissions: {
            read: union(relation("object"), grantersOf("object")),
            decide: grantersOf("object"),
            settle: union(none(), permission("decide")),
        },
    });
    const { schema } = new Authorizer([album, star], []);
    const starred = (packageId: string) => ({
        permission: star.permission("read"),
        where: { "object-package-id": packageId },
        scope: "space-1",
    });

    // list a package's types, and the stars and shares of its objects, but not who may decide
    const rights = (number: 1 | 2) =>
        schema
            .resolve([everything(number)])
            .map((entry) => {
                const owner = PackageId.safeParse(entry.where?.["object-package-id"]).data ?? "any";

                return `${GrantPermission.name(entry.permission)} of ${owner}`;
            })
            .toSorted();
    expect([rights(1), rights(2)]).toEqual([
        [
            ...["create", "delete", "list", "read", "write"].map((name) => `album.${name} of any`),
            ...referring(module1.package.id),
        ],
        referring(module2.package.id),
    ]);

    // give a chain the smaller of both grants, beside a grant that lists its permissions
    const assurance = { level: 2, authenticatedAt: 1000 };
    const listed: GrantPermission[] = [
        { permission: album.permission("read"), scope: "space-1", assurance },
        { permission: star.permission("read"), scope: "space-1" },
        { permission: star.permission("decide"), scope: "space-1" },
    ];
    const both = GrantPermission.intersect([everything(1)], listed) ?? [];
    expect({
        others: GrantPermission.intersect([everything(1)], [everything(2)]),
        same: GrantPermission.intersect([everything(1)], [everything(1)]),
        listed: schema.resolve(both),
        bounded: schema.resolve(GrantPermission.within(listed, [everything(1)])),
        older: schema.resolve(listed),
        contains: [
            GrantPermission.includes([everything(1)], both),
            GrantPermission.includes([everything(2)], both),
            GrantPermission.includes(both, [everything(1)]),
        ],
    }).toEqual({
        others: [],
        same: [everything(1)],
        listed: [
            { permission: album.permission("read"), scope: "space-1" },
            starred(module1.package.id),
        ],
        // leave the sign-in of an entry as it was
        bounded: [
            { permission: album.permission("read"), scope: "space-1", assurance },
            starred(module1.package.id),
        ],
        older: listed,
        contains: [true, false, false],
    });

    // round-trip everything of a package, and a listed permission of it, through a token
    const entries = [everything(1), ...both];
    const details = AuthorizationDetail.group(entries);
    expect({
        whole: details[0],
        entries: details.flatMap((detail) => AuthorizationDetail.permissions(detail)),
    }).toEqual({
        whole: { type: module1.package.id, actions: ["*"], locations: ["space-1"] },
        entries,
    });
});

test("lapse grants", () => {
    const pageType = { packageId: module1.package.id, type: "page" };
    const write = { permission: { ...pageType, name: "write" }, scope: "space-1" };
    const hour = { ...write, objectId: "page-1", until: 3_600_000 };
    const minute = { ...hour, until: 60_000 };

    // drop lapsed entries, and intersect to the earlier lapse
    expect({
        early: GrantPermission.live([hour, minute, write], 0),
        between: GrantPermission.live([hour, minute, write], 60_000),
        intersected: GrantPermission.intersect([hour], [{ ...write, until: 60_000 }]),
        contained: [
            GrantPermission.contains(hour, minute),
            GrantPermission.contains(minute, hour),
            GrantPermission.contains(hour, write),
            GrantPermission.contains(write, hour),
        ],
    }).toEqual({
        early: [hour, minute, write],
        between: [hour, write],
        intersected: [{ ...write, objectId: "page-1", until: 60_000 }],
        contained: [true, false, false, true],
    });
});

test("give grants by scope and method", () => {
    const pages = { packageId: module1.package.id, type: "page" };
    const read = { ...pages, name: "read" };
    const anywhere: AccessPermission = { permission: read };
    const here: AccessPermission = { permission: read, scope: "space-1" };

    expect([
        GrantPermission.gives(anywhere, read, "space-1"),
        GrantPermission.gives(anywhere, read, "space-2"),
        GrantPermission.gives(here, read, "space-2"),
        GrantPermission.allowsMethod(pages, "space-2", "get", [anywhere]),
        GrantPermission.intersect([anywhere], [here]),
        GrantPermission.intersect([here], [{ permission: read, scope: "space-2" }]),
    ]).toEqual([true, true, false, true, [here], []]);

    // allow the methods of a grant bound to one, on its type and in its scope alone
    const sheets = { ...pages, type: "sheet" };
    const loan = [{ ...here, method: "get" }];
    expect([
        GrantPermission.allowsMethod(pages, "space-1", "get", loan),
        GrantPermission.allowsMethod(pages, "space-1", "list", loan),
        GrantPermission.allowsMethod(pages, "space-2", "get", loan),
        GrantPermission.allowsMethod(sheets, "space-1", "get", loan),
        GrantPermission.allowsMethod(pages, "space-1", "list", [here]),
        GrantPermission.allowsMethod(pages, "space-1", "list", undefined),
    ]).toEqual([true, false, true, true, true, true]);
});

test("give the wildcard of a scope", () => {
    const pages = { packageId: module1.package.id, type: "page" };
    const read = { ...pages, name: "read" };
    const wildcard: AccessPermission = { permission: WILDCARD, scope: "space-1" };
    const other: AccessPermission = { permission: WILDCARD, scope: "space-2" };
    const here: AccessPermission = { permission: read, scope: "space-1" };
    const approved: AccessPermission = { ...here, mode: "approval" };

    // give each permission in the scope alone, on every object and through every method
    expect([
        GrantPermission.gives(wildcard, read, "space-1"),
        GrantPermission.gives(wildcard, read, "space-2"),
        GrantPermission.allows(read, { scope: "space-1", id: "page-1", matches: () => true }, [
            wildcard,
        ]),
        GrantPermission.allows(read, { scope: "space-2", id: "page-1", matches: () => true }, [
            wildcard,
        ]),
        GrantPermission.allowsMethod(pages, "space-1", "get", [wildcard]),
        GrantPermission.allowsMethod(pages, "space-1", "get", [
            wildcard,
            { ...here, method: "list" },
        ]),
        GrantPermission.allowsOnApproval(read, { scope: "space-1", matches: () => true }, [
            wildcard,
        ]),
    ]).toEqual([true, false, true, false, true, true, false]);

    // narrow another grant's permissions to the scope, and keep the wildcard two grants both give
    expect([
        GrantPermission.intersect([wildcard], [{ permission: read }]),
        GrantPermission.intersect([approved], [wildcard]),
        GrantPermission.intersect([wildcard], [{ permission: read, scope: "space-2" }]),
        GrantPermission.intersect([wildcard], [wildcard]),
        GrantPermission.intersect([wildcard], [other]),
    ]).toEqual([[here], [approved], [], [wildcard], []]);

    // include everything of the scope, and nothing of another or of a wider selection
    expect([
        GrantPermission.includes([wildcard], [here, approved, wildcard]),
        GrantPermission.includes([wildcard], [{ permission: read }]),
        GrantPermission.includes([here], [wildcard]),
        GrantPermission.merge([wildcard], [here, other]),
    ]).toEqual([true, false, false, [wildcard, other]]);
});

test("give PRESENT on every type", () => {
    const pages = { packageId: module1.package.id, type: "page" };
    const describe = { ...pages, name: "present" };
    const read = { ...pages, name: "read" };
    const every: AccessPermission = { permission: PRESENT, scope: "space-1" };
    const one: AccessPermission = { permission: describe, scope: "space-1" };
    const wildcard: AccessPermission = { permission: WILDCARD, scope: "space-1" };

    // give each type's describe in the scope, and allow no method
    expect([
        GrantPermission.gives(every, describe, "space-1"),
        GrantPermission.gives(every, read, "space-1"),
        GrantPermission.gives(every, describe, "space-2"),
        GrantPermission.allowsMethod(pages, "space-1", "get", [every, { ...one, method: "list" }]),
    ]).toEqual([true, false, false, false]);

    // nest one type's describe in PRESENT, and PRESENT in the wildcard
    expect([
        GrantPermission.intersect([every], [one]),
        GrantPermission.intersect([wildcard], [every]),
        GrantPermission.intersect([every], [{ permission: read, scope: "space-1" }]),
        GrantPermission.includes([every], [one]),
        GrantPermission.includes([one], [every]),
        GrantPermission.includes([every], [wildcard]),
    ]).toEqual([[one], [every], [], true, false, false]);

    // round-trip PRESENT through authorization details
    const entries = [every, one, wildcard];
    expect(
        AuthorizationDetail.group(entries).flatMap((detail) =>
            AuthorizationDetail.permissions(detail),
        ),
    ).toEqual([every, one, wildcard]);
});

test("narrow grants by condition", async () => {
    const { environment, database, access } = await openTables([memoTable, ...accessTables]);
    await access.replicateScope(space.reference(Scope.universe.id, "personal"), space);
    const authorizer = new Authorizer(
        [memo],
        [{ ...ownerMapping(memo, memoTable), attributes: { app: "app" } }],
    );

    // write one memo for notes and one for tasks
    await database.insert(memoTable).values([
        { id: "noted", scope: "personal", owner: "alice", app: "notes" },
        { id: "tasked", scope: "personal", owner: "alice", app: "tasks" },
    ]);

    // grant alice's token the notes memos only
    const read = memo.permission("read");
    const context = await delegated(database, environment, "client-1", [
        { permission: read, scope: "personal", where: { app: "notes" } },
    ]);

    // check each memo and list them
    const snapshot = database.snapshot();
    const resolved = await authorizer.resolve(snapshot, "personal", context);
    const checked = await Promise.all(
        ["noted", "tasked"].map(
            async (id) =>
                (await authorizer.check(snapshot, read, memo.reference("personal", id), resolved))
                    .isAllowed,
        ),
    );
    const listed = await listRows(authorizer, snapshot, read, resolved, memoTable);

    // allow only notes' memo
    const notes = { permission: read, scope: "personal", where: { app: "notes" } };
    const tasks = { permission: read, scope: "personal", where: { app: "tasks" } };
    const every = { permission: read, scope: "personal" };
    expect({
        checked,
        listed: listed.map((row) => row["id"]),
        included: [
            GrantPermission.includes([every], [notes]),
            GrantPermission.includes([notes], [every]),
            GrantPermission.includes([notes], [{ ...notes }]),
        ],
        intersected: [
            GrantPermission.intersect([every], [notes]),
            GrantPermission.intersect([notes], [tasks]),
        ],
        merged: GrantPermission.merge([notes], [notes, tasks]),
    }).toEqual({
        checked: [true, false],
        listed: ["noted"],
        included: [true, false, true],
        intersected: [
            [notes],
            [{ ...every, where: { AND: [{ app: "notes" }, { app: "tasks" }] } }],
        ],
        merged: [notes, tasks],
    });
});
