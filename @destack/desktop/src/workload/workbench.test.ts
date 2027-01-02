import { Inbox } from "@destack/notification/client";
import { principal } from "@destack/access";
import { HOME_INSTALLATION, devicePlace } from "@destack/account/object";
import { installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import messagePackage from "@destack/message/package";
import { notice, notification } from "@destack/notification/object";
import notificationPackage from "@destack/notification/package";
import { ObjectPermalink, type Address, Package, role } from "@destack/object";
import { PackageVersion } from "@destack/package";
import { PRESENCE_INTERVAL } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { TestObjectStore, testSimulation } from "@destack/object/test";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ViewAddress } from "@destack/view/declare";
import { PERSON_PROFILE } from "../server/index.ts";
import { INBOX, refuse, openWorkbench } from "../test/workbench.ts";

/** The view the windows open. */
const NOTES = "destack:@florian/personal/notes/home";

/** The board the windows open. */
const TASKS = "destack:@florian/personal/tasks/board";

/** Read the installation a view address opens. */
function name(address: Address): string {
    return ViewAddress.from(address)?.installation ?? "space";
}

/** The space the launched views run in. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** A minute in milliseconds, past the time a home keeps the rows of a client that left. */
const MINUTE = 60_000;

test("restore and clear windows", async () => {
    // show two views as a person launching each on its origin
    const simulation = testSimulation();
    const { person, objects, sent } = await openWorkbench(simulation, {
        url: async (address) => ({
            url: `http://${name(address)}--personal--florian.localhost:7470/`,
            space: SPACE,
        }),
    });
    const notes = await objects.window.open({ link: NOTES }).predicted;
    await simulation.jump(simulation.clock.now() + 1);
    const board = await objects.window.open({ link: TASKS }).predicted;
    await person.showWindows(await objects.window.findMany());

    // return to the first shown, then to the one focused last
    const first = person.front()?.id;
    await person.answer({ action: "window.focused", id: board.id });
    const focused = person.front()?.id;

    // clear what the person sees
    sent.length = 0;
    await person.clear();

    // expect the windows closed on screen, every menu and icon emptied, and the rows gone
    expect({
        first,
        focused,
        cleared: sent,
        rows: await objects.window.findMany(),
        front: person.front(),
    }).toEqual({
        first: notes.id,
        focused: board.id,
        cleared: [
            { action: "window.close", id: notes.id },
            { action: "window.close", id: board.id },
            { action: "badge.set", count: null },
            { action: "menu.set", menu: "tray", items: [] },
            { action: "tray.set", tooltip: "Destack" },
            { action: "shortcut.unregister", id: "palette" },
            { action: "menu.set", menu: "application", items: [] },
        ],
        rows: [],
        front: undefined,
    });
});

test("open views signed in", async () => {
    // address each view's page on its origin
    const simulation = testSimulation();
    const { person, objects, sent } = await openWorkbench(simulation, {
        url: async (address) => ({
            url: `http://${name(address)}--personal--florian.localhost:7470/`,
            space: SPACE,
        }),
    });

    // open notes and a link addressing nothing
    const windows = objects.window;
    const notes = await windows.open({ link: NOTES }).predicted;
    await simulation.jump(simulation.clock.now() + 1);
    const nothing = await windows.open({ link: "destack://nothing" }).predicted;
    await person.showWindows(await objects.window.findMany());
    const rows = await objects.window.findMany();

    // expect notes shown in the person's profile within the universe, and the failed link closed
    expect({
        sent,
        closed: rows.map((row) => ({ id: row.id, isClosed: row.deletedAt !== null })),
    }).toEqual({
        sent: [
            {
                action: "window.open",
                id: notes.id,
                kind: "view",
                url: "http://notes--personal--florian.localhost:7470/",
                origins: ["https://destack.test"],
                profile: PERSON_PROFILE,
                title: "notes",
            },
            {
                action: "banner.show",
                id: `notice.${nothing.id}`,
                title: "Cannot open this link",
                body: "destack://nothing addresses no Destack view or object",
                interruption: "active",
                actions: [],
            },
        ],
        closed: [
            { id: notes.id, isClosed: false },
            { id: nothing.id, isClosed: true },
        ],
    });
});

