import type { ConsentRequest } from "@destack/account/authentication";
import { HOME_INSTALLATION } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { KeyPair, Proof, PROOF_HEADER } from "@destack/identity";
import { sudo } from "@destack/account/authentication";
import * as accountObject from "@destack/account/object";
import { user } from "@destack/account/object";
import { accessGrant, ANONYMOUS, type Authentication, principal, Role } from "@destack/access";
import { SpaceAddress, SpaceOrigin } from "@destack/account/address";
import { PackageMount, PART_BYTES, ObjectFilePart, CallError, ScopePath } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { OriginPath, PackageId } from "@destack/package";
import { RequestId, Subject } from "@destack/sync";
import { Digest, Identifier, nth, present, schema } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { TABLE } from "@destack/db";
import { DatabaseHandle } from "@destack/db/database";
import { SqliteDatabase } from "@destack/db/sqlite";
import { InstallationError } from "@destack/installation/error";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import {
    BUILD_PARAMETER,
    CONTEXT_ELEMENT,
    MOUNT_ELEMENT,
    RELOAD_EVENT,
    TOKEN_PARAMETER,
    ViewAddress,
    ViewContext,
} from "@destack/view/declare";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import objectPackage from "@destack/object/package";
import { OriginCookie } from "./cookie.ts";
import { Gateway } from "./gateway.ts";
import { OriginSigner } from "./signer.ts";
import { SpacePartition } from "../space/partition.ts";
import { SESSION_COOKIE } from "./origin.ts";
import { TestViewBuild } from "./test/view.ts";
import {
    ARRIVAL_MILLISECONDS,
    BOARD,
    SPACE_INSTALLATIONS,
    notes,
    DOCUMENT,
    FRAME,
    notesBuild,
    openHome,
    openSecond,
    install,
    installTasks,
    openPage,
    answered,
    summary,
    header,
    registerClient,
    firstCookie,
    eventsOf,
    contextOf,
    viewOf,
    spaceOriginOf,
    notesLabel,
    launch,
    TestHome,
    TestVisit,
    connectPage,
    delegatedTasksPackage,
    tasksPackage,
    originOf,
    tasksBuild,
    bindClient,
} from "./test/origin.ts";
import { OWNER_EMAIL } from "../computer/test/index.ts";

/** How often a follow receives a page: every ten seconds, as the feed's heartbeat. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** How long a space trusts the rows it follows without a page: three heartbeats. */
const LAG_MILLISECONDS = 3 * HEARTBEAT_MILLISECONDS;

/** Pause the starts of spaces before they serve, answering how to go on. */
function pauseServing(): () => void {
    // wait in each start until released
    const serving = Promise.withResolvers<void>();
    const serve = vi.spyOn(SpacePartition.prototype, "serve");
    onTestFinished(() => serve.mockRestore());
    const original = present(serve.getMockImplementation(), "the partition's method");
    serve.mockImplementation(async function (this: SpacePartition, context) {
        await serving.promise;

        return await original.call(this, context);
    });

    return serving.resolve;
}

/** A sign-in's state in its cookie name. */
const STATE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

/** Describe a caller with what decides over its credential. */
function described({ caller, credential }: Authentication) {
    const { audience, scope, verifiedAt, expiresAt, assurance } = credential;

    return { caller, audience, scope, verifiedAt, expiresAt, assurance };
}

test("reload pages on a new build", async () => {
    // install notes and load its page as a visitor, from the build it serves
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { world } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const port = new URL(await computer.device.origin()).port;
    const origin = `http://${notesLabel(opened.address)}.space.localhost:${port}`;
    const loaded = ViewContext.parse(
        await contextOf(await listener.fetch(new Request(`${origin}/home`))),
    );

    // follow the page's reload stream while notes moves to its next release, then load the page again
    const reload = `${origin}${OriginPath.reload}?${BUILD_PARAMETER}=${loaded.link}`;
    const reloading = listener.fetch(new Request(reload)).then((response) => response.text());
    const next = await notesBuild(computer.environment.crypto, { ...notes, version: "2026.9.1" });
    await opened.cloud.publish(await world.distribution.image(next, []), world.owner);
    await computer.update(opened.login, spaceId, "notes", next);
    const event = await reloading;
    const reloaded = ViewContext.parse(
        await contextOf(await listener.fetch(new Request(`${origin}/home`))),
    );

    // end the stream with one change event, the page loading the next release's build after it
    expect([eventsOf(event), reloaded.build]).toEqual([
        [RELOAD_EVENT],
        await world.distribution.image(next),
    ]);
});

test("reload pages on a new platform", async () => {
    // load Home's page, whose build requires builtins of the platform
    const opened = await openHome();
    const { universe, simulation } = opened.computer.world;
    const home = await TestHome.signIn(opened, await universe.signIn(OWNER_EMAIL));
    const { build, link } = ViewContext.parse(await contextOf(await home.fetch("/")));

    // follow the same build linked to another platform, reading once the stream ended
    const reload = `${OriginPath.reload}?${BUILD_PARAMETER}=${"0".repeat(64)}`;
    const answer = await home.fetch(reload);
    await simulation.idle();
    const event = await answer.text();

    // expect a change at once, and a link of its own for the build
    expect([eventsOf(event), link === build]).toEqual([[RELOAD_EVENT], false]);
});

test("refuse a frame's stale session", async () => {
    // install notes in the owner's home and launch its view onto a session cookie
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device, world } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const page = new URL(header(exchanged, "location"), launched.url).href;
    const navigate = { cookie, ...FRAME };
    const before = await listener.fetch(new Request(page, { headers: navigate }));
    const loaded = ViewContext.parse(await contextOf(before));

    // move notes to its next release, whose package may ask for more, and load the page once it serves it
    const origin = new URL(page).origin;
    const reload = `${origin}${OriginPath.reload}?${BUILD_PARAMETER}=${loaded.link}`;
    const reloading = listener.fetch(new Request(reload)).then((response) => response.text());
    const next = await notesBuild(computer.environment.crypto, { ...notes, version: "2026.9.1" });
    await opened.cloud.publish(await world.distribution.image(next, []), world.owner);
    await computer.update(opened.login, spaceId, "notes", next);
    await reloading;
    const after = await listener.fetch(new Request(page, { headers: navigate }));

    // serve the frame at its revision, then sign it in at Home again for the next one
    expect({
        before: before.status,
        after: [after.status, new URL(header(after, "location")).pathname],
    }).toEqual({
        before: 200,
        after: [302, OriginPath.authorize],
    });
});

