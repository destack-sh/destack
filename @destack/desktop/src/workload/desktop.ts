import { argument, LocaleTag, Localization, t } from "@destack/locale";
import type { SelectRecord } from "@destack/db";
import type { Environment } from "@destack/environment";
import { LineExporter } from "@destack/environment/line";
import { TelemetryScope } from "@destack/telemetry";
import { currentLogin, type Login } from "@destack/account/native";
import { MachineProcess, START_TIMEOUT_MILLISECONDS } from "@destack/machine/computer";
import {
    checkForUpdates,
    Distribution,
    distribution,
    type DistributionRow,
    restartToUpdate,
} from "@destack/update/object";
import { Profile } from "@destack/update/release";
import { computer, ComputerDevice } from "@destack/machine/device";
import { Subscription } from "@destack/object/client";
import { type DeviceClient } from "@destack/object/device";
import { present, schema, Uuid } from "@destack/schema";
import { FOCUS_PARAMETER, WINDOW_PARAMETER } from "@destack/view/declare";
import { start } from "@destack/view/setting";
import { DESKTOP_OBJECTS } from "../server/objects.ts";
import { Autostart, Menu, type MenuEntry, PERSON_PROFILE } from "../server/index.ts";
import { type Event, Shell } from "../shell/index.ts";
import { DesktopLock } from "./lock.ts";
import { Workbench } from "./workbench.ts";
import { Link } from "../link/index.ts";
import { DesktopError } from "../error/index.ts";

/** The path of Home's settings page. */
const SETTINGS_PATH = "/settings";

/** The host capabilities the desktop runs with: its files, processes, platform and server. */
export type DesktopHost = Environment<"files" | "process" | "host" | "server">;

/** Who the desktop acts as: a signed-in person, or nobody while signing in or signed out. */
export type SessionStatus =
    | { readonly status: "signedIn"; readonly login: Pick<Login["row"], "name"> }
    | { readonly status: "signingIn" | "signedOut" };

/** What the palette floats over: a space, and the link of the window in focus there. */
interface Focus {
    /** The link of the window or space the palette floats over. */
    readonly link: string;
}

/** This computer's running desktop: its menus, updates, autostart and the person signed in. */
export class Desktop implements AsyncDisposable {
    /** The device of this computer. */
    readonly device: ComputerDevice;
    /** The native shell. */
    readonly shell: Shell;
    /** The desktop's local objects: its windows and the objects people opened. */
    readonly objects: DeviceClient<typeof DESKTOP_OBJECTS>;
    /** The host's items in the tray and the application menu. */
    readonly menu: Menu;
    /** The desktop's registration at login. */
    readonly autostart: Autostart;
    /** This machine's distribution, which the update commands act on. */
    readonly #distributions: DeviceClient<{ readonly distribution: typeof distribution }>;
    /** This computer's record followed from its machine, with the enrollment a person needs. */
    readonly computers: DeviceClient<{ readonly computer: typeof computer }>;
    /** The links of this profile's desktop. */
    readonly links: Link;
    /** The host's language the desktop shows its menus in, as native applications do. */
    readonly localization: Localization;
    /** The host the desktop runs on. */
    readonly environment: DesktopHost;
    /** The desktop's own log on standard error, which takes failures before a sign-in. */
    readonly local: TelemetryScope;
    /** The controller of the desktop, which aborts at its stop. */
    readonly #controller: AbortController;
    /** The clients of the desktop, which close at its stop. */
    readonly #stack: AsyncDisposableStack;
    /** The workbench of the person signed in, absent while nobody is. */
    #workbench: Workbench | undefined;
    /** Whether the person is at this computer, in any application. */
    presence: "viewing" | "idle";
    /** The sign-in in the browser with its controller, absent without one. */
    #signIn: { readonly promise: Promise<void>; readonly controller: AbortController } | undefined;

    /** The banner events until a person signs in. */
    readonly #events: Event[];

