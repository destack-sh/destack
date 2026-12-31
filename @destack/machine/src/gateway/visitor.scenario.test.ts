import {
    accessRelationship,
    accessRole,
    ANONYMOUS,
    anyone,
    Contact,
    principal,
    Relationship,
    Role,
} from "@destack/access";
import { eq, Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import installationPackage from "@destack/installation/package";
import {
    account,
    ADDRESSEE,
    COLLABORATOR,
    group,
    HOME_INSTALLATION,
    PlacementEndpoint,
    space,
    user,
} from "@destack/account/object";
import accountPackage from "@destack/account/package";
import objectPackage from "@destack/object/package";
import { installation } from "@destack/installation/object";
import { type ObjectType, relationship } from "@destack/object";
import { DeviceReplica } from "@destack/object/device";
import { OriginPath } from "@destack/package";
import { Identifier, present, schema } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { ViewAddress } from "@destack/view/declare";
import {
    article,
    articlesBuild,
    install,
    MEMBER_EMAIL,
    openHome,
    openPage,
    openWork,
    task,
    TestHome,
} from "./test/origin.ts";
import { Space } from "../space/space.ts";

/** A served home space. */
type Served = Awaited<ReturnType<typeof openHome>>;

/** The owner's page of the articles reader, whose origin a visitor connects from. */
type Page = Awaited<ReturnType<typeof openArticles>>;

/** One minute, in milliseconds. */
const MINUTE = 60_000;

/** The address of a person outside the space. */
const OTHER_EMAIL = "other@example.test";

/** An object's identifier. */
const Identified = schema.looseObject({ id: schema.string() });

/** A refusal's reason. */
const Refused = schema.looseObject({ reason: schema.string() });

/** A share link's secret. */
const Secret = schema.looseObject({ secret: schema.string() });

/** A list of installations. */
const List = schema.looseObject({
    items: schema.array(schema.looseObject({ name: schema.string() })),
});

/** Open the articles reader of a home space. */
async function openArticles(served: Served) {
    const address = ViewAddress.of({
        space: served.address,
        installation: "articles",
        path: "/reader",
    });

    return openPage(served, address);
}

/** Connect to a scope from a page's origin as a visitor, without its cookie. */
function connectVisitor(served: Served, page: Page, scope: string) {
    const { computer } = served.computer;

    return page.connect(scope, {
        send: (request) => {
            const headers = new Headers(request.headers);
            headers.set("origin", page.origin);

            return computer.fetch(new Request(request, { headers }));
        },
    });
}

/** Follow a scope as a caller, reading its relationships and its own roles. */
async function followAccess(served: Served, page: Page, scope: string, caller: Subject) {
    // open the caller's device in the scope
    const { environment } = served.computer;
    const objects: { readonly relationship: ObjectType } = { relationship };
    const local = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, scope, objects);
    const device = await DeviceReplica.open({
        environment,
        database: local.database,
        objects: { relationship },
        scope,
        caller,
        remote: principal.anonymous.is(caller)
            ? connectVisitor(served, page, scope)
            : page.connect(scope),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
    });

    // read each relationship's object type and subject, and the roles beside the universe's
    const followed = device.relationship.findMany({}).subscribe();
    await followed.ready;
    const roles = await local.database.select().from(accessRole);

    return {
        shares: (await followed.read())
            .map(({ object, subject }) => [object.type, subject.id])
            .toSorted((left, right) => left.join(" ").localeCompare(right.join(" "))),
        roles: roles.filter((role) => role.scope !== Scope.universe.id).map((role) => role.name),
    };
}

/** Share an article with a reader, a person beside them and an address, and maybe with anyone. */
async function shareArticle(served: Served, page: Page, reader: Subject, isPublic: boolean) {
    const owner = page.connect(served.spaceId);
    const created = await owner.run(article, "create", { title: "Roadmap" });
    const object = article.reference(served.spaceId, Identified.parse(created).id);
    const shares = [
        { role: Role.VIEWER, subject: reader },
        {
            role: Role.EDITOR,
            subject: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-0000000000aa",
            ),
        },
        {
            role: Role.VIEWER,
            subject: principal.contact.reference(Scope.universe.id, "email:mara@example.com"),
        },
        ...(isPublic ? [{ role: Role.VIEWER, subject: anyone.reference("*", "*") }] : []),
    ];
    for (const share of shares) {
        await owner.run(relationship, "create", { object, ...share });
    }

    return object;
}