test("count the requests to the universe of an app's page", async () => {
    // install tasks, trusted to run in Home's page, and sign in at Home
    const opened = await openHome();
    const { id } = await installTasks(opened);
    const stack = await opened.computer.installations(opened.login, opened.spaceId);
    await stack.installation.update({ scope: opened.spaceId, id, trust: "trusted" });
    const { universe, simulation } = opened.computer.world;
    const home = await TestHome.signIn(opened, await universe.signIn(OWNER_EMAIL));

    // load the app's page as a browser does, listing the requests it waits for
    const outside = new Set([universe.origin, opened.computer.machine.origin]);
    const load = async () => {
        const before = simulation.telemetry.spans.length;
        const response = await home.fetch("/tasks/board", { headers: DOCUMENT });
        const page = await response.text();
        const requests = simulation.telemetry.spans
            .slice(before)
            .map(({ attributes }) => attributes["url.full"])
            .filter((url) => typeof url === "string")
            .map((url) => new URL(url))
            .filter(({ origin }) => outside.has(origin))
            .map(({ pathname }) => pathname);

        return { mounts: page.split(`id="${MOUNT_ELEMENT}">`).length - 1, requests };
    };
    const first = await load();
    const used = await load();
    await simulation.sleep(TOKEN_LIFETIME_MILLISECONDS);
    const later = await load();

    // expect the first opening to give the app its grant, and no request once the space follows it
    const token = "/oauth/oauth2/token";
    const silent = { mounts: 1, requests: [] };
    expect({ first, used, later }).toEqual({
        first: { mounts: 1, requests: [token, token] },
        used: silent,
        later: silent,
    });
});

test("end a page with its browser's sign-in", async () => {
    // open Home in a browser of its owner
    const served = await openHome();
    const { computer } = served;
    const { owner } = computer.world;
    const first = await TestVisit.open(served, OWNER_EMAIL);
    const out = await first.end(() => first.browser.issuer.signOut());

    // sign in again, then sign the others out from a browser that stays signed in
    await first.navigate(`${first.origin}/`);
    const other = await TestVisit.open(served, OWNER_EMAIL);
    const others = await first.end(async () => {
        const sessions = await other.browser.objects.session.findMany({
            scope: owner.id,
            where: { revokedAt: { isNull: true } },
            orderBy: { createdAt: "desc" },
        });
        await other.browser.objects.session.revokeOthers({
            userId: owner.id,
            id: nth(sessions, 0).id,
        });
    });

    // sign out of a page bound to a client
    await bindClient(other, computer.device.environment);
    const bound = await other.end(() => other.browser.issuer.signOut());

    const ended = ["open", "/oauth/oauth2/authorize"];
    expect({ out, others, bound }).toEqual({ out: ended, others: ended, bound: ended });
});

test("end a page with its client, its grant and its person", async () => {
    // open Home in browsers of its owner, one bound to a client, and of a visitor
    const served = await openHome();
    const { computer, spaceId } = served;
    const { owner, universe } = computer.world;
    const { database } = await computer.machine.space(spaceId);
    const account = owner.client(accountPackage);
    const bound = await TestVisit.open(served, OWNER_EMAIL);
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const guest = await universe.signIn("guest@example.test");
    const guesting = await TestVisit.open(served, guest.email);

    // revoke the client
    const id = await bindClient(bound, computer.device.environment);
    const client = await bound.end(() => account.client.revoke({ scope: owner.id, id }));

    // let Home's grant lapse
    const { id: home } = present(
        await stackObject.Installation.find(database, spaceId, HOME_INSTALLATION, "launchable"),
        "Home's installation",
    );
    const delegate = principal.installation.reference(spaceId, home);
    const where = { delegate: Subject.object(delegate), scope: owner.id };
    const read = async () =>
        present(await database.snapshot().read(accessGrant).findFirst({ where }), "Home's grant");
    const { permissions } = await read();
    const lapse = await visit.end(async () => {
        // give it a token's lifetime, then wait it out
        await owner.client(objectPackage).grant.merge({
            scope: owner.id,
            delegate,
            permissions,
            expiresAt: computer.machine.clock.now() + TOKEN_LIFETIME_MILLISECONDS,
        });
        await computer.world.simulation.sleep(TOKEN_LIFETIME_MILLISECONDS);
    });
    await visit.navigate(`${visit.origin}/`);

    // revoke Home's grant
    const given = await read();
    const grant = await visit.end(() =>
        owner.client(objectPackage).grant.revoke({ scope: owner.id, id: given.id }),
    );

    // suspend the person, whose sessions leave the space
    const operator = await universe.elevate(await universe.operator());
    const suspend = await guesting.end(() =>
        operator.client(accountPackage).user.suspend({ id: guest.id }),
    );
    const left = await database
        .snapshot()
        .read(accountObject.spaceSession.table)
        .findMany({
            where: { scope: guest.id },
        });

    const ended = ["open", "/oauth/oauth2/authorize"];
    expect({ client, lapse, grant, suspend, left }).toEqual({
        client: ended,
        lapse: ended,
        grant: ended,
        suspend: ended,
        left: [],
    });
});