test("show a link in the main window of its space, else in a new one", async () => {
    // show notes as a person launching each view below its space
    const simulation = testSimulation();
    const { person, objects, sent } = await openWorkbench(simulation, {
        url: async (address) => ({
            url: address.includes("window=")
                ? "http://a.localhost/notes?window=extra"
                : name(address) === "tasks"
                  ? "http://b.localhost/tasks"
                  : "http://a.localhost/notes",
            space: SPACE,
        }),
    });
    const notes = await objects.window.open({ link: NOTES }).predicted;
    await person.showWindows(await objects.window.findMany());
    sent.length = 0;

    // open two links and an extra window
    const extra = `${NOTES}?window=extra`;
    await objects.window.open({ link: NOTES });
    await objects.window.open({ link: TASKS });
    await objects.window.open({ link: extra });
    await person.showWindows(await objects.window.findMany());
    const rows = await objects.window.findMany({ where: { deletedAt: { isNull: true } } });

    // expect one navigation and two new windows
    const shown = sent.flatMap((command) => {
        if (command.action === "window.navigate") {
            return [["navigate", command.id === notes.id, command.url]];
        }

        return command.action === "window.open" ? [["open", command.url]] : [];
    });
    expect({ shown, links: rows.map(({ link }) => link).toSorted() }).toEqual({
        shown: [
            ["navigate", true, "http://a.localhost/notes"],
            ["open", "http://b.localhost/tasks"],
            ["open", "http://a.localhost/notes?window=extra"],
        ],
        links: [NOTES, TASKS, extra].toSorted(),
    });
});

test("open navigations in new windows", async () => {
    // show notes as a person launching each view on its origin
    const simulation = testSimulation();
    const { person, objects, sent } = await openWorkbench(simulation, {
        url: async (address) => ({
            url: `http://${name(address)}--personal--florian.localhost:7470/home`,
            space: SPACE,
        }),
    });
    const notes = await objects.window.open({ link: NOTES }).predicted;
    await person.showWindows(await objects.window.findMany());
    sent.length = 0;

    // open a view at a place, then a website
    const bounds = { x: 40, y: 60, width: 900, height: 700 };
    await person.navigated(
        notes.id,
        "http://tasks--personal--florian.localhost:7470/board",
        bounds,
    );
    await person.navigated(notes.id, "https://example.test/docs");
    const rows = await objects.window.findMany();

    // expect a second window and a browser page
    expect({ windows: rows.map((row) => [row.link, row.bounds]), sent }).toEqual({
        windows: [
            [NOTES, null],
            [TASKS, bounds],
        ],
        sent: [{ action: "browser.open", url: "https://example.test/docs" }],
    });
});