/** Open a home space's articles with an article shared with a reader and others. */
async function openShares(isPublic: boolean) {
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const page = await openArticles(home);
    const reader = await home.computer.signIn(MEMBER_EMAIL);
    const object = await shareArticle(home, page, reader.subject, isPublic);

    return { home, page, reader, object };
}

test("show a visitor of a public article the shares with anyone", async () => {
    // follow the space as a visitor
    const { home, page } = await openShares(true);
    const { shares } = await followAccess(home, page, home.spaceId, ANONYMOUS);

    // expect the article's share, and the guest of its app
    expect(shares).toEqual([
        ["article", "*"],
        ["installation", "*"],
    ]);
});

test("show a visitor of a home space none of its members", async () => {
    // follow the home space and its account, whose scope the members' roles live in
    const { home, page } = await openShares(false);
    const { owner } = home.computer.world;
    const inside = await followAccess(home, page, home.spaceId, ANONYMOUS);
    const outside = await followAccess(home, page, owner.account, ANONYMOUS);

    // expect the guests alone, whom anyone is among
    expect([inside.shares, outside.shares]).toEqual([[], [["space", "*"]]]);
});

test("refuse a visitor's lookup of a public article's readers", async () => {
    // ask which people may read the article
    const { home, page, object } = await openShares(true);
    const visitor = connectVisitor(home, page, home.spaceId);
    const { packageId, name: type } = principal.user.definition;
    const asked = visitor.run(relationship, "lookup", {
        object,
        permission: "read",
        type: { packageId, type },
    });

    // expect a refusal, naming the permission to share
    expect(await refusal(asked)).toEqual([
        "FORBIDDEN",
        "LOOKUP_DENIED",
        "lookup of 'read' on article is forbidden: needs 'share' on article",
    ]);
});

test("show a visitor none of a space's own roles", async () => {
    // follow a home space and a work space, whose apps have roles
    const { home, page } = await openShares(false);
    const work = await openWork(home);
    const atHome = await followAccess(home, page, home.spaceId, ANONYMOUS);
    const atWork = await followAccess(home, page, work.spaceId, ANONYMOUS);

    expect([atHome.roles, atWork.roles]).toEqual([[], []]);
});

test("show a reader of an article their own shares", async () => {
    // follow the space as the reader
    const { home, reader } = await openShares(false);
    const page = await openArticles({ ...home, login: reader.id });
    const { shares } = await followAccess(home, page, home.spaceId, reader.subject);

    // expect the article's share, and the guest of its app
    expect(shares).toEqual([
        ["article", reader.subject.id],
        ["installation", reader.subject.id],
    ]);
});

/** Read the names of the installations of a home space as a signed-in person. */
async function installationsOf(served: Served, login: Served["login"]): Promise<string[]> {
    const { device } = served.computer;
    const session = await device.session(login);
    const place = await device.locate(served.spaceId);
    const stack = session.client(installationPackage, PlacementEndpoint.host(place));
    const rows = await stack.installation.findMany({ scope: served.spaceId });

    return rows.map((row) => row.name).toSorted();
}

test("list the installations of a home space", async () => {
    // read them as its owner, a reader of an article, another person and a visitor
    const { home, page, reader } = await openShares(false);
    const other = await home.computer.signIn("other@example.test");
    const visitor = connectVisitor(home, page, home.spaceId);
    const visited = List.parse(await visitor.run(installation, "list", {}));
    const owned = await installationsOf(home, home.login);

    // expect the reader's app beside Home, and Home alone without a share
    expect({
        owner: owned.includes("articles"),
        reader: await installationsOf(home, reader.id),
        other: await installationsOf(home, other.id),
        visitor: visited.items.map((row) => row.name),
    }).toEqual({
        owner: true,
        reader: ["articles", HOME_INSTALLATION],
        other: [HOME_INSTALLATION],
        visitor: [HOME_INSTALLATION],
    });
});