test("treat a cookie that is no session as signed out", async () => {
    // open Home, then store a cookie the space signed with other claims
    const served = await openHome();
    const { computer, spaceId } = served;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const signer = new OriginSigner(await computer.machine.space(spaceId));
    const other = await signer.sign(schema.looseObject({}), {
        sub: computer.world.owner.id,
        credential: Identifier.create("session", computer.environment),
        exp: Math.floor(computer.machine.clock.now() / 1000) + 60,
    });
    visit.store(other);
    const list = await visit.run(visit.origin, spaceId, stackObject.installation, "list", {});
    const page = await visit.load();

    // sign in again at the issuer, whose session needs no code
    const { mail } = computer.world.universe;
    const mailed = (await mail.codes()).length;
    await visit.navigate(`${visit.origin}/`);
    const again = await visit.load();
    const codes = (await mail.codes()).length - mailed;
    expect({ list, page, again, codes }).toEqual({
        list: "SESSION_UNAUTHENTICATED",
        page: "/oauth/oauth2/authorize",
        again: "open",
        codes: 0,
    });
});

test("end a page's connection after its sign-in", async () => {
    // connect Home to its space, then sign out
    const served = await openHome();
    const { simulation } = served.computer.world;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const connection = connectPage(served, visit, served.spaceId);
    const list = () => connection.run(stackObject.installation, "list", {});
    const before = await refusal(list());
    await visit.browser.issuer.signOut();
    await simulation.sleep(TOKEN_LIFETIME_MILLISECONDS);
    expect({ before, after: await refusal(list()) }).toEqual({
        before: "done",
        after: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's grant or sign-in ended",
        ],
    });
});

test("leave out an app its person may no longer open", async () => {
    // share a space with a trusted app, and open the app in the visitor's page
    const served = await openHome();
    const { computer, spaceId } = served;
    const { owner, universe, simulation } = computer.world;
    const { id } = await installTasks(served);
    const stack = await computer.installations(served.login, spaceId);
    await stack.installation.update({ scope: spaceId, id, trust: "trusted" });
    const person = await universe.signIn("viewer@example.test");
    const objects = owner.client(objectPackage);
    const shared = await objects.relationship.touch({
        object: accountObject.space.reference(owner.account, spaceId),
        role: Role.VIEWER,
        subject: person.subject,
    });
    await simulation.sleep(ARRIVAL_MILLISECONDS);
    const visit = await TestVisit.open(served, person.email);
    const { origin } = visit;
    await visit.navigate(`${origin}${OriginPath.request}?installation=tasks&return=/tasks/board`);
    const mounts = async () => {
        const page = new Request(`${origin}/tasks/board`, { headers: DOCUMENT });
        const document = await visit.fetch(page);
        const text = await document.text();

        return [document.status, text.split(`id="${MOUNT_ELEMENT}">`).length - 1];
    };
    const before = await mounts();

    // take the space from the visitor, whose grant to the app stands
    await objects.relationship.delete({ scope: owner.account, id: shared.id });
    await simulation.sleep(ARRIVAL_MILLISECONDS);
    expect({ before, after: await mounts() }).toEqual({ before: [200, 1], after: [200, 0] });
});

test("answer a page before the space serves", async () => {
    // open Home, then put its space to sleep, holding the workload of its next start
    const served = await openHome();
    const { simulation, universe } = served.computer.world;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const serve = pauseServing();
    const idle = vi.spyOn(SpacePartition.prototype, "isIdle").mockReturnValue(true);
    onTestFinished(() => idle.mockRestore());
    const isAsleep = await served.computer.machine.partitions.evict(served.spaceId);

    // call the space, whose answer waits until it serves
    const settled: string[] = [];
    const list = visit
        .run(visit.origin, served.spaceId, stackObject.installation, "list", {})
        .then((outcome) => settled.push(outcome));

    // load the page meanwhile, listing the requests it sends the universe
    const before = simulation.telemetry.spans.length;
    const page = await visit.load();
    const requests = simulation.telemetry.spans
        .slice(before)
        .map(({ attributes }) => attributes["url.full"])
        .filter((url) => typeof url === "string")
        .filter((url) => new URL(url).origin === universe.origin);
    const waiting = [...settled];
    serve();
    await list;
    expect({ isAsleep, page, requests, waiting, settled }).toEqual({
        isAsleep: true,
        page: "open",
        requests: [],
        waiting: [],
        settled: ["done"],
    });
});

test("open pages after a release, leaving out an app that cannot change its tables", async () => {
    // open an app in Home, which follows the distribution
    const served = await openHome();
    const { computer, spaceId } = served;
    const { distribution, simulation, universe } = computer.world;
    await installTasks(served);
    const home = await TestHome.signIn(served, await universe.signIn(OWNER_EMAIL));
    const { origin, cookie } = await home.frame("tasks", "/board");
    const { database } = await computer.machine.space(spaceId);
    const { packageId } = present(
        await stackObject.Installation.find(database, spaceId, HOME_INSTALLATION, "launchable"),
        "Home's installation",
    );

    // restart on Home's next release, refusing its change of the tables
    const refused = InstallationError.of(
        "PLAN_BLOCKED",
        "cannot apply database 'main': missing conversion",
    );
    const plan = vi.spyOn(DatabaseHandle, "plan");
    onTestFinished(() => plan.mockRestore());
    plan.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
    const bundle = await distribution.with(packageId, "2099.1.0");
    const restarted = await computer.restart({ bundle });
    await restarted.ready(spaceId);

    // load the app with its session from before, listing its requests to the universe
    const before = simulation.telemetry.spans.length;
    const app = await restarted.computer.fetch(
        new Request(`${origin}/board`, { headers: { cookie, ...FRAME } }),
    );
    const view = await viewOf(app);
    const requests = simulation.telemetry.spans
        .slice(before)
        .map(({ attributes }) => attributes["url.full"])
        .filter((url) => typeof url === "string")
        .filter((url) => new URL(url).origin === universe.origin);

    // load Home, which the space leaves out
    const page = await restarted.computer.fetch(
        new Request(`${home.origin}/`, { headers: { cookie: home.cookie, ...DOCUMENT } }),
    );
    const text = await page.text();
    const [, title, description] = /<h1>(.*?)<\/h1>\n<p>(.*?)<\/p>/u.exec(text) ?? [];
    restarted.takeRefusals();
    expect({ view, requests, home: [page.status, title, description] }).toEqual({
        view: "board",
        requests: [],
        home: [
            412,
            "This app cannot open its data",
            "The new version does not fit the data in this space. The data stays as it was.",
        ],
    });
});

