import { InstallationId } from "@destack/access";
import type { ObjectReference } from "@destack/sync";
import type { Login } from "@destack/account/native";
import { t } from "@destack/locale";
import {
    Account,
    devicePlace,
    HOME_INSTALLATION,
    machine,
    placement,
    space,
} from "@destack/account/object";
import type { ComputerDevice } from "@destack/machine/device";
import type { Session, UserIdentity } from "@destack/account/client";
import type { SpaceAddress } from "@destack/account/address";
import { type ViewCategory, ViewPath } from "@destack/package/manifest";
import { ViewAddress, WINDOW_PARAMETER } from "@destack/view/declare";
import { installation } from "@destack/installation/object";
import { Presence } from "@destack/object/client";
import type { DeviceClient } from "@destack/object/device";
import { deviceSetting, setting } from "@destack/setting/object";
import { banners } from "@destack/notification/setting";
import type { SelectRecord } from "@destack/db";
import { message } from "@destack/message/client";
import { Inbox, notice, type Notice, notification } from "@destack/notification/client";
import { ObjectPermalink, type Address, presence, receipt } from "@destack/object";
import { OBSERVABILITY_PACKAGE } from "@destack/observability/client";
import { type Identifier, present, schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { startTelemetry } from "@destack/telemetry/bun";
import { OtlpExporter, OtlpMetricExporter } from "@destack/telemetry/otlp";
import type { Telemetry } from "@destack/telemetry/sdk";
import { SHOW_CONTROLLER, type WindowBounds, type WindowRow } from "../object/index.ts";
import type { DESKTOP_OBJECTS } from "../server/objects.ts";
import { Link } from "../link/index.ts";
import {
    Badge,
    BannerCapabilities,
    BannerMessage,
    GlobalShortcut,
    Tray,
    Window,
    type WindowContext,
    type WindowState,
    type WindowStep,
} from "../server/index.ts";
import type { Event } from "../shell/index.ts";
import { DesktopError } from "../error/index.ts";
import type { Desktop } from "./desktop.ts";

/** The origin the telemetry exporter addresses, which the launcher routes to the home. */
const TELEMETRY_ORIGIN = "http://observability.localhost";

/** The shortcut floating the command palette, as the person's `shortcut` setting binds it. */
export const PALETTE_SHORTCUT = "palette";

/** The events a person answers: all but menu choices, links, reopening and failures. */
export type WorkbenchEvent = Exclude<
    Event,
    {
        readonly action:
            | "menu.chosen"
            | "shell.failed"
            | "link.opened"
            | "application.reopened"
            | "computer.presence";
    }
>;

/** What a person uses of the desktop: its objects, shell, menus and language. */
export type WorkbenchDesktop = Pick<
    Desktop,
    | "presence"
    | "objects"
    | "computers"
    | "shell"
    | "menu"
    | "links"
    | "localization"
    | "report"
    | "openLink"
    | "openPalette"
    | "openSettings"
    | "reopen"
    | "notify"
> & {
    /** This computer's device: its issuer, views it launches and visits of objects it opens. */
    readonly device: Pick<ComputerDevice, "id" | "url" | "page" | "locate" | "view" | "open"> & {
        /** This computer's settings. */
        readonly local: () => Promise<
            DeviceClient<{ readonly deviceSetting: typeof deviceSetting }>
        >;
        /** The issuer people sign in at, whose origin signs the windows' origins in. */
        readonly issuer: Pick<ComputerDevice["issuer"], "url">;
    };
};

/** The person signed in on this computer, and the windows and icons showing what is theirs. */
export class Workbench {
    /** The person's calls on this computer, with their tokens and grants. */
    readonly session: Session<UserIdentity>;
    /** The person's sign-in on this computer: its client, name and keychain entry. */
    readonly login: Login;
    /** The messages of the banners on screen, by notification. */
    banners: ReadonlyMap<string, BannerMessage>;
    /** The application icon's unread count. */
    readonly badge: Badge;
    /** The tray's status and the spaces this computer serves. */
    readonly tray: Tray;
    /** The shortcut floating the command palette. */
    readonly shortcut: GlobalShortcut;
    /** The person's inbox replicated from their home, which the banners and the badge follow. */
    readonly inbox: DeviceClient<{
        readonly presence: typeof presence;
        readonly notification: typeof notification;
        readonly notice: typeof notice;
        readonly message: typeof message;
        readonly receipt: typeof receipt;
    }>;
    /** This computer's machine and the account's spaces, replicated for the tray. */
    readonly account: DeviceClient<{
        readonly machine: typeof machine;
        readonly placement: typeof placement;
        readonly space: typeof space;
    }>;
    /** The person's settings replicated from the universe, which the shortcut follows. */
    readonly settings: DeviceClient<{ readonly setting: typeof setting }>;
    /** The desktop's telemetry while the person is signed in, exported to their home. */
    readonly telemetry: Telemetry;
    /** The desktop's failures, captured in that telemetry. */
    readonly instruments: TelemetryScope;
    /** The desktop the person shows on. */
    readonly #desktop: WorkbenchDesktop;
    /** The rows, shell and failures the windows work with. */
    readonly #context: WindowContext;
    /** Where each row's window stands, by row: launching or shown. */
    readonly #windows: Map<string, WindowState>;
    /** The client the person's sign-in registered, which desktop messages address. */
    readonly #client: Identifier<"client">;
    /** What the system's banners offer here. */
    readonly #capabilities: BannerCapabilities;
    /** The presence of the person at this computer, shown to their home. */
    readonly #presence: Presence;
    /** Whether the person has banners on here. */
    #isAlerting: boolean;
    /** The controller of the workbench, which aborts at its stop. */
    readonly #controller: AbortController;
    /** The window last in focus, absent before any. */
    #front: string | undefined;
    /** The clients and the telemetry, which close at the stop. */
    readonly #stack: AsyncDisposableStack;
    /** The follows of the badge, tray, shortcut, windows and banners. */
    #follows: Promise<unknown>;

    /** Show a person on a desktop from their session, clients and telemetry. */
    constructor(
        desktop: WorkbenchDesktop,
        fields: Pick<
            Workbench,
            "session" | "login" | "inbox" | "account" | "settings" | "telemetry"
        > & {
            readonly machineId: Identifier<"machine">;
            /** The installation of Home, which the person is at. */
            readonly home: ObjectReference;
            readonly capabilities: BannerCapabilities;
        },
    ) {
        // set the session, the clients and the telemetry
        this.session = fields.session;
        this.login = fields.login;
        this.inbox = fields.inbox;
        this.account = fields.account;
        this.settings = fields.settings;
        this.telemetry = fields.telemetry;
        this.instruments = TelemetryScope.of(import.meta.destack.package, fields.telemetry);
        this.#desktop = desktop;

        // show nothing yet
        const { shell, menu, objects } = desktop;
        this.#windows = new Map<string, WindowState>();
        this.banners = new Map();
        this.badge = new Badge(shell);
        this.tray = new Tray({
            account: fields.account,
            computers: desktop.computers,
            person: this,
            machineId: fields.machineId,
            menu,
            shell,
            localization: desktop.localization,
            open: (address) => desktop.openPalette({ link: desktop.links.format(address) }),
        });
        this.shortcut = new GlobalShortcut(PALETTE_SHORTCUT, shell);
        this.#context = {
            objects,
            shell,
            report: (error) => desktop.report("window.failed", error),
            universe: new URL(desktop.device.issuer.url).origin,
        };
        this.#client = schema.identifier("client").parse(fields.login.row.client.id);
        this.#capabilities = fields.capabilities;
        this.#presence = new Presence(fields.inbox, fields.home, (error) =>
            desktop.report("presence.failed", error),
        );
        this.#isAlerting = false;
        this.#controller = new AbortController();
        this.#stack = new AsyncDisposableStack();
        this.#follows = Promise.resolve();
    }

    /** Read a space's address: its account's handle and its name. */
    async spaceAddress(spaceId: Identifier<"space">): Promise<SpaceAddress> {
        const { device } = this.#desktop;

        return await this.session.spaceAddress(spaceId, (each) => device.locate(each));
    }

    /** Address the person's home space. */
    async #homeAddress(): Promise<SpaceAddress> {
        const personal = await this.session.personal(this.session.credential.userId);

        return await this.spaceAddress(Account.home(personal.id));
    }

    /** Address Home in the person's home space, at a path. */
    async home(path = "/"): Promise<Address> {
        return ViewAddress.of({
            space: await this.#homeAddress(),
            installation: HOME_INSTALLATION,
            path: ViewPath.parse(path),
        });
    }

    /** Find the view of a category in the person's home space, at a path. */
    async view(category: ViewCategory, path = "/"): Promise<Address> {
        const { device } = this.#desktop;

        return await device.view(this.session, await this.#homeAddress(), category, path);
    }

    /** Open what a signed-in person sees on this machine of their account, and follow it. */
    static async open(
        desktop: WorkbenchDesktop & Pick<Desktop, "device" | "environment" | "local">,
        session: Session<UserIdentity>,
        login: Login,
        machineId: Identifier<"machine">,
        accountId: Identifier<"account">,
    ): Promise<Workbench> {
        // close what opened before a failure
        await using stack = new AsyncDisposableStack();
        const home = {
            space: Account.home((await session.personal(session.credential.userId)).id),
        };

        // export the desktop's telemetry to the observability of the person's home
        const exporter = OtlpExporter.http(
            {
                endpoint: TELEMETRY_ORIGIN,
                fetch: async (request) =>
                    session.send(
                        request,
                        OBSERVABILITY_PACKAGE.id,
                        await desktop.device.host({ space: home.space }),
                    ),
                environment: desktop.environment,
            },
            (error) => desktop.local.captureException(error, { isEscaped: true }),
        );
        const telemetry = await startTelemetry(
            exporter.options(import.meta.destack.package, {
                local: undefined,
                meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
            }),
            desktop.environment,
        );
        stack.defer(() => telemetry.shutdown());

        // replicate the person's inbox, the account's spaces and their settings
        const inbox = await desktop.device.open(
            session,
            home,
            { presence, notification, notice, message, receipt },
            stack,
        );
        const account = await desktop.device.open(
            session,
            { scope: accountId },
            { machine, placement, space },
            stack,
        );
        const settings = await desktop.device.open(
            session,
            { scope: session.credential.subject.id },
            { setting },
            stack,
        );

        // show the person, who closes what opened once they leave
        const person = new Workbench(desktop, {
            session,
            login,
            inbox,
            account,
            settings,
            telemetry,
            machineId,
            home: installation.reference(
                home.space,
                await InstallationId.of(
                    { id: home.space },
                    HOME_INSTALLATION,
                    desktop.environment.crypto,
                ),
            ),
            capabilities: BannerCapabilities.of(desktop.environment.host.os),
        });
        await person.closePalettes();
        await person.#start();
        person.#stack.use(stack.move());

        return person;
    }

    /** Answer one of the shell's events, dropping one about a window or banner gone already. */
    async answer(event: WorkbenchEvent): Promise<void> {
        // refuse a shortcut nothing registered
        if (event.action === "shortcut.pressed" && event.id !== this.shortcut.id) {
            throw DesktopError.of("SHORTCUT_NOT_FOUND", `shortcut '${event.id}' not found`);
        }
        // float the palette on its shortcut
        else if (event.action === "shortcut.pressed") {
            await this.#desktop.openPalette();
        }
        // close the row of a window the person closed
        else if (event.action === "window.closed") {
            await this.closed(schema.identifier("window").parse(event.id));
        }
        // write where the person placed a window once the drag rests
        else if (event.action === "window.moved") {
            this.#shown(event.id)?.place(event.bounds);
        }
        // open a location a window navigated to off its origin
        else if (event.action === "window.navigated") {
            const id = schema.identifier("window").parse(event.id);
            await this.navigated(id, event.url, event.bounds);
        }
        // remember the window in focus while it shows
        else if (event.action === "window.focused") {
            this.#front = this.#shown(event.id) === undefined ? this.#front : event.id;
        }
        // open the object of a banner
        else if (event.action === "banner.pressed") {
            await this.#open(event.id);
        }
        // answer a banner's action as the person
        else if (event.action === "banner.acted") {
            const occurrence = await this.#notice(event.id);
            if (occurrence !== undefined) {
                await this.#act(occurrence, event.name, event.text);
            }
        }
        // leave a dismissed banner's notification unread
        else {
            event.action satisfies "banner.dismissed";
        }
    }

    /** Make the windows match the rows, leaving the ones launching. */
    async showWindows(rows: readonly WindowRow[]): Promise<void> {
        // update the shown windows
        const steps = Window.plan(this.#windows, rows);
        const [shows, changes] = [true, false].map((isShow) =>
            steps.filter((step) => (step.kind === "show") === isShow),
        );
        await Promise.all((changes ?? []).map((step) => this.#apply(step)));

        // open new windows one by one
        for (const step of shows ?? []) {
            await this.#apply(step);
        }
    }

    /** Close every palette, as at most one floats and only while it has focus. */
    async closePalettes(): Promise<void> {
        // close each open palette's row
        const floating = await this.#desktop.objects.window.findMany({
            where: { kind: "palette", deletedAt: { isNull: true } },
        });
        await Promise.all(floating.map((row) => this.#rows().close({ id: row.id })));
    }

    /** Close the row of a window the shell closed, which the next plan removes. */
    async closed(id: Identifier<"window">): Promise<void> {
        // drop a close of a window this desktop removed already
        const shown = this.#shown(id);
        if (shown === undefined) {
            return;
        }

        // stop the window's place waiting out a drag, then close its row
        shown.stop();
        this.#windows.delete(id);
        await this.#rows().close({ id });
    }

    /** Open a location outside the window's origin. */
    async navigated(id: Identifier<"window">, href: string, bounds?: WindowBounds): Promise<void> {
        // hand a location outside the views beside the window to the browser
        const source = this.#shown(id);
        const address = source?.beside(href);
        if (source === undefined || address === undefined) {
            await this.#desktop.shell.send({ action: "browser.open", url: href });
        }
        // open the view in a new window, closing the palette or an object's window that led to it
        else {
            await this.#rows().open({
                link: this.#desktop.links.format(address),
                ...(bounds === undefined ? {} : { bounds }),
            });
            if (source.kind === "palette" || ViewAddress.from(source.address) === undefined) {
                await this.closed(id);
                await source.close();
            }
        }
    }

    /** Read the window last in focus while it shows. */
    inFocus(): Window | undefined {
        return this.#front === undefined ? undefined : this.#shown(this.#front);
    }

    /** Read the window the person returns to: the one last in focus, else the first shown. */
    front(): Window | undefined {
        // take the window in focus, else the first shown
        const shown = [...this.#windows.values()].flatMap((state) =>
            state.kind === "shown" ? [state.window] : [],
        );

        return this.inFocus() ?? shown[0];
    }

    /** Show an address in its space's main window, if one is open. */
    async #showInMain(address: Address): Promise<boolean> {
        const { main, page } = await this.main(address);
        await main?.navigate(page.href);

        return main !== undefined;
    }

    /** Read an address's page and its space's main window. */
    async main(address: Address): Promise<{ readonly page: URL; readonly main?: Window }> {
        // skip pages of extra windows
        const page = new URL(await this.#desktop.device.page(this.session, address));
        if (page.searchParams.has(WINDOW_PARAMETER)) {
            return { page };
        }

        // find the main window
        const views = [...this.#windows.values()].flatMap((state) =>
            state.kind === "shown" && state.window.kind === "view" ? [state.window] : [],
        );
        const main = views.find((view) => {
            const url = new URL(view.url);

            return url.origin === page.origin && !url.searchParams.has(WINDOW_PARAMETER);
        });

        return main === undefined ? { page } : { page, main };
    }

    /** Show the new banners of this client's unread messages, and record them received. */
    async showBanners(
        messages: Parameters<typeof BannerMessage.select>[0],
        inbox: Inbox,
        own: readonly SelectRecord<typeof deviceSetting.table>[],
    ): Promise<void> {
        // select the banners of unread messages and the banners setting
        const unread = BannerMessage.select(messages, inbox, this.#client);
        const device = this.#desktop.device.id;
        const isOn = banners.resolve({ scope: device }, [], [device], own).value;

        // plan the shell commands, and withdraw every banner while banners are off
        const latest = BannerMessage.latest(isOn ? unread : []);
        const commands = BannerMessage.plan(this.banners, latest, this.#capabilities);
        for (const command of commands) {
            await this.#desktop.shell.send(command);
        }
        this.banners = latest;

        // alert here first while the person is at the computer and banners are on
        this.#isAlerting = isOn;
        this.attend();

        // record every new message received, so turning banners on shows only later ones
        const arrivals = unread.filter((each) => !each.isDelivered);
        await Promise.all(arrivals.map(({ id }) => this.inbox.message.receive({ id })));
    }

    /** Show the home the person at this computer, where banners alert them. */
    attend(): void {
        if (this.#isAlerting) {
            const { presence: status } = this.#desktop;
            this.#presence.show({ status, place: { [devicePlace.key]: this.#client } });
        } else {
            this.#presence.leave();
        }
    }

    /** Read the notice of a banner, absent for the desktop's own banners. */
    async #notice(id: string): Promise<Notice | undefined> {
        // skip the desktop's own banners
        const notificationId = schema.identifier("notification").safeParse(id);
        if (!notificationId.success) {
            return undefined;
        }

        // read the notice from the inbox
        const row = await this.inbox.notification.findFirst({
            where: { id: notificationId.data },
            with: { notice: true },
        });

        return row?.notice ?? undefined;
    }

    /** Open the object of a banner and mark the object read. */
    async #open(id: string): Promise<void> {
        // focus the front window without a notice
        const occurrence = await this.#notice(id);
        if (occurrence === undefined) {
            await this.#desktop.reopen();
        }
        // open the object and mark the object read
        else {
            const address = ViewAddress.of({
                space: await this.#homeAddress(),
                installation: HOME_INSTALLATION,
                path: ObjectPermalink.of(occurrence.host),
            });
            await this.#desktop.openLink(this.#desktop.links.format(address));
            await this.inbox.receipt.open({ object: occurrence.parent }).predicted;
        }
    }

    /** Run an action of a notice as the person. */
    async #act(occurrence: Notice, name: string, text?: string): Promise<void> {
        // find the installation with the action
        const { device } = this.#desktop;
        const address = await this.spaceAddress(schema.identifier("space").parse(occurrence.scope));
        await using stack = new AsyncDisposableStack();
        const installations = await device.open(
            this.session,
            { space: address },
            { installation },
            stack,
        );
        const host = await installations.installation.findFirst({
            where: { packageId: occurrence.packageId },
        });
        if (host === undefined) {
            throw DesktopError.of(
                "INSTALLATION_NOT_FOUND",
                `installation at '${address}' not found`,
            );
        }

        // run the action
        const notices = await device.open(
            this.session,
            {
                space: address,
                installation: present(host.name, `the name of installation ${host.id}`),
            },
            { notice },
            stack,
        );
        await notices.notice.act({
            id: occurrence.id,
            action: name,
            ...(text === undefined ? {} : { text }),
        });
    }

    /** Stop the follows and the windows' places, then close the clients and flush. */
    async stop(): Promise<void> {
        // leave the computer, then stop the follows and every place waiting out a drag
        this.#presence.leave();
        this.#controller.abort();
        for (const state of this.#windows.values()) {
            if (state.kind === "shown") {
                state.window.stop();
            }
        }
        await this.#follows;

        // close the clients, then flush the telemetry
        await this.#stack.disposeAsync();
    }

    /** Remove what the person sees: windows, banners, badge, tray, shortcut and menus. */
    async clear(): Promise<void> {
        // close the shown windows, then close and remove every row
        for (const state of this.#windows.values()) {
            if (state.kind === "shown") {
                await state.window.close();
            }
        }
        this.#windows.clear();
        for (const row of await this.#desktop.objects.window.findMany()) {
            if (row.deletedAt === null) {
                await this.#rows().close({ id: row.id });
            }
            await this.#rows().finalize({ id: row.id, finalizer: SHOW_CONTROLLER });
        }

        // withdraw the banners, then empty the badge, the tray, the shortcut and the settings item
        for (const command of BannerMessage.plan(this.banners, new Map(), this.#capabilities)) {
            await this.#desktop.shell.send(command);
        }
        this.banners = new Map();
        await this.badge.clear();
        await this.tray.clear();
        await this.shortcut.clear();
        await this.#desktop.menu.set("settings", []);
    }

    /** Follow the person's rows until stopped: windows, banners, badge, tray and shortcut. */
    async #start(): Promise<void> {
        // offer the settings in the menus
        const { menu, shell, localization, objects } = this.#desktop;
        const report = (event: string, error: unknown) => this.#desktop.report(event, error);
        await menu.set("settings", [
            {
                kind: "action",
                id: "open",
                title: localization.render(t.context("action")`Settings…`),
                shortcut: "mod+,",
                run: () => this.#desktop.openSettings(),
            },
        ]);

        // follow each until stopped
        const { signal } = this.#controller;
        const { inbox } = this;
        const isStop = (error: unknown) => error === signal.reason;
        this.#follows = Promise.all([
            this.#followWindows(objects, signal).catch(async (error: unknown) => {
                if (!isStop(error)) {
                    report("windows.failed", error);
                    await shell.send({ action: "application.quit" });
                }
            }),
            this.#followBanners(signal).catch((error: unknown) => {
                if (!isStop(error)) {
                    report("inbox.failed", error);
                }
            }),
            this.badge.follow(inbox, signal).catch((error: unknown) => {
                if (!isStop(error)) {
                    report("inbox.failed", error);
                }
            }),
            this.tray.follow(signal).catch(async (error: unknown) => {
                if (!isStop(error)) {
                    report("serving.failed", error);
                    await this.tray.failed();
                }
            }),
            this.shortcut
                .follow(this.settings, this.login.row.subject.id, signal)
                .catch((error: unknown) => {
                    if (!isStop(error)) {
                        report("shortcut.failed", error);
                    }
                }),
        ]);
    }

    /** Show the windows at each change of their rows, until stopped. */
    async #followWindows(
        objects: DeviceClient<typeof DESKTOP_OBJECTS>,
        signal: AbortSignal,
    ): Promise<void> {
        for await (const rows of objects.window.findMany().watch(signal)) {
            await this.showWindows(rows);
        }
    }

    /** Show the banners at each change of the inbox and its messages, until stopped. */
    async #followBanners(signal: AbortSignal): Promise<void> {
        const local = await this.#desktop.device.local();
        const followed = BannerMessage.follow(this.inbox, local, signal);
        for await (const { messages, notifications, receipts, own } of followed) {
            const now = this.inbox.$environment.clock.now();
            await this.showBanners(messages, new Inbox(notifications, receipts, now), own);
        }
    }

    /** Apply one step of a plan of the windows. */
    async #apply(step: WindowStep): Promise<void> {
        // launch and show a new row
        if (step.kind === "show") {
            await this.#launch(step.row);
        }
        // focus a shown window
        else if (step.kind === "focus") {
            await this.#requireShown(step.row.id).focus(step.row);
        }
        // observe a change the shell already shows
        else if (step.kind === "settle") {
            await this.#requireShown(step.row.id).observe(step.row);
        }
        // close a removed row's window, and remove a closing row
        else {
            const shown = this.#shown(step.id);
            this.#windows.delete(step.id);
            await shown?.close();
            if (step.isClosing) {
                await this.#rows().finalize({ id: step.id, finalizer: SHOW_CONTROLLER });
            }
        }
    }

    /** Launch a row's link and show it, refusing a link that fails. */
    async #launch(row: WindowRow): Promise<void> {
        // refuse a link to no view or object
        const { links, localization } = this.#desktop;
        const address = links.parse(row.link);
        if (address === undefined) {
            await this.#refuse(row.id, `${row.link} addresses no Destack view or object`);
        }
        // show it under its space's or installation's name, the palette under its link's title
        else {
            const title =
                row.kind === "palette"
                    ? localization.render(t.context("action")`Commands`)
                    : Link.title(address);
            this.#windows.set(row.id, { kind: "launching" });
            try {
                // show the view in the main window
                if (row.kind === "view" && (await this.#showInMain(address))) {
                    await this.#rows().close({ id: row.id });

                    return;
                }

                // open a new window
                const launching = {
                    url: (asked: Address) => this.#desktop.device.url(this.session, asked),
                };
                const opened = await Window.open(row, address, title, launching, this.#context);
                await this.#record(row.id, opened);
            } catch (error) {
                // tell the person why the window failed and close its row
                const reason = error instanceof Error ? error.message : String(error);
                await this.#refuse(row.id, reason);
            }
        }
    }

    /** Record a launched window shown, closing it at once when its row closed while it launched. */
    async #record(id: string, opened: Window): Promise<void> {
        // close a window whose row the plan removed while it launched
        if (this.#windows.get(id)?.kind !== "launching") {
            await opened.close();
        }
        // show it otherwise
        else {
            this.#windows.set(id, { kind: "shown", window: opened });
        }
    }

    /** Tell the person why a window cannot open, and close its row. */
    async #refuse(id: string, reason: string): Promise<void> {
        this.#windows.delete(id);
        await this.#desktop.notify(
            id,
            this.#desktop.localization.render(t`Cannot open this link`),
            reason,
        );
        await this.#rows().close({ id });
    }

    /** Read a shown window, absent for a row not shown here. */
    #shown(id: string): Window | undefined {
        const state = this.#windows.get(id);

        return state?.kind === "shown" ? state.window : undefined;
    }

    /** Read a shown window, which a planned step requires. */
    #requireShown(id: string): Window {
        return present(this.#shown(id), `the shown window ${id}`);
    }

    /** Change the window rows in the desktop's local objects. */
    #rows() {
        return this.#desktop.objects.window;
    }
}
