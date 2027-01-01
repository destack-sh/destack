import { HOME_INSTALLATION } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import * as accountObject from "@destack/account/object";
import { accessGrant, principal } from "@destack/access";
import { OriginPath } from "@destack/package";
import { Subject } from "@destack/sync";
import { Identifier, nth, present, schema } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import { expect, refusal, test } from "@destack/test";
import {
    BUILD_PARAMETER,
    MOUNT_ELEMENT,
    RELOAD_EVENT,
    ViewAddress,
    ViewContext,
} from "@destack/view/declare";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import objectPackage from "@destack/object/package";
import { OriginSigner } from "./signer.ts";
import {
    notes,
    DOCUMENT,
    FRAME,
    notesBuild,
    openHome,
    install,
    installTasks,
    header,
    dataOf,
    eventsOf,
    contextOf,
    notesLabel,
    launch,
    TestHome,
    TestVisit,
    connectPage,
    bindClient,
} from "./test/origin.ts";
import { OWNER_EMAIL } from "../computer/test/index.ts";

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

    // follow the origin's stream while notes moves to its next release, then load the page again
    const reload = `${origin}${OriginPath.reload}`;
    const compare = async () => {
        const url = `${reload}?${BUILD_PARAMETER}=${loaded.link}`;
        const response = await listener.fetch(new Request(url));

        return { status: response.status, text: await response.text() };
    };
    const before = await compare();
    const reloading = listener.fetch(new Request(reload)).then((response) => response.text());
    const next = await notesBuild(computer.environment.crypto, { ...notes, version: "2026.9.1" });
    await opened.cloud.publish(await world.distribution.image(next, []), world.owner);
    await computer.update(opened.login, spaceId, "notes", next);
    const change = await reloading;
    const after = await compare();
    const reloaded = ViewContext.parse(
        await contextOf(await listener.fetch(new Request(`${origin}/home`))),
    );

    // end the stream with one event, and answer the versions once the build differs
    const versions = { version: "2026.9.1", destack: listener.machine.destack };
    expect({
        before,
        change: eventsOf(change),
        after: { status: after.status, events: eventsOf(after.text), data: dataOf(after.text) },
        build: reloaded.build,
    }).toEqual({
        before: { status: 204, text: "" },
        change: [RELOAD_EVENT],
        after: { status: 200, events: [RELOAD_EVENT], data: [JSON.stringify(versions)] },
        build: await world.distribution.image(next),
    });
});

test("reload pages on a new platform", async () => {
    // load Home's page, whose build requires builtins of the platform
    const opened = await openHome();
    const { universe } = opened.computer.world;
    const home = await TestHome.signIn(opened, await universe.signIn(OWNER_EMAIL));
    const { build, link } = ViewContext.parse(await contextOf(await home.fetch("/")));

    // compare the same build linked to another platform
    const reload = `${OriginPath.reload}?${BUILD_PARAMETER}=${"0".repeat(64)}`;
    const event = await (await home.fetch(reload)).text();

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

    // move notes to its next release, whose package may ask for more, and load the page once it serves it
    const origin = new URL(page).origin;
    const reloading = listener
        .fetch(new Request(`${origin}${OriginPath.reload}`))
        .then((response) => response.text());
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