test("open the app of a public article until its share ends", async () => {
    // open the articles as a person without a share of their own
    const { home, page, object } = await openShares(true);
    const other = await home.computer.signIn("other@example.test");
    const opened = await refusal(openArticles({ ...home, login: other.id }));
    const shown = await installationsOf(home, other.id);

    // end the share with anyone
    const owner = page.connect(home.spaceId);
    const { database } = await home.computer.computer.machine.space(home.spaceId);
    const shares = await database
        .snapshot()
        .read(relationship.table)
        .findMany({ where: { object: { id: object.id }, subject: { type: anyone.name } } });
    for (const { id } of shares) {
        await owner.run(relationship, "delete", { id });
    }
    await home.computer.world.universe.simulation.idle();

    expect({ opened, shown, ended: await installationsOf(home, other.id) }).toEqual({
        opened: "done",
        shown: ["articles", HOME_INSTALLATION],
        ended: [HOME_INSTALLATION],
    });
});

test("open the app of an article shared with a group", async () => {
    // put a person outside the account in one of its groups
    const { home, page, object } = await openShares(false);
    const { owner } = home.computer.world;
    const other = await home.computer.signIn("other@example.test");
    const readers = await owner
        .client(accountPackage)
        .group.create({ scope: owner.account, name: "Readers" });
    const members = { ...group.reference(owner.account, readers.id), relation: "member" };
    await owner.client(objectPackage).relationship.create({
        object: group.reference(owner.account, readers.id),
        relation: "member",
        subject: other.subject,
    });

    // share the article with the group
    const sharing = page.connect(home.spaceId);
    await sharing.run(relationship, "create", { object, role: Role.VIEWER, subject: members });
    await home.computer.world.universe.simulation.idle();

    expect({
        opened: await refusal(openArticles({ ...home, login: other.id })),
        shown: await installationsOf(home, other.id),
    }).toEqual({ opened: "done", shown: ["articles", HOME_INSTALLATION] });
});

test("open the app of a share until the last one expires", async () => {
    // share two articles with a person, for a minute and for two
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const { simulation } = home.computer.world.universe;
    const other = await home.computer.signIn("other@example.test");
    const owner = (await openArticles(home)).connect(home.spaceId);
    const now = home.computer.environment.clock.now();
    for (const minutes of [1, 2]) {
        const created = Identified.parse(await owner.run(article, "create", { title: "Plan" }));
        await owner.run(relationship, "create", {
            object: article.reference(home.spaceId, created.id),
            role: Role.VIEWER,
            subject: other.subject,
            expiresAt: now + minutes * MINUTE,
        });
    }
    await simulation.idle();

    // list the installations now, after the first expiry and after the last
    const listed = [await installationsOf(home, other.id)];
    for (const wait of [1.5 * MINUTE, MINUTE]) {
        await simulation.sleep(wait);
        listed.push(await installationsOf(home, other.id));
    }
    const open = ["articles", HOME_INSTALLATION];
    expect(listed).toEqual([open, open, [HOME_INSTALLATION]]);
});

/** Open a home space with articles to share with the address of a person outside it. */
async function openAddressed() {
    // serve the articles, and sign the person up at the universe alone
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const { universe } = home.computer.world;
    const person = await universe.signIn(OTHER_EMAIL);
    const owner = (await openArticles(home)).connect(home.spaceId);

    // share a new article with an address for some minutes, theirs by default
    const share = async (minutes: number, email = OTHER_EMAIL) => {
        const created = Identified.parse(await owner.run(article, "create", { title: "Plan" }));

        return Identified.parse(
            await owner.run(relationship, "create", {
                object: article.reference(home.spaceId, created.id),
                role: Role.VIEWER,
                subject: Contact.subject(Contact.email(email)),
                expiresAt: home.computer.environment.clock.now() + minutes * MINUTE,
            }),
        );
    };

    return { home, universe, person, owner, share };
}