    /** Run over the device, the shell, the windows, the clients and the links. */
    private constructor(
        device: ComputerDevice,
        shell: Shell,
        objects: DeviceClient<typeof DESKTOP_OBJECTS>,
        distributions: DeviceClient<{ readonly distribution: typeof distribution }>,
        computers: DeviceClient<{ readonly computer: typeof computer }>,
        links: Link,
        environment: DesktopHost,
    ) {
        // create the controller, the stack and the event list
        this.#controller = new AbortController();
        this.#stack = new AsyncDisposableStack();
        this.#events = [];
        this.presence = "idle";

        // set the device, the shell, the windows and the links
        this.device = device;
        this.shell = shell;
        this.objects = objects;
        this.links = links;

        // read the host's language without its extensions
        const locale = new Intl.Locale(environment.locale).baseName;
        this.localization = Localization.of(LocaleTag.parse(locale), [], {
            timeZone: environment.timeZone,
        });

        // fill the menus, with the update commands and the autostart toggle
        this.menu = new Menu(shell, this.localization);
        this.#distributions = distributions;
        this.computers = computers;
        this.autostart = new Autostart(device, this.menu, shell, this.localization);

        // read every fact of the host from its environment
        this.environment = environment;
        this.local = TelemetryScope.of(
            import.meta.destack.package,
            new LineExporter((line) => environment.process.stderr.writeSync(line)).telemetry(
                environment.clock,
                environment.telemetry.context,
            ),
        );
    }

    /** Start this computer's machine and run the desktop until the shell closes its pipe. */
    static async start(
        environment: DesktopHost,
        link: string | undefined,
        shell = Shell.of(environment.process),
    ): Promise<void> {
        // start this computer's machine and run as this user's one desktop
        const deadline = environment.clock.timeout(START_TIMEOUT_MILLISECONDS);
        await MachineProcess.current(environment).start(deadline);
        await using device = await ComputerDevice.current(environment);
        await using lock = await new DesktopLock(device.home, environment).acquire();
        const links = Link.of(Profile.current(environment));
        await using desktop = await Desktop.open(device, shell, links, environment);

        // open the link the desktop launched with
        await desktop.run(link);
    }

    /** Open the desktop over this computer's device and its machine. */
    static async open(
        device: ComputerDevice,
        shell: Shell,
        links: Link,
        environment: DesktopHost,
    ): Promise<Desktop> {
        // open the windows as the device, and follow the machine's distribution and record
        await using stack = new AsyncDisposableStack();
        const objects = await device.objects(DESKTOP_OBJECTS);
        const distributions = await device.follow({ distribution }, stack);
        const computers = await device.follow({ computer }, stack);

        // close the clients with the desktop
        const desktop = new Desktop(
            device,
            shell,
            objects,
            distributions,
            computers,
            links,
            environment,
        );
        desktop.#stack.use(stack.move());

        return desktop;
    }

    /** List the account section's entries for who the desktop acts as. */
    static accountEntries(
        session: SessionStatus,
        desktop: Pick<Desktop, "signIn" | "cancelSignIn" | "signOut" | "switch" | "localization">,
    ): MenuEntry[] {
        const { localization } = desktop;

        // offer signing out or switching to the person signed in
        if (session.status === "signedIn") {
            return [
                { kind: "label", title: session.login.name },
                {
                    kind: "action",
                    id: "switch",
                    title: localization.render(t.context("action")`Switch Account…`),
                    run: () => desktop.switch(),
                },
                {
                    kind: "action",
                    id: "signOut",
                    title: localization.render(t.context("action")`Sign Out`),
                    run: () => desktop.signOut(),
                },
            ];
        }
        // show the sign-in running in the browser, and offer cancelling it
        else if (session.status === "signingIn") {
            return [
                { kind: "label", title: localization.render(t.context("option")`Signing In…`) },
                {
                    kind: "action",
                    id: "cancelSignIn",
                    title: localization.render(t.context("action")`Cancel Sign-In`),
                    run: () => desktop.cancelSignIn(),
                },
            ];
        }
        // offer signing in to nobody
        else {
            return [
                {
                    kind: "action",
                    id: "signIn",
                    title: localization.render(t.context("action")`Sign In…`),
                    run: () => desktop.signIn(),
                },
            ];
        }
    }

