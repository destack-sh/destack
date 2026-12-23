import { machine, placement, space } from "@destack/account/object";
import { Login, login } from "@destack/account/native";
import { principal } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import { Scope } from "@destack/sync";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { computer } from "@destack/machine/device";
import { message } from "@destack/message/object";
import { notice, notification } from "@destack/notification/object";
import { Bookmark } from "@destack/object/client";
import { testSimulation } from "@destack/object/test";
import { Identifier, present, schema } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { startSilentTelemetry } from "@destack/telemetry/test";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { expect, test } from "@destack/test";
import { type Address, receipt } from "@destack/object";
import { ViewAddress } from "@destack/view/declare";
import { Link } from "../link/index.ts";
import { BannerCapabilities, Menu, PERSON_PROFILE } from "../server/index.ts";
import { desktopObjects, localObjects, recordShell } from "../test/index.ts";
import { Workbench } from "./workbench.ts";

/** The links of the stable desktop. */
const links = new Link("destack");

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

/** Refuse a call the person makes to a space, which these tests never make. */
function refuse(): Promise<never> {
    return Promise.reject(new TypeError("the person calls no space here"));
}

/** Show a person launching and granting views as given, on a separate desktop. */
async function signedIn(
    simulation: ReturnType<typeof testSimulation>,
    launched: {
        readonly url: (
            address: Address,
        ) => Promise<{ readonly url: string; readonly space: Identifier<"space"> }>;
    },
) {
    // store the windows and the person's login in memory, and record what the shell is sent
    const environment = simulation.environment("desktop");
    const objects = await desktopObjects(environment);
    const { shell, sent } = recordShell();
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const logins = await localObjects({ login }, environment);
    const created = logins.login.create({
        issuer: "https://destack.test",
        subject: principal.user.reference(
            Scope.universe.id,
            Identifier.create("user", environment),
        ),
        client: principal.client.reference(
            Scope.universe.id,
            Identifier.create("client", environment),
        ),
        name: "Florian",
        status: "authenticated",
    });
    await created;
    const row = present(
        await logins.login.findFirst({ where: { id: (await created.predicted).id } }),
        "the login",
    );
    const signedInLogin = new Login(
        row,
        { tokens: () => new TokenCache(), issue: refuse, prove: refuse, forget: refuse },
        refuse,
        environment,
        new Bookmark(),
    );

    // record this computer's machine with an open tunnel, replicating nothing from the person's scopes
    const machineId = Identifier.create("machine", environment);
    const computers = await localObjects({ computer }, environment);
    await computers.$call(computer, "create", {
        ...computer.in(computers.$scope),
        machine: principal.machine.reference(Scope.universe.id, machineId),
        version: "2026.11.0",
        pid: 1,
        startedAt: environment.clock.now(),
        tunnel: "open",
    }).predicted;

    // show the person on a separate desktop
    const local = await localObjects({ deviceSetting }, environment);
    const person = new Workbench(
        {
            objects,
            computers,
            shell,
            menu: new Menu(shell, localization),
            links,
            localization,
            report: (_, error) => {
                throw error;
            },
            device: {
                id: Identifier.create("device", environment),
                local: async () => local,
                url: async (_session, address) => launched.url(address),
                page: async (_session, address) => (await launched.url(address)).url,
                locate: refuse,
                view: refuse,
                open: refuse,
                issuer: { url: "https://destack.test/oauth" },
            },
            openPalette: async () => undefined,
            openSettings: async () => undefined,
            notify: (key, title, body) =>
                shell.send({
                    action: "banner.show",
                    id: `notice.${key}`,
                    title,
                    body,
                    interruption: "active",
                    actions: [],
                }),
        },
        {
            session: signedInLogin.session,
            login: signedInLogin,
            inbox: await localObjects({ notification, notice, message, receipt }, environment),
            account: await localObjects({ machine, placement, space }, environment),
            settings: await localObjects({ setting }, environment),
            telemetry: await startSilentTelemetry(
                {
                    name: "desktop",
                    version: "0.0.0",
                    meters: () => TelemetryMeterProvider.none(),
                    signals: () => ({ traces: {}, logs: {} }),
                    report: (error) => {
                        throw error;
                    },
                },
                environment,
            ),
            machineId,
            capabilities: BannerCapabilities.of("darwin"),
        },
    );

    return { person, objects, sent };
}

test("restore and clear windows", async () => {
    // show two views as a person launching each on its origin
    const simulation = testSimulation();
    const { person, objects, sent } = await signedIn(simulation, {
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
    const { person, objects, sent } = await signedIn(simulation, {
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
    const { person, objects, sent } = await signedIn(simulation, {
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
    const { person, objects, sent } = await signedIn(simulation, {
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