/** Open the articles in the browser of a person whose address they are shared with. */
async function openVisit() {
    // sign the person in at the space from their own browser
    const addressed = await openAddressed();
    const { home, universe, person } = addressed;
    const browser = await TestHome.signIn(home, person);

    // open the app once the space followed every change
    const open = async () => {
        await universe.simulation.idle();

        return await refusal(browser.exchange("articles", "/reader"));
    };

    // expect to miss the app without a share
    const { database } = await home.computer.computer.machine.space(home.spaceId);
    const found = await database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { name: "articles" } });
    const message = `installation '${present(found, "the articles").id}' not found`;
    const missing = ["NOT_FOUND", "OBJECT_NOT_FOUND", message];

    return { ...addressed, open, missing };
}

test("open an app shared by address", async () => {
    // open it before the share, during it and after it ends
    const { universe, owner, share, open, missing } = await openVisit();
    const before = await open();
    await share(1);
    const during = await open();
    await universe.simulation.sleep(1.5 * MINUTE);
    const expired = await open();

    // share another article, and end the share
    const again = await share(9);
    const shared = await open();
    await owner.run(relationship, "delete", { id: again.id });
    const revoked = await open();

    // expect the app during a share alone
    expect({ before, during, expired, shared, revoked }).toEqual({
        before: missing,
        during: "done",
        expired: missing,
        shared: "done",
        revoked: missing,
    });
});

test("refuse an app shared with an unproven address", async () => {
    // withdraw the person's address, then share an article with it
    const { universe, person, share, open, missing } = await openVisit();
    await universe.storage.database.transaction(
        async (transaction) =>
            await transaction
                .update(user.table)
                .set({ emailVerified: false })
                .where(eq(user.table.id, user.identifier(person.id))),
    );
    await universe.simulation.idle();
    await share(9);

    expect(await open()).toEqual(missing);
});

/** Read the shares of a home space's articles, and its relationships with an address or person. */
async function sharesOf(home: Served, person: Subject) {
    // read the articles' shares in the space
    const { universe } = home.computer.world;
    const { database } = await home.computer.computer.machine.space(home.spaceId);
    const subject = { id: { in: [person.id, Contact.key(Contact.email(OTHER_EMAIL))] } };
    const shares = await database
        .snapshot()
        .read(accessRelationship)
        .findMany({ where: { object: { type: article.name }, subject }, orderBy: { id: "asc" } });

    // read the relations with the space in the universe
    const relations = await universe.storage.database
        .snapshot()
        .read(accessRelationship)
        .findMany({ where: { object: { type: space.name, id: home.spaceId }, subject } });

    return {
        shares: shares.map((row) => [row.id, row.subject.id]),
        updated: [...shares, ...relations].map((row) => row.updatedAt),
        relations: relations.map((row) => [row.relation, row.subject.id]),
    };
}

test("claim a share at the first visit", async () => {
    // share an article with the address of a person for some minutes
    const { home, universe, person, share } = await openAddressed();
    const first = await share(9);
    await universe.simulation.idle();
    const { updated: _, ...before } = await sharesOf(home, person.subject);

    // open the space in two tabs at once, while another article is shared
    const [second] = await Promise.all([
        share(9),
        TestHome.signIn(home, person),
        TestHome.signIn(home, person),
    ]);
    await universe.simulation.idle();
    const { updated, ...after } = await sharesOf(home, person.subject);

    // expect the address before the visit, and the person once for both articles after it
    const key = Contact.key(Contact.email(OTHER_EMAIL));
    const rows = [first, second].map(({ id }) => [id, person.id]);
    expect({ before, after }).toEqual({
        before: { shares: [[first.id, key]], relations: [[ADDRESSEE, key]] },
        after: { shares: rows, relations: [[COLLABORATOR, person.id]] },
    });

    // open it again, and expect nothing written
    await TestHome.signIn(home, person);
    await universe.simulation.idle();
    expect(await sharesOf(home, person.subject)).toEqual({ ...after, updated });
});