test("open the first page of a space an earlier engine stored", async () => {
    // open an app in Home, then put its space to sleep
    const served = await openHome();
    await installTasks(served);
    const home = await TestHome.signIn(
        served,
        await served.computer.world.universe.signIn(OWNER_EMAIL),
    );
    const { origin, cookie } = await home.frame("tasks", "/board");
    const serve = pauseServing();
    const idle = vi.spyOn(SpacePartition.prototype, "isIdle").mockReturnValue(true);
    onTestFinished(() => idle.mockRestore());
    await served.computer.machine.partitions.evict(served.spaceId);

    // store its database without the sessions, as the earlier engine, before this one opens it
    const migrate = vi.spyOn(SqliteDatabase.prototype, "migrate");
    onTestFinished(() => migrate.mockRestore());
    const original = present(migrate.getMockImplementation(), "the database's method");
    const { table } = accountObject.spaceSession;
    const dropped: string[] = [];
    migrate.mockImplementation(async function (this: SqliteDatabase, tables, options) {
        if (dropped.length === 0 && options.scope === served.spaceId && tables.includes(table)) {
            const earlier = await original.call(
                this,
                tables.filter((each) => each !== table),
                { ...options, purged: [accountPackage.id] },
            );
            dropped.push(earlier.steps.at(-1)?.target ?? "");
        }

        return await original.call(this, tables, options);
    });

    // load the app before the space serves, whose sessions only the universe has
    const answer = await served.computer.computer.fetch(
        new Request(`${origin}/board`, { headers: { cookie, ...FRAME } }),
    );
    const view = await viewOf(answer);
    serve();
    await served.computer.ready(served.spaceId);
    expect({ view, dropped }).toEqual({
        view: "board",
        dropped: [`table/${table[TABLE].sqlName}`],
    });
});

test("answer a call to an app and a page while the space starts", async () => {
    // open Home and an app, then put their space to sleep, pausing its next start
    const served = await openHome();
    const { computer, login, spaceId } = served;
    await installTasks(served);
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const session = await computer.device.session(login);
    const place = accountObject.PlacementEndpoint.host(await computer.device.locate(spaceId));
    const serve = pauseServing();
    const idle = vi.spyOn(SpacePartition.prototype, "isIdle").mockReturnValue(true);
    onTestFinished(() => idle.mockRestore());
    await computer.machine.partitions.evict(spaceId);

    // create a task, whose call waits for the start
    const creating = session
        .client(tasksPackage, place)
        .task.create({ spaceId, title: "Launch" })
        .then(({ title }) => title);
    const page = await visit.load();
    serve();
    expect({ page, title: await creating }).toEqual({ page: "open", title: "Launch" });
});

test("refuse a page whose space fails to start", async () => {
    // open Home, then put its space to sleep, failing its next start
    const served = await openHome();
    const { machine } = served.computer;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const failure = Promise.withResolvers<never>();
    const serve = vi.spyOn(SpacePartition.prototype, "serve").mockReturnValue(failure.promise);
    onTestFinished(() => serve.mockRestore());
    const idle = vi.spyOn(SpacePartition.prototype, "isIdle").mockReturnValue(true);
    onTestFinished(() => idle.mockRestore());
    await machine.partitions.evict(served.spaceId);

    // fail the start while the page reads its space, whose volume then closes
    const link = vi.spyOn(SpacePartition.prototype, "link");
    onTestFinished(() => link.mockRestore());
    const original = present(link.getMockImplementation(), "the partition's method");
    link.mockImplementation(async function (this: SpacePartition, image) {
        failure.reject(new TypeError("missing workload"));
        await this.start().catch(() => undefined);

        return await original.call(this, image);
    });
    const failed = await visit.load();

    // start it at the next page
    serve.mockRestore();
    link.mockRestore();
    const again = await visit.load();
    served.computer.takeRefusals();
    served.computer.world.telemetry.take();
    expect({ failed, again }).toEqual({ failed: "failed 503", again: "open" });
});

test("open a page from the rows a space has, checking each call", async () => {
    // open Home, then cut its computer off, sign out, and load the page again
    const served = await openHome();
    const { computer, spaceId } = served;
    const { simulation } = computer.world;
    const { network } = simulation;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const list = () => visit.run(visit.origin, spaceId, stackObject.installation, "list", {});
    network.isolate(computer.node);
    await visit.browser.issuer.signOut();
    const soon = { page: await visit.load(), list: await list() };

    // wait until the space no longer trusts its rows for a call
    await simulation.sleep(LAG_MILLISECONDS - HEARTBEAT_MILLISECONDS - 1);
    const within = { page: await visit.load(), list: await list() };
    await simulation.sleep(HEARTBEAT_MILLISECONDS + 1);
    const late = { page: await visit.load(), list: await list() };

    // connect it again, which brings the sign-out
    network.rejoin(computer.node);
    await simulation.sleep(ARRIVAL_MILLISECONDS);
    const again = { list: await list(), page: await visit.load() };
    computer.takeRefusals();
    expect({ soon, within, late, again }).toEqual({
        soon: { page: "open", list: "done" },
        within: { page: "open", list: "done" },
        late: { page: "open", list: "SERVICE_UNAVAILABLE" },
        again: { list: "SESSION_UNAUTHENTICATED", page: "/oauth/oauth2/authorize" },
    });
});

