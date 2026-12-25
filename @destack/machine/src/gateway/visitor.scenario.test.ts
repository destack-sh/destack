import { accessRole, ANONYMOUS, anyone, principal, Role } from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { TaskGroup } from "@destack/environment";
import { type ObjectType, relationship } from "@destack/object";
import { DeviceReplica } from "@destack/object/device";
import { schema } from "@destack/schema";
import { Scope, type Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { ViewAddress } from "@destack/view/declare";
import {
    article,
    articlesBuild,
    install,
    MEMBER_EMAIL,
    openHome,
    openPage,
    openWork,
} from "./test/origin.ts";

/** A served home space. */
type Served = Awaited<ReturnType<typeof openHome>>;

/** The owner's page of the articles reader, whose origin a visitor connects from. */
type Page = Awaited<ReturnType<typeof openArticles>>;

/** An object's identifier. */
const Identified = schema.looseObject({ id: schema.string() });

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

/** Follow a scope as a caller, reading the subjects of its relationships and its own roles. */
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

    // read the subjects of the relationships, and the roles beside the universe's
    const followed = device.relationship.findMany({}).subscribe();
    await followed.ready;
    const roles = await local.database.select().from(accessRole);

    return {
        subjects: (await followed.read())
            .map(({ subject }) => (principal.installation.is(subject) ? "app" : subject.id))
            .toSorted(),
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

test("show a visitor of a public article the share with anyone alone", async () => {
    const { home, page } = await openShares(true);
    const { subjects } = await followAccess(home, page, home.spaceId, ANONYMOUS);

    expect(subjects).toEqual(["*"]);
});

test("show a visitor of a home space none of its members", async () => {
    // follow the home space and its account, whose scope the members' roles live in
    const { home, page } = await openShares(false);
    const { account } = home.computer.world.owner;
    const inside = await followAccess(home, page, home.spaceId, ANONYMOUS);
    const outside = await followAccess(home, page, account, ANONYMOUS);

    // expect the guests alone, whom anyone is among
    expect([inside.subjects, outside.subjects]).toEqual([[], ["*"]]);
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

test("show a reader of an article their own share", async () => {
    // follow the space as the reader
    const { home, reader } = await openShares(false);
    const page = await openArticles({ ...home, login: reader.id });
    const { subjects } = await followAccess(home, page, home.spaceId, reader.subject);

    // expect the reader's own share, and the role of the app they read it in
    expect(subjects).toEqual(["app", reader.subject.id]);
});