test("open the object of a banner", async () => {
    // create a role in a person's home
    const simulation = testSimulation();
    const subject = principal.user.reference(
        Scope.universe.id,
        schema.identifier("user").parse("user-019f5530-8000-7000-8000-000000000001"),
    );
    const home = await TestObjectStore.open({
        packages: [objectPackage, notificationPackage, messagePackage],
        simulation,
        node: "home",
        owners: [subject],
    });
    onTestFinished(() => home[Symbol.asyncDispose]());
    const scope = schema.identifier("space").parse(home.scope);
    const { id } = await home
        .as(subject)
        .client(objectPackage)
        .role.create({ scope, name: "Helper" });
    const helper = role.reference(scope, id);

    // store a notice of the role with a notification
    const now = simulation.clock.now();
    const audit = { scope, createdAt: now, updatedAt: now };
    const ids = {
        notice: schema.identifier("notice").parse("notice-019f5530-8000-7000-8000-000000000001"),
        notification: schema
            .identifier("notification")
            .parse("notification-019f5530-8000-7000-8000-000000000001"),
    };
    await home.database.transaction(async (transaction) => {
        await transaction.insert(notice.table).values({
            ...audit,
            id: ids.notice,
            parentPackageId: helper.packageId,
            parentType: helper.type,
            parentId: helper.id,
            hostPackageId: helper.packageId,
            hostType: helper.type,
            hostId: helper.id,
            recipientPackageId: subject.packageId,
            recipientType: subject.type,
            recipientScope: subject.scope,
            recipientId: subject.id,
            actorPackageId: subject.packageId,
            actorType: subject.type,
            actorScope: subject.scope,
            actorId: subject.id,
            packageId: helper.packageId,
            name: "share",
            thread: helper.id,
            reason: "share",
            change: { title: "Helper", text: "" },
            firstOccurredAt: now,
            occurredAt: now,
            title: "Bob shared Helper",
            body: "",
            icon: { icon: "users" },
            summary: "1 share",
            actions: [],
            interruption: "active",
        });
        await transaction.insert(notification.table).values({
            ...audit,
            id: ids.notification,
            noticeId: ids.notice,
            plannedAt: now,
        });
    });

    // press the banner on their desktop
    const inbox = await home.replicate(INBOX, { scope, caller: subject });
    const { person, objects } = await openWorkbench(simulation, {
        url: refuse,
        person: { subject, inbox },
    });
    await person.answer({ action: "banner.pressed", id: ids.notification });

    // expect a window with the role, and the role read
    expect({
        links: (await objects.window.findMany()).map((row) => row.link),
        read: (await inbox.receipt.findMany()).map((row) => row.object),
    }).toEqual({
        links: [`destack:@florian/home/home${ObjectPermalink.of(helper)}`],
        read: [helper],
    });
});

test("show the presence at a computer", async () => {
    // replicate a person's home
    const simulation = testSimulation();
    const subject = principal.user.reference(
        Scope.universe.id,
        schema.identifier("user").parse("user-019f5530-8000-7000-8000-000000000001"),
    );
    const served = Package.of(PackageVersion.of(installationPackage), { objects: [installation] });
    const home = await TestObjectStore.open({
        packages: [objectPackage, served, notificationPackage, messagePackage],
        simulation,
        node: "home",
        owners: [subject],
    });
    onTestFinished(() => home[Symbol.asyncDispose]());
    const scope = schema.identifier("space").parse(home.scope);
    const inbox = await home.replicate(INBOX, { scope, caller: subject });
    const { id } = await home.as(subject).client(served).installation.create({
        scope,
        packageId: notificationPackage.id,
        name: HOME_INSTALLATION,
    });
    const { person, desktop } = await openWorkbench(simulation, {
        url: refuse,
        person: { subject, inbox, home: installation.reference(scope, id) },
    });

    // read the presence once the computer changes
    const reader = home.as(subject).client(objectPackage);
    const read = async () => {
        const rows = await reader.presence.findMany({ scope });

        return rows.map(({ status, place }) => ({ status, place }));
    };
    const change = async (status: "viewing" | "idle") => {
        desktop.presence = status;
        person.attend();
        await simulation.sleep(PRESENCE_INTERVAL);

        return await read();
    };

    // expect nothing before banners are on, then what the person does at the computer
    const place = { [devicePlace.key]: person.login.row.client.id };
    const silent = await change("viewing");
    await person.showBanners([], new Inbox([], [], simulation.clock.now()), []);
    expect({
        silent,
        active: await change("viewing"),
        later: await simulation.sleep(MINUTE).then(read),
        idle: await change("idle"),
        again: await change("viewing"),
    }).toEqual({
        silent: [],
        active: [{ status: "viewing", place }],
        later: [{ status: "viewing", place }],
        idle: [{ status: "idle", place }],
        again: [{ status: "viewing", place }],
    });
});
