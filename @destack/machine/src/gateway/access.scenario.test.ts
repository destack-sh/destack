import type { ConsentRequest } from "@destack/account/authentication";
import { HOME_INSTALLATION } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { sudo } from "@destack/account/authentication";
import * as accountObject from "@destack/account/object";
import { type Authentication } from "@destack/access";
import { OriginPath } from "@destack/package";
import { present } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { TOKEN_PARAMETER, ViewAddress } from "@destack/view/declare";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { Gateway } from "./gateway.ts";
import {
    ARRIVAL_MILLISECONDS,
    DOCUMENT,
    openHome,
    install,
    header,
    firstCookie,
    spaceOriginOf,
    TestVisit,
    delegatedTasksPackage,
    originOf,
    tasksBuild,
} from "./test/origin.ts";
import { OWNER_EMAIL } from "../computer/test/index.ts";

/** How often a follow receives a page: every ten seconds, as the feed's heartbeat. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** A sign-in's state in its cookie name. */
const STATE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

/** Describe a caller with what decides over its credential. */
function described({ caller, credential }: Authentication) {
    const { audience, scope, verifiedAt, expiresAt, assurance } = credential;

    return { caller, audience, scope, verifiedAt, expiresAt, assurance };
}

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

test("tell the issuer which app asks for a fresh sign-in", async () => {
    // open an app of the owner's space
    const served = await openHome();
    const { computer } = served;
    const build = await tasksBuild(computer.environment.crypto, delegatedTasksPackage);
    await install(served, build, "tasks");
    const visit = await TestVisit.open(served, OWNER_EMAIL);
    const app = await originOf(served, "tasks");
    await visit.navigate(`${app}${OriginPath.request}?installation=tasks&return=/board`);

    // ask from the app's origin, from the app in Home, and from Home itself
    const review = async (origin: string, back: string) => {
        const query = new URLSearchParams({ assurance: "2", return: back });
        let next = `${origin}${OriginPath.request}?${query.toString()}`;
        while (!next.includes("request_uri")) {
            const answer = await visit.fetch(new Request(next, { headers: DOCUMENT }));
            await answer.body?.cancel();
            next = new URL(header(answer, "location"), next).href;
        }
        const uri = present(new URL(next).searchParams.get("request_uri"), "the request");
        const { packageId, space } = await visit.browser.issuer.authorization(uri).review();

        return [packageId, space];
    };
    const { title } = await computer.world.owner.client(accountPackage).space.get({
        scope: accountObject.Account.personal(computer.world.owner.id),
        id: served.spaceId,
    });
    expect([
        await review(app, "/board"),
        await review(visit.origin, "/tasks/board"),
        await review(visit.origin, "/home/settings"),
    ]).toEqual([
        [delegatedTasksPackage.id, title],
        [delegatedTasksPackage.id, title],
        [null, title],
    ]);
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
    act.mockImplementation(async function (this: Gateway, actor, subject, target) {
        const space = await original.call(this, actor, subject, target);
        const universe = await verifier.verify(await this.exchange(actor, subject, target), {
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