test("claim a share at an address change", async () => {
    // sign the person in, and share an article with another address
    const { home, universe, person, share } = await openAddressed();
    await TestHome.signIn(home, person);
    const email = "new@example.test";
    const { id } = await share(9, email);
    await universe.simulation.idle();

    // read whom the article is shared with
    const { database } = await home.computer.computer.machine.space(home.spaceId);
    const subjectOf = async () => {
        const relationships = database.snapshot().read(accessRelationship);
        const where = { id: relationship.identifier(id) };

        return (await relationships.findFirst({ where }))?.subject.id;
    };
    const before = await subjectOf();

    // change the person's address to that one
    await universe.storage.database.transaction(
        async (transaction) =>
            await transaction
                .update(user.table)
                .set({ email })
                .where(eq(user.table.id, user.identifier(person.id))),
    );
    await universe.simulation.idle();

    // expect the address before the change, and the person after it
    expect({ before, after: await subjectOf() }).toEqual({
        before: Contact.key(Contact.email(email)),
        after: person.id,
    });
});

test("claim a share as the space wakes", async () => {
    // share an article with an address
    const { home, universe, person, share } = await openAddressed();
    const shared = await share(9);
    const { machine } = home.computer.computer;
    const { environment } = machine;

    // write a share of an app the space no longer has
    const { database } = await machine.space(home.spaceId);
    const unserved = {
        id: Identifier.create("relationship", environment),
        object: task.reference(home.spaceId, Identifier.create("task", environment)),
        role: Role.VIEWER.id,
        subject: Contact.subject(Contact.email(OTHER_EMAIL)),
        createdAt: environment.clock.now(),
        expiresAt: null,
    };
    const values = Table.values(accessRelationship, Relationship.encode(unserved));
    const row = Table.completeRow(accessRelationship, values);
    await database.transaction(
        async (transaction) => await transaction.insert(accessRelationship).values(row),
    );
    await universe.simulation.idle();

    // put the space to sleep
    const idle = vi.spyOn(Space.prototype, "isIdle").mockResolvedValue(true);
    onTestFinished(() => idle.mockRestore());
    const isAsleep = await machine.pool.evict(home.spaceId);

    // open the space, whose apps declare their types once it is awake
    await TestHome.signIn(home, person);
    await universe.simulation.idle();
    const { shares } = await sharesOf(home, person.subject);

    // expect the article with the person, and the other share as before
    const awake = await machine.space(home.spaceId);
    const stored = await awake.database
        .snapshot()
        .read(accessRelationship)
        .findFirst({ where: { id: unserved.id } });
    expect({ isAsleep, shares, unserved: stored?.subject }).toEqual({
        isAsleep: true,
        shares: [[shared.id, person.id]],
        unserved: unserved.subject,
    });
});

test("remove an addressee with its share", async () => {
    // share an article with an address, and end the share
    const { universe, home, person, owner, share } = await openAddressed();
    const shared = await share(9);
    await universe.simulation.idle();
    const during = await sharesOf(home, person.subject);
    await owner.run(relationship, "delete", { id: shared.id });
    await universe.simulation.idle();

    // expect the address during the share alone
    expect({
        during: during.relations,
        ended: (await sharesOf(home, person.subject)).relations,
    }).toEqual({
        during: [[ADDRESSEE, Contact.key(Contact.email(OTHER_EMAIL))]],
        ended: [],
    });
});