test("require the sign-in's assurance of a page's calls", async () => {
    // open an organization's Home and an app its owner lets act with every permission in the space
    const home = await openHome();
    const { computer } = home;
    const { owner, simulation } = computer.world;
    const { payer: accountId } = await owner.client(accountPackage).organization.create({
        name: "Acme",
        handle: "acme",
        regionId: "eu",
    });
    const spaceId = accountObject.Account.home(accountId);
    const served = { ...home, spaceId, address: "@acme" };
    const build = await tasksBuild(computer.environment.crypto, delegatedTasksPackage);
    const { id } = await install(served, build, "tasks");
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    await visit.enroll();
    const app = await originOf(served, "tasks");
    await visit.navigate(`${app}${OriginPath.request}?installation=tasks&return=/board`);

    // delete the app with its data from its page, and the space from Home
    const purge = () =>
        visit.run(app, spaceId, stackObject.installation, "purge", { scope: spaceId, id });
    const remove = () =>
        visit.run(visit.origin, accountId, accountObject.space, "delete", {
            accountId,
            id: spaceId,
        });

    // call once the sign-in is older than the calls accept
    await simulation.sleep(sudo.maxAge);
    const before = { delete: await remove(), purge: await purge() };

    // sign in freshly as each refusal asks, then call again
    const asked = new URLSearchParams({
        assurance: String(sudo.assurance),
        "max-age": String(sudo.maxAge),
        return: "/board",
    });
    await visit.navigate(`${app}${OriginPath.request}?${asked.toString()}`);
    const after = { purge: await purge(), delete: await remove() };
    expect({ before, after }).toEqual({
        before: { delete: "ASSURANCE_UNAUTHENTICATED", purge: "ASSURANCE_UNAUTHENTICATED" },
        after: { purge: "done", delete: "done" },
    });
});

test("refuse a page of a suspended account", async () => {
    // open Home, then suspend the person whose account the space belongs to
    const served = await openHome();
    const { owner, universe } = served.computer.world;
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const operator = await universe.elevate(await universe.operator());
    const suspended = await visit.end(() =>
        operator.client(accountPackage).user.suspend({ id: owner.id }),
    );
    expect(suspended).toEqual(["open", "failed 404"]);
});

test("follow a suspended person again, whose account left the space", async () => {
    // open Home, then suspend the person whose account the space belongs to
    const served = await openHome();
    const { computer, spaceId } = served;
    const { owner, simulation, universe } = computer.world;
    const { network } = simulation;
    const operator = await universe.elevate(await universe.operator());
    await operator.client(accountPackage).user.suspend({ id: owner.id });
    await simulation.sleep(ARRIVAL_MILLISECONDS);

    // connect the computer again, which opens each follow again
    network.isolate(computer.node);
    await simulation.sleep(HEARTBEAT_MILLISECONDS);
    network.rejoin(computer.node);
    await simulation.sleep(HEARTBEAT_MILLISECONDS);

    // expect no account, and no failure, which the world refuses at its end
    const { database } = await computer.machine.space(spaceId);
    const { table } = accountObject.account;
    const account = await database
        .snapshot()
        .read(table)
        .findFirst({ where: { id: owner.account } });
    expect(account).toBeUndefined();
});

test("authenticate a person as the universe does", async () => {
    // ask the universe too at each answer of the space
    const served = await openHome();
    const { verifier, clock } = served.computer.machine;
    const answers: { readonly space: Authentication; readonly universe: Authentication }[] = [];
    const act = vi.spyOn(Gateway.prototype, "act");
    onTestFinished(() => act.mockRestore());
    const original = present(act.getMockImplementation(), "the gateway's method");
    act.mockImplementation(async function (this: Gateway, acting, asked, target) {
        const space = await original.call(this, acting, asked, target);
        const universe = await verifier.verify(await this.exchange(acting, asked, target), {
            audience: target.audience,
            ...(target.scope === undefined ? {} : { partition: target.scope }),
            now: clock.now(),
        });
        answers.push({ space, universe });

        return space;
    });

    // load the owner's Home
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const loaded = await visit.load();

    // expect the same callers with the same assurance for as long
    expect({ loaded, space: answers.map(({ space }) => described(space)) }).toEqual({
        loaded: "open",
        space: answers.map(({ universe }) => described(universe)),
    });
    expect(answers.map(({ space }) => space.credential.kind)).toEqual(
        answers.map(() => "installation"),
    );
});

test("open an address signed in at its space's origin", async () => {
    // resolve Home's start to its page at the space's origin, signed in from the device's login
    const opened = await openHome();
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const session = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        path: "/",
    });
    const { url } = await device.url(session, address);

    // visit it without any cookie, then load the page it sends to with the cookie it sets
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const document = await listener.fetch(
        new Request(page.href, { headers: { cookie, ...DOCUMENT } }),
    );

    // expect the space's origin to sign the visit in, drop the token, and serve the shell
    expect({
        origin: page.origin,
        token: page.searchParams.has(TOKEN_PARAMETER),
        statuses: [exchanged.status, document.status],
    }).toEqual({
        origin: await spaceOriginOf(opened),
        token: false,
        statuses: [303, 200],
    });
});

test("open another person's home as its collaborator", async () => {
    // sign a collaborator up
    const opened = await openHome();
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const collaborator = await opened.computer.signIn("collaborator@example.test");
    const session = await device.session(collaborator.id);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        path: "/",
    });
    const asked: ConsentRequest[] = [];
    const { url } = await device.url(session, address, {
        decide: async (detail) => {
            asked.push(detail);

            return "approve";
        },
    });

    // visit the owner's Home
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const document = await listener.fetch(
        new Request(page.href, { headers: { cookie, ...DOCUMENT } }),
    );

    // read the Home installation as the collaborator
    const place = await device.locate(opened.spaceId);
    const stack = session.client(installationPackage, accountObject.PlacementEndpoint.host(place));
    const [seen] = await stack.installation.findMany({
        scope: opened.spaceId,
        where: { name: HOME_INSTALLATION },
    });

    // serve the owner's shell to the collaborator
    expect({ origin: page.origin, statuses: [exchanged.status, document.status] }).toEqual({
        origin: await spaceOriginOf(opened),
        statuses: [303, 200],
    });

    // ask them nothing, as Home does nothing outside the owner's space for them
    expect(asked).toEqual([]);

    // show the name without the source
    expect({ name: seen?.name, source: seen?.source ?? null }).toEqual({
        name: HOME_INSTALLATION,
        source: null,
    });
});