    /** Run until the shell closes its pipe: sign in, open a link and handle each event. */
    async run(link: string | undefined): Promise<void> {
        // title the shell's built-in menu items in the host's language
        await this.shell.send({
            action: "menu.title",
            start: this.localization.render(t.context("action")`New Window`),
            quit: this.localization.render(t.context("action")`Quit`),
        });

        // follow the person signed in, the update commands and the autostart toggle
        const { signal } = this.#controller;
        const follows = Promise.all([
            this.#followLogin(link, signal).catch((error: unknown) =>
                this.report("login.failed", error),
            ),
            this.autostart
                .follow(signal)
                .catch((error: unknown) => this.report("autostart.failed", error)),
            this.#followUpdates(signal).catch((error: unknown) =>
                this.report("update.failed", error),
            ),
        ]);

        // sign in while nobody is, then answer each event until the shell closes its pipe
        try {
            await this.signIn();
            for await (const event of this.shell.events()) {
                await this.dispatch(event).catch((error: unknown) =>
                    this.report(`${event.action}.failed`, error),
                );
            }
        } finally {
            this.#controller.abort();
            await Promise.all([this.#signIn?.promise, follows]);
        }
    }

    /** Start a browser sign-in unless a person is signed in or a sign-in runs. */
    async signIn(): Promise<void> {
        // leave a person signed in here or by another program, and a sign-in that runs
        const { device, shell } = this;
        if (this.#signIn !== undefined || (await device.login()) !== undefined) {
            return;
        }

        // sign in through the default browser until a person shows or the desktop stops (RFC 8252)
        await this.menu.set("account", Desktop.accountEntries({ status: "signingIn" }, this));
        const controller = new AbortController();
        const signal = AbortSignal.any([this.#controller.signal, controller.signal]);
        const login = device.signIn(
            { kind: "browser" },
            async (state) => {
                // open the issuer's sign-in in the browser, which returns to this computer's loopback
                if (state.kind === "open") {
                    await shell.send({ action: "browser.open", url: state.url });
                }
            },
            signal,
        );

        // report a failure, then offer signing in again unless the desktop stopped
        const promise = login
            .then(
                () => undefined,
                async (error: unknown) => {
                    if (!signal.aborted) {
                        this.report("sign-in.failed", error);
                    }
                    if (!this.#controller.signal.aborted) {
                        await this.menu.set(
                            "account",
                            Desktop.accountEntries({ status: "signedOut" }, this),
                        );
                    }
                },
            )
            .finally(() => {
                this.#signIn = undefined;
            });
        this.#signIn = { promise, controller };
    }

    /** Cancel the sign-in running in the browser, which then offers signing in again. */
    async cancelSignIn(): Promise<void> {
        this.#signIn?.controller.abort();
        await this.#signIn?.promise;
    }

    /** Sign the person out on this computer. */
    async signOut(): Promise<void> {
        // send the person's telemetry while their session stands, then revoke this computer's client
        const workbench = this.#requireWorkbench();
        await workbench.telemetry.flush();
        await this.device.signOut(workbench.login.row);
    }

    /** Sign the person out and another person in. */
    async switch(): Promise<void> {
        await this.signOut();
        await this.signIn();
    }

    /** Handle one event of the shell. */
    async dispatch(event: Event): Promise<void> {
        // report a failure of the shell
        if (event.action === "shell.failed") {
            this.report(`${event.command}.failed`, new Error(event.message));
        }
        // run the menu item the person chose
        else if (event.action === "menu.chosen") {
            await this.menu.choose(event.item);
        }
        // open a link another application opened, or the start link
        else if (event.action === "link.opened") {
            await this.openLink(event.url);
        }
        // bring back the window the person returns to, signing in while nobody is
        else if (event.action === "application.reopened") {
            await (this.#workbench === undefined ? this.signIn() : this.reopen());
        }
        // show the person's home whether they are at this computer
        else if (event.action === "computer.presence") {
            this.presence = event.status;
            this.#workbench?.attend();
        }
        // store a banner event until a person signs in
        else if (this.#workbench === undefined && event.action.startsWith("banner.")) {
            this.#events.push(event);
        }
        // let the person answer every other event
        else {
            await this.#requireWorkbench().answer(event);
        }
    }

    /** Show a link in the person's windows, or a new window at their start link for null. */
    async openLink(url: string | null): Promise<void> {
        // open the link, or a new window
        const link = url ?? (await this.#newLink());
        await this.#windows().open({ link });
    }

    /** Write the link of a new window. */
    async #newLink(): Promise<string> {
        // open the main window first
        const workbench = this.#requireWorkbench();
        const link = await this.#startLink(workbench);
        const address = present(this.links.parse(link), `the address of link '${link}'`);
        const { main } = await workbench.main(address);
        if (main === undefined) {
            return link;
        }

        // add a window identifier
        const separator = link.includes("?") ? "&" : "?";

        return `${link}${separator}${WINDOW_PARAMETER}=${Uuid.v4(this.environment.random)}`;
    }

    /** Bring the window the person returns to into focus, or open the start link without one. */
    async reopen(): Promise<void> {
        // read the front window, and a window on its way
        const front = this.#requireWorkbench().front();
        const row = await this.objects.window.findFirst({
            where: { deletedAt: { isNull: true } },
        });

        // ask for the front window's focus, which the person's windows give it
        if (front !== undefined) {
            await this.#windows().focus({ id: front.id });
        }
        // open the start link without any window
        else if (row === undefined) {
            await this.openLink(null);
        }
    }

    /** Tell the person something about the desktop in a banner, under a notice's key. */
    async notify(key: string, title: string, body: string): Promise<void> {
        await this.shell.send({
            action: "banner.show",
            id: `notice.${key}`,
            title,
            body,
            interruption: "active",
            actions: [],
        });
    }

    /** Show Home's settings page. */
    async openSettings(): Promise<void> {
        const workbench = this.#requireWorkbench();
        const address = await workbench.home(SETTINGS_PATH);
        await this.openLink(this.links.format(address));
    }

    /** Float the command palette over a space, the focused window's by default, as a window row. */
    async openPalette(over?: Focus): Promise<void> {
        // tell the person when there is no space to run commands in
        const workbench = this.#requireWorkbench();
        const focus = over ?? (await this.focus());
        if (focus === undefined) {
            await this.notify(
                "palette",
                this.localization.render(t`No space to run commands in`),
                this.localization.render(t`Open a view, or set the desktop's start link.`),
            );
        }
        // open Home's command view over the window's link, replacing a palette that floats
        else {
            const path = `/?${FOCUS_PARAMETER}=${encodeURIComponent(focus.link)}`;
            const view = await workbench.view("command", path);
            await workbench.closePalettes();
            await this.#windows().open({ link: this.links.format(view), kind: "palette" });
        }
    }

    /** Read what the palette opens over: the focused window, else the start link. */
    async focus(): Promise<Focus | undefined> {
        // take the focused window's
        const workbench = this.#requireWorkbench();
        const focused = workbench.inFocus();
        if (focused !== undefined) {
            return { link: focused.link };
        }

        // take the start link, none for a link to no address
        const link = await this.#startLink(workbench);

        return this.links.parse(link) === undefined ? undefined : { link };
    }

    /** Report a failure no event answers to the person's home, else the host's standard error. */
    report(event: string, error: unknown): void {
        // capture it in the telemetry of the person signed in
        const workbench = this.#workbench;
        if (workbench !== undefined) {
            workbench.instruments.captureException(error, { isEscaped: true, tags: { event } });
        }
        // write it to the host while nobody is signed in
        else {
            this.local.captureException(error, { isEscaped: true, tags: { event } });
        }
    }

    /** Stop the person's renders and flush their telemetry, leaving the windows to restore. */
    async [Symbol.asyncDispose](): Promise<void> {
        // stop the sign-in and the person's renders
        this.#controller.abort();
        await this.#signIn?.promise;
        await this.#workbench?.stop();

        // close the distribution's and the record's clients
        await this.#stack.disposeAsync();
    }

    /** Show whoever any program signs in on this computer, at every change until aborted. */
    async #followLogin(link: string | undefined, signal: AbortSignal): Promise<void> {
        // follow the signed-in people, the setting choosing among them and the machine's enrollment
        const local = await this.device.local();
        const changes = Subscription.latest(
            {
                logins: local.login.findMany({}),
                choice: local.deviceSetting.findMany({ where: currentLogin.reference }),
                computers: this.computers.computer.findMany({}),
            },
            signal,
        );

        // show the person chosen at each change, reporting a failure and following on
        let pending = link;
        for await (const { logins, choice, computers } of changes) {
            try {
                // open the launch link for the first person shown, or the start link without windows
                const [record] = computers;
                const row = this.device.choose(logins, choice);
                const active = row?.status === "authenticated" ? row : undefined;
                const isShown = await this.#replace(active, record);
                if (isShown) {
                    await this.#replay();
                }
                const windows = await this.objects.window.findMany();
                if (isShown && (pending !== undefined || windows.length === 0)) {
                    await this.openLink(pending ?? null);
                    pending = undefined;
                }
            } catch (error) {
                this.report("login.failed", error);
            }
        }
    }

    /** Dispatch the banner events again, and report each failure. */
    async #replay(): Promise<void> {
        for (const event of this.#events.splice(0)) {
            await this.dispatch(event).catch((error: unknown) =>
                this.report(`${event.action}.failed`, error),
            );
        }
    }

    /** Offer the distribution's update actions in the menus as it changes. */
    async #followUpdates(signal: AbortSignal): Promise<void> {
        await this.menu.follow(
            "update",
            this.#distributions,
            this.#distributions.distribution.findFirst().watch(signal),
            [
                { action: checkForUpdates, after: (id) => this.#notifyCheck(id) },
                { action: restartToUpdate },
            ],
        );
    }

    /** Notify the person of the result of their check, unless it staged a release. */
    async #notifyCheck(id: string): Promise<void> {
        // wait until the machine's check ends, or a try of it fails
        const checks = this.#distributions.distribution
            .findFirst({ where: { id: schema.identifier("distribution").parse(id) } })
            .watch(this.#controller.signal);
        let checked: DistributionRow | undefined;
        for await (const current of checks) {
            checked = current;
            const isRunning = current !== undefined && current.checkStartedAt !== null;
            if (!isRunning || Distribution.failure(current) !== undefined) {
                break;
            }
        }

        // notify of a check without a release, as the menu offers one
        if (checked === undefined) {
            throw DesktopError.of("DISTRIBUTION_NOT_FOUND", `distribution '${id}' not found`);
        }
        // notify of a failed check
        else if (checked.checkStartedAt !== null) {
            await this.notify(
                "failure",
                this.localization.render(t`Destack could not check for updates`),
                this.localization.render(t`Destack checks again later.`),
            );
        }
        // notify of a current release
        else if (checked.status === "current") {
            await this.notify(
                "current",
                this.localization.render(t`Destack is up to date`),
                this.localization.render(t`Destack ${argument("version")} is the latest release.`, {
                    version: checked.installed,
                }),
            );
        }
    }

    /** Replace the person shown with a login's once the machine enrolled, reporting a new one. */
    async #replace(
        login: Login["row"] | undefined,
        record: SelectRecord<typeof computer.table> | undefined,
    ): Promise<boolean> {
        // leave the person shown
        if (login?.id === this.#workbench?.login.row.id) {
            return false;
        }

        // stop the person shown before, leaving nothing of them on screen or in their profile
        const before = this.#workbench;
        this.#workbench = undefined;
        if (before !== undefined) {
            await before.stop();
            await before.clear();
            await this.shell.send({ action: "profile.remove", profile: PERSON_PROFILE });
        }

        // offer signing in to nobody
        const enrollment = record?.enrollment;
        if (login === undefined) {
            await this.menu.set("account", Desktop.accountEntries({ status: "signedOut" }, this));

            return false;
        }
        // show the sign-in running until the person's sign-in enrolled the machine in their account
        else if (
            record === undefined ||
            enrollment?.kind !== "self" ||
            enrollment.status !== "enrolled"
        ) {
            await this.menu.set("account", Desktop.accountEntries({ status: "signingIn" }, this));

            return false;
        }
        // stop a browser sign-in made stale by another program's, then show the login's person
        else {
            this.#signIn?.controller.abort();
            const session = await this.device.session(login.id);
            const person = await this.device.signedIn(login.id);
            this.#workbench = await Workbench.open(
                this,
                session,
                person,
                record.machine.id,
                enrollment.accountId,
            );
            await this.menu.set(
                "account",
                Desktop.accountEntries({ status: "signedIn", login }, this),
            );

            return true;
        }
    }

    /** Read the person's start link: their setting, else Home's start view in their home. */
    async #startLink(workbench: Workbench): Promise<string> {
        // open the address the person set, else their home
        const address = await this.device.setting(start);

        return this.links.format(address ?? (await workbench.home()));
    }

    /** Read the workbench of the person signed in, refusing while nobody is. */
    #requireWorkbench(): Workbench {
        if (this.#workbench === undefined) {
            throw DesktopError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: signed out on this desktop",
            );
        }

        return this.#workbench;
    }

    /** Change the window rows in the desktop's local objects. */
    #windows() {
        return this.objects.window;
    }
}