test("open the app of an article by its link alone", async () => {
    // share an article by link
    const { home, page, object } = await openShares(false);
    const owner = page.connect(home.spaceId);
    const subject = anyone.reference("*", "*");
    const share = { object, role: Role.VIEWER, subject, isLink: true };
    const granted = Identified.parse(await owner.run(relationship, "create", share));
    const { secret } = Secret.parse(await owner.run(relationship, "link", { id: granted.id }));
    await home.computer.world.universe.simulation.idle();

    // open Home as another person, and store the link in its origin
    const other = await home.computer.signIn("other@example.test");
    const address = { space: home.address, installation: HOME_INSTALLATION, path: "/" };
    const visited = await openPage({ ...home, login: other.id }, ViewAddress.of(address));
    const { computer } = home.computer;
    const linked = await computer.fetch(new Request(`${visited.origin}/?link=${secret}`));
    const link = present(linked.headers.getSetCookie()[0]?.split(";")[0], "the link's cookie");

    // list the installations and open the articles, by the link and without it
    const open = async (cookie: string) => {
        const send = (request: Request) => {
            const headers = new Headers(request.headers);
            headers.set("cookie", cookie);
            headers.set("sec-fetch-site", "same-origin");

            return computer.fetch(new Request(request, { headers }));
        };
        const remote = visited.connect(home.spaceId, { send });
        const { items } = List.parse(await remote.run(installation, "list", {}));
        const asked = `${visited.origin}${OriginPath.request}?installation=articles`;
        const answer = Refused.parse(await (await send(new Request(asked))).json());

        return { names: items.map((row) => row.name).toSorted(), reason: answer.reason };
    };
    const byLink = await open(`${visited.cookie}; ${link}`);
    const without = await open(visited.cookie);

    // end the link
    await owner.run(relationship, "delete", { id: granted.id });
    await home.computer.world.universe.simulation.idle();

    // expect the articles past the permission by the link, without a view at the root
    expect({ byLink, without, ended: await open(`${visited.cookie}; ${link}`) }).toEqual({
        byLink: { names: ["articles", HOME_INSTALLATION], reason: "VIEW_NOT_FOUND" },
        without: { names: [HOME_INSTALLATION], reason: "OBJECT_NOT_FOUND" },
        ended: { names: [HOME_INSTALLATION], reason: "OBJECT_NOT_FOUND" },
    });
});

test("open the app of a share with every person", async () => {
    // share an article with a reader, every person, the account's members, a space's guests and a group itself
    const { home, page, reader, object } = await openShares(false);
    const { owner } = home.computer.world;
    const other = await home.computer.signIn("other@example.test");
    const readers = await owner
        .client(accountPackage)
        .group.create({ scope: owner.account, name: "Readers" });
    const members = { ...account.reference(owner.id, owner.account), relation: "member" };
    const guests = { ...space.reference(owner.account, home.spaceId), relation: "guest" };
    const everyone = principal.user.reference("*", "*");
    const sharing = page.connect(home.spaceId);
    const share = async (subject: Subject) =>
        refusal(sharing.run(relationship, "create", { object, role: Role.VIEWER, subject }));
    const shared = [
        await share(guests),
        await share(group.reference(owner.account, readers.id)),
        await share(members),
        await share(everyone),
    ];
    await home.computer.world.universe.simulation.idle();

    // list the installations as another person and as a visitor
    const visitor = connectVisitor(home, page, home.spaceId);
    const visited = List.parse(await visitor.run(installation, "list", {}));
    const during = await installationsOf(home, other.id);

    // end the share with everyone
    const { database } = await home.computer.computer.machine.space(home.spaceId);
    const [ending] = await database
        .snapshot()
        .read(relationship.table)
        .findMany({ where: { object: { id: object.id }, subject: everyone } });
    await sharing.run(relationship, "delete", { id: present(ending, "the share").id });
    await home.computer.world.universe.simulation.idle();

    // TODO #Broken: the notice of a share with every person fails, as it takes them for one person
    const taken = home.computer.world.telemetry.take();
    const failed = taken.filter(({ name }) => name !== "ZodError");

    // expect the app for signed-in people until then, and for the reader after it
    const open = ["articles", HOME_INSTALLATION];
    expect({
        failed,
        shared,
        during,
        visitor: visited.items.map((row) => row.name),
        after: await installationsOf(home, other.id),
        reader: await installationsOf(home, reader.id),
    }).toEqual({
        failed: [],
        shared: ["done", "done", "done", "done"],
        during: open,
        visitor: [HOME_INSTALLATION],
        after: [HOME_INSTALLATION],
        reader: open,
    });
});

test("refuse a share with the members of another account", async () => {
    const { home, page, object } = await openShares(false);
    const other = await home.computer.world.universe.signIn("other@example.test");
    const subject = { ...account.reference(other.id, other.account), relation: "member" };
    const sharing = page.connect(home.spaceId);

    expect(
        await refusal(sharing.run(relationship, "create", { object, role: Role.VIEWER, subject })),
    ).toEqual([
        "FORBIDDEN",
        "SUBJECT_OUTSIDE_CHAIN_DENIED",
        `subject 'account#member' in '${other.id}' is forbidden: outside the scope chain of '${home.spaceId}'`,
    ]);
});