test("load a revoked session's page as a visitor", async () => {
    // sign in at the space's origin from the device's login
    const opened = await openHome();
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const session = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        path: "/",
    });
    const { url } = await device.url(session, address);
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const load = () => listener.fetch(new Request(page.href, { headers: { cookie, ...DOCUMENT } }));
    const before = await load();

    // sign out at the universe
    await device.signOut(await device.row(opened.login));
    await opened.computer.world.simulation.sleep(TOKEN_LIFETIME_MILLISECONDS);
    const after = await load();
    const [delay, target] = header(after, "refresh").split("; url=");
    const authorize = new URL(present(target, "the page's next address"));

    // expect a signed-in page, then a page that clears the browser and moves on to sign in
    const cookies = after.headers
        .getSetCookie()
        .map((each) => present(each.split("=")[0], "a cookie's name").replace(STATE, "<state>"));
    expect([
        before.status,
        after.status,
        after.headers.get("location"),
        delay,
        `${authorize.origin}${authorize.pathname}`,
        after.headers.get("clear-site-data"),
        cookies,
    ]).toEqual([
        200,
        200,
        null,
        "0",
        `${opened.computer.world.universe.origin}/oauth/oauth2/authorize`,
        '"cache", "storage"',
        [
            `destack-sign-in-<state>-${page.port}`,
            `destack-sign-in-<state>-${page.port}.1`,
            `destack-session-${page.port}`,
            `destack-session-${page.port}.1`,
        ],
    ]);
});
test("open a second space's shell at its origin", async () => {
    // install a board with a German catalog in a second space
    const opened = await openSecond(await openHome());
    const text = `{"package":"${BOARD.id}","locale":"de","messages":{}}\n`;
    const board = await TestViewBuild.of(
        BOARD,
        {},
        { files: new Map([["locale/de.json", new TextEncoder().encode(text)]]) },
        opened.computer.environment.crypto,
    );
    await install(opened, board, "board");

    // resolve Home's start in it, signed in from the device's login
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const session = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        path: "/",
    });
    const { url } = await device.url(session, address);
    const { telemetry } = opened.computer.world.simulation;
    const before = telemetry.logs.length;

    // visit it, then load the page it sends to with the cookie it sets
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const document = await listener.fetch(
        new Request(page.href, { headers: { cookie, ...DOCUMENT } }),
    );
    const body = await document.text();
    const json = new RegExp(
        `<script type="application/json" id="${CONTEXT_ELEMENT}">(.*?)</script>`,
        "su",
    );
    const context = ViewContext.parse(
        JSON.parse(present(json.exec(body)?.[1], "the page's context")),
    );

    // read the view failures the origin recorded, each with its reason and message
    const failed = telemetry.logs
        .slice(before)
        .filter((record) => record.eventName === "destack.view.failed")
        .map((record) => [
            record.attributes["destack.error.reason"],
            record.attributes["error.message"],
        ]);

    // expect the second space's origin to sign the visit in and send the shell's document
    expect({
        origin: page.origin,
        statuses: [exchanged.status, document.status],
        page: [context.address, context.view],
        catalogs: context.catalogs.filter((path) => path.includes(BOARD.id)),
        failed,
    }).toEqual({
        origin: await spaceOriginOf(opened),
        statuses: [303, 200],
        page: [opened.address, "start"],
        catalogs: [`locale/${BOARD.id}/de.json`],
        failed: [],
    });
});
test("serve notes' origin by session", async () => {
    // install notes in the owner's home
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const listener = computer.computer;
    const build = await notesBuild(computer.environment.crypto);
    const installation = await install(opened, build, "notes");
    const image = await computer.world.distribution.image(build);
    const link = await (await computer.machine.space(spaceId)).link(image);
    const port = new URL(await computer.device.origin()).port;
    const origin = `http://${notesLabel(opened.address)}.space.localhost:${port}`;
    const name = new OriginCookie(SESSION_COOKIE, new URL(origin)).name;
    const navigate = DOCUMENT;

    // serve the page without a cookie to an anonymous visitor, and take their telemetry
    const unopened = await listener.fetch(new Request(`${origin}/home`));
    const telemetry = await listener.fetch(
        new Request(`${origin}${OriginPath.telemetry}/v1/traces`, {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: "{}",
        }),
    );

    // refuse a launch with a forged token and a fetch with a session cookie the space did not sign
    const forgedToken = await listener.fetch(new Request(`${origin}/home?token=forged`));
    const forgedSession = await listener.fetch(
        new Request(`${origin}/home`, { headers: { cookie: `${name}=forged` } }),
    );

    // send a page load with that cookie, as an earlier universe's, to the app's address in Home
    const foreign = await listener.fetch(
        new Request(`${origin}/`, {
            headers: { cookie: `${name}=forged`, ...navigate },
        }),
    );

    // send a frame with that cookie to sign in at Home without a page
    const framed = await listener.fetch(
        new Request(`${origin}/home`, {
            headers: {
                cookie: `${name}=forged`,
                "sec-fetch-mode": "navigate",
                "sec-fetch-dest": "iframe",
            },
        }),
    );

    // send a page load of a view and its path with no session there too, without the launch's host
    const loaded = await listener.fetch(
        new Request(`${origin}/editor/groceries?host=x&tab=2`, { headers: navigate }),
    );

    // load the shell with no session, and sign the owner in at the issuer
    const start = await spaceOriginOf(opened);
    const signedOut = await listener.fetch(new Request(`${start}/`, { headers: navigate }));
    const authorize = new URL(header(signedOut, "location"));
    const attempt = firstCookie(signedOut);
    const back = new URL(
        await computer.world.universe.approve(authorize.href, computer.world.owner),
    );

    // complete the sign-in, granting Home its own grant without a consent
    const completed = await listener.fetch(
        new Request(back.href, { headers: { cookie: attempt } }),
    );
    const state = back.searchParams.get("state");

    // load Home's page as the owner
    const cookie = firstCookie(completed);
    const page = await listener.fetch(
        new Request(new URL(header(completed, "location"), start).href, {
            headers: { cookie, ...navigate },
        }),
    );

    const space = SpaceOrigin.format(SpaceAddress.origin(opened.address));

    expect({
        unopened: [unopened.status, await contextOf(unopened)],
        telemetry: await summary(telemetry),
        forgedToken: forgedToken.status,
        forgedSession: [...(await summary(forgedSession)), ...forgedSession.headers.getSetCookie()],
        foreign: [foreign.status, header(foreign, "location")],
        framed: [framed.status, new URL(header(framed, "location")).pathname],
        loaded: [loaded.status, header(loaded, "location")],
        signedOut: signedOut.status,
        client: [
            authorize.origin + authorize.pathname,
            [...authorize.searchParams.keys()],
            authorize.searchParams.get("client_id"),
        ],
        back: back.origin + back.pathname,
        completed: [
            completed.status,
            header(completed, "location"),
            completed.headers.getSetCookie().slice(-2),
        ],
        page: [page.status, await viewOf(page)],
    }).toEqual({
        unopened: [
            200,
            {
                installation: { id: installation.id, name: installation.name },
                space: spaceId,
                account: computer.world.owner.account,
                address: `@${computer.world.owner.handle}`,
                view: "home",
                build: image,
                link,
                base: "",
                root: "",
                universe: computer.world.universe.origin,
                catalogs: [],
                locale: "en",
                timeZone: "UTC",
                user: ANONYMOUS,
            },
        ],
        telemetry: [200, "{}"],
        forgedToken: 401,
        forgedSession: [
            ...answered(
                "UNAUTHORIZED",
                "SESSION_UNAUTHENTICATED",
                401,
                "authentication required: the origin's session is invalid or expired",
            ),
            `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            `${name}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        ],
        foreign: [303, `https://${space}.destack.space/notes`],
        framed: [302, OriginPath.authorize],
        loaded: [303, `https://${space}.destack.space/notes/editor/groceries?tab=2`],
        signedOut: 302,
        client: [
            `${computer.world.universe.origin}/oauth/oauth2/authorize`,
            ["client_id", "request_uri"],
            start,
        ],
        back: `${start}${OriginPath.callback}`,
        completed: [
            303,
            "/",
            [
                `destack-sign-in-${state}-${port}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
                `destack-sign-in-${state}-${port}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            ],
        ],
        page: [200, "start"],
    });
});
test("complete two sign-ins one origin starts at once", async () => {
    // start two sign-ins at the space's origin, as two frames of one page do
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    const start = await spaceOriginOf(opened);
    const started = [
        await listener.fetch(new Request(`${start}/`, { headers: DOCUMENT })),
        await listener.fetch(new Request(`${start}/`, { headers: DOCUMENT })),
    ];

    // keep each attempt's cookie by its name, as the browser does
    const jar = new Map(
        started.map((response) => {
            const cookie = firstCookie(response);

            return [nth(cookie.split("="), 0), cookie];
        }),
    );
    const cookie = [...jar.values()].join("; ");

    // return from the issuer for both attempts
    const returned = await Promise.all(
        started.map(async (response) => {
            const back = await computer.world.universe.approve(
                header(response, "location"),
                computer.world.owner,
            );

            return await listener.fetch(new Request(back, { headers: { cookie } }));
        }),
    );

    // complete both, granting Home its own grant, neither losing its attempt to the other
    expect(returned.map((response) => [response.status, header(response, "location")])).toEqual([
        [303, "/"],
        [303, "/"],
    ]);
});

