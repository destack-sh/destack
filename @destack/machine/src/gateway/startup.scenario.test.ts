import { HOME_INSTALLATION } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { Role } from "@destack/access";
import { OriginPath } from "@destack/package";
import { present } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import { TABLE } from "@destack/db";
import { DatabaseHandle } from "@destack/db/database";
import { SqliteDatabase } from "@destack/db/sqlite";
import { InstallationError } from "@destack/installation/error";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { MOUNT_ELEMENT } from "@destack/view/declare";
import objectPackage from "@destack/object/package";
import { SpacePartition } from "../space/partition.ts";
import {
    ARRIVAL_MILLISECONDS,
    DOCUMENT,
    FRAME,
    openHome,
    installTasks,
    viewOf,
    TestHome,
    TestVisit,
    tasksPackage,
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