test("complete a sign-in at a second space's origin", async () => {
    // start a sign-in at the second space's origin
    const opened = await openSecond(await openHome());
    const { computer } = opened;
    const listener = computer.computer;
    const start = await spaceOriginOf(opened);
    const started = await listener.fetch(new Request(`${start}/`, { headers: DOCUMENT }));
    const cookie = firstCookie(started);

    // return from the issuer with the owner's approval
    const back = await computer.world.universe.approve(
        header(started, "location"),
        computer.world.owner,
    );
    const returned = await listener.fetch(new Request(back, { headers: { cookie } }));

    // expect the sign-in to complete
    expect([returned.status, header(returned, "location")]).toEqual([303, "/"]);
});

test("retain sessions across restarts", async () => {
    // open the start page, then restart the computer serving the home
    const home = await openHome();
    const page = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            path: "/",
        }),
    );
    const restarted = await home.computer.restart();
    await restarted.ready(home.spaceId);

    // request the document and list the space's installations with the cookie from before the restart
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("cookie", page.cookie);
        headers.set("sec-fetch-site", "same-origin");
        headers.set("host", new URL(page.origin).host);

        return restarted.computer.fetch(new Request(request, { headers }));
    };
    const location = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const document = await send(new Request(location));
    await document.body?.cancel();
    const objects = ObjectCollection.http(
        installationPackage,
        {
            url: `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installationPackage.id)}`,
            fetch: send,
        },
        restarted.environment,
    );
    const installations = await objects.installation.findMany({ scope: home.spaceId });

    // launch the start page afresh after the restart from the browser keeping its cookie, as a window the desktop restores does
    const login = await restarted.device.session(home.login);
    const launched = await launch(
        restarted.device,
        login,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            path: "/",
        }),
    );
    const exchanged = await restarted.computer.fetch(
        new Request(launched.url, { headers: { cookie: page.cookie } }),
    );
    await exchanged.body?.cancel();

    expect({
        exchanged: exchanged.status,
        document: document.status,
        installations: installations.map((row) => row.name).toSorted(),
    }).toEqual({
        exchanged: 303,
        document: 200,
        installations: SPACE_INSTALLATIONS,
    });
});
test("scope the start page and bind clients", async () => {
    // open the start page, whose grant lists the space's installations and gives the owner's settings
    const home = await openHome();
    const { owner } = home.computer.world;
    const page = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            path: "/",
        }),
    );
    const below = (packageId: PackageId) => ({
        url: `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(packageId)}`,
        fetch: (request: Request) => {
            // send the page's own host, as a browser does
            const headers = new Headers(request.headers);
            headers.set("host", new URL(page.origin).host);

            return page.fetch(new Request(request, { headers }));
        },
    });
    const stack = ObjectCollection.http(
        installationPackage,
        below(installationPackage.id),
        home.computer.environment,
    );

    // list the applied and the enabled installations
    const listed = await stack.installation.findMany({ scope: home.spaceId });
    const applied = listed.filter((row) =>
        stackObject.Installation.isApplied({
            conditions: present(row.conditions, "the installation's conditions"),
            generation: present(row.generation, "the installation's generation"),
        }),
    );
    const installations = await stack.installation.findMany({
        scope: home.spaceId,
        where: { status: "enabled" },
    });

    // push revoking the owner's client over the page's connection to the universe, which the start page's grant does not allow
    const launching = schema.identifier("client").parse(page.signedIn.row.client.id);
    const call = accountObject.client.call("revoke", {
        ...accountObject.client.target({ scope: user.identifier(owner.id), id: launching }),
    });
    const universe = page.connect(owner.id, { mount: ScopePath.of(owner.id) });
    const pushed = await universe.store
        .push({
            scope: owner.id,
            mutations: [{ id: RequestId.create(home.computer.environment), calls: [call] }],
        })
        .then(
            () => undefined,
            (error: unknown) => CallError.of(error)?.toJSON(),
        );

    // send a part of a file to the universe, whose write would decide where it may go
    const bytes = new Uint8Array(PART_BYTES).fill(7);
    const files = `${ScopePath.of(owner.id)}${PackageMount.path(accountPackage.id)}/store/file`;
    const digest = await Digest.of(bytes, home.computer.environment.crypto);
    const sent = await page.fetch(
        new Request(`${page.origin}${files}/${digest}`, { method: "PUT", body: bytes }),
    );
    const part = ObjectFilePart.parse(await sent.json());

    // install the tasks and open their board beside the start page
    await installTasks(home);
    const board = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "tasks",
            path: "/board",
        }),
    );

    // register a browser client from the start page, granted it, then from the board, granted none
    const { environment } = home.computer.device;
    const person = (await home.computer.device.session(home.login)).credential.subject.id;
    const client = Identifier.create("client", environment);
    const registered = await registerClient(page, client);
    const refused = await registerClient(board, Identifier.create("client", environment));

    // register the client's key from the start page
    const { pair } = await KeyPair.generate(environment.crypto);
    const now = () => environment.clock.now();
    const keyed = await page.fetch(
        new Request(`${page.origin}${OriginPath.session}/key`, {
            method: "POST",
            body: JSON.stringify({
                client,
                publicKey: pair.publicKey,
                proof: await Proof.sign(
                    pair.privateKey,
                    pair.publicKey,
                    client,
                    now(),
                    environment,
                ),
            }),
        }),
    );

    // bind with a proof of the bind request, and with one of another request
    const url = `${page.origin}${OriginPath.session}/bind`;
    const bind = async (target: string) =>
        page.fetch(
            new Request(url, {
                method: "POST",
                headers: {
                    [PROOF_HEADER]: await Proof.sign(
                        pair.privateKey,
                        pair.publicKey,
                        client,
                        now(),
                        environment,
                        { method: "POST", url: target },
                    ),
                },
            }),
        );
    const bound = await bind(url);
    const cookie = nth(header(page.exchanged, "set-cookie").split(";"), 0);
    const location = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const document = await home.computer.computer.fetch(
        new Request(location, { headers: { cookie } }),
    );
    await document.body?.cancel();
    const elsewhere = await bind(`${page.origin}${OriginPath.session}/elsewhere`);

    // remove the client as the person, and bind again
    await page.session.client(accountPackage).client.revoke({
        scope: home.computer.world.owner.id,
        id: client,
    });
    const removed = await bind(url);

    // list each applied and each enabled installation, refuse the push at the universe as outside the grant, and bind the client
    expect({
        sent: [part.digest === digest, part.size],
        installations: installations.map((row) => row.name).toSorted(),
        applied: applied.map((row) => row.id).toSorted(),
        pushed,
        registered: [registered.status, await registered.json()],
        refused: await summary(refused),
        keyed: keyed.status,
        bound: [bound.status, await bound.json()],
        document: document.status,
        elsewhere: await summary(elsewhere),
        removed: await summary(removed),
    }).toEqual({
        sent: [true, PART_BYTES],
        installations: SPACE_INSTALLATIONS,
        applied: installations.map((row) => row.id).toSorted(),
        pushed: {
            defined: true,
            code: "FORBIDDEN",
            status: 403,
            reason: "GRANT_DENIED",
            domain: "@destack/object",
            message: `'revoke' on client '${launching}' is forbidden: outside grant '${page.grant.id}'`,
            data: {
                permission: accountObject.client.permission("revoke"),
                scope: owner.id,
                objectId: launching,
                grant: page.grant.id,
            },
        },
        registered: [201, { client }],
        refused: answered(
            "NOT_FOUND",
            "SCOPE_NOT_FOUND",
            404,
            `scope '${person}' not found`,
            "@destack/object",
        ),
        keyed: 200,
        bound: [200, { client }],
        document: 200,
        elsewhere: [
            400,
            JSON.stringify({
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: "key proof is for another request",
                reason: "PROOF_INVALID",
                domain: "@destack/identity",
            }),
        ],
        removed: [410, ""],
    });
});
