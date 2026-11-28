import { argument, LocaleTag, Localization, t } from "@destack/locale";
import type { Select } from "@destack/db";
import type { Environment } from "@destack/environment";
import { LineExporter } from "@destack/environment/line";
import { TelemetryScope } from "@destack/telemetry";
import type { SpaceAddress } from "@destack/account/address";
import { currentLogin, type Login } from "@destack/account/native";
import { MachineProcess } from "@destack/machine/computer";
import { checkForUpdates, distribution, restartToUpdate } from "@destack/update/object";
import { Profile } from "@destack/update/release";
import { computer, Device } from "@destack/machine/device";
import { RelationalQuery } from "@destack/object/client";
import { type ObjectClient } from "@destack/object/device";
import { schema } from "@destack/schema";
import { FOCUS_PARAMETER } from "@destack/view/declare";
import { start } from "@destack/view/setting";
import { DESKTOP_OBJECTS, window } from "../object/index.ts";
import { Autostart, Menu, type MenuEntry, PERSON_PROFILE } from "../server/index.ts";
import { type Event, Shell } from "../shell/index.ts";
import { DesktopLock } from "./lock.ts";
import { MACHINE_ENTRY } from "./machine.ts";
import { Workbench } from "./workbench.ts";
import { Link } from "../link/index.ts";
import { DesktopError } from "../error/index.ts";

/** The window the issuer's sign-in shows in, before any person's windows. */
const SIGN_IN_WINDOW = "sign-in";

/** The view of Home showing the person's settings, which the settings window opens. */
const SETTINGS_VIEW = "settings";

/** The host capabilities the desktop runs with: its files, processes, platform and server. */
export type DesktopHost = Environment<"files" | "process" | "host" | "server">;

/** Who the desktop acts as: a signed-in person, or nobody while signing in or signed out. */
export type SessionStatus =
    | { readonly status: "signedIn"; readonly login: Pick<Login["row"], "name"> }
    | { readonly status: "signingIn" | "signedOut" };

/** What the palette floats over: a space, and the link of the window in focus there. */
interface Focus {
    /** The space of the window the palette floats over. */
    readonly space: SpaceAddress;
    /** The link of the window the palette floats over, absent over none. */
    readonly link?: string;
}

/** This computer's running desktop: its menus, updates, autostart and the person signed in. */
export class Desktop implements AsyncDisposable {
    /** The native device of this computer. */
    readonly native: Device;
    /** The native shell. */
    readonly shell: Shell;
    /** The desktop's local objects: its windows and the objects people opened. */
    readonly objects: ObjectClient<typeof DESKTOP_OBJECTS>;
    /** The host's items in the tray and the application menu. */
    readonly menu: Menu;
    /** The desktop's registration at login. */
    readonly autostart: Autostart;
    /** This machine's distribution, which the update commands act on. */
    readonly #distributions: ObjectClient<{ readonly distribution: typeof distribution }>;
    /** This computer's record followed from its machine, with the enrollment a person needs. */
    readonly computers: ObjectClient<{ readonly computer: typeof computer }>;
    /** The links of this profile's desktop. */
    readonly links: Link;
    /** The host's language the desktop shows its menus in, as native applications do. */
    readonly localization: Localization;
    /** The host the desktop runs on. */
    readonly environment: DesktopHost;
    /** The desktop's own log on standard error, which takes failures before a sign-in. */
    readonly local: TelemetryScope;
    /** Aborts once the desktop stops. */
    readonly #stopping: AbortController;
    /** The clients the desktop opened, closed once it stops. */
    readonly #opened: AsyncDisposableStack;
    /** The workbench of the person signed in, absent while nobody is. */
    #workbench: Workbench | undefined;
    /** The browser sign-in running and what stops it, absent while none runs. */
    #signingIn: { readonly done: Promise<void>; readonly stopping: AbortController } | undefined;

    /** Run over the native device, the shell, the windows, the clients and the links. */
    private constructor(
        native: Device,
        shell: Shell,
        objects: ObjectClient<typeof DESKTOP_OBJECTS>,
        distributions: ObjectClient<{ readonly distribution: typeof distribution }>,
        computers: ObjectClient<{ readonly computer: typeof computer }>,
        links: Link,
        environment: DesktopHost,
    ) {
        // stop nothing yet
        this.#stopping = new AbortController();
        this.#opened = new AsyncDisposableStack();

        // set the native device, the shell, the windows and the links
        this.native = native;
        this.shell = shell;
        this.objects = objects;
        this.links = links;

        // read the host's language without its extensions
        const locale = new Intl.Locale(environment.locale).baseName;
        this.localization = Localization.of(LocaleTag.parse(locale), []);

        // fill the menus, with the update commands and the autostart toggle
        this.menu = new Menu(shell, this.localization);
        this.#distributions = distributions;
        this.computers = computers;
        this.autostart = new Autostart(native, this.menu, shell, this.localization);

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
        await MachineProcess.current(environment).start(MACHINE_ENTRY);
        await using native = await Device.current(environment);
        await using lock = await new DesktopLock(native.home, environment).acquire();
        const links = Link.of(Profile.current(environment));
        await using desktop = await Desktop.open(native, shell, links, environment);

        // open the link the desktop launched with
        await desktop.run(link);
    }

    /** Open the desktop over this computer's native device and its machine. */
    static async open(
        native: Device,
        shell: Shell,
        links: Link,
        environment: DesktopHost,
    ): Promise<Desktop> {
        // open the windows as the native device, and follow the machine's distribution and record
        await using opened = new AsyncDisposableStack();
        const objects = await native.objects(DESKTOP_OBJECTS);
        const distributions = await native.follow({ distribution }, opened);
        const computers = await native.follow({ computer }, opened);

        // close the clients with the desktop
        const desktop = new Desktop(
            native,
            shell,
            objects,
            distributions,
            computers,
            links,
            environment,
        );
        desktop.#opened.use(opened.move());

        return desktop;
    }

    /** List the account section's entries for who the desktop acts as. */
    static accountEntries(
        session: SessionStatus,
        desktop: Pick<Desktop, "signIn" | "signOut" | "switch" | "localization">,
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
        // show the sign-in running
        else if (session.status === "signingIn") {
            return [
                { kind: "label", title: localization.render(t.context("option")`Signing In…`) },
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

    /** Run until the shell closes its pipe: sign in, open a link and answer each event. */
    async run(link: string | undefined): Promise<void> {
        // title the shell's built-in menu items in the host's language
        await this.shell.send({
            action: "menu.title",
            start: this.localization.render(t.context("action")`New Window`),
            quit: this.localization.render(t.context("action")`Quit`),
        });

        // follow the person signed in, the update commands and the autostart toggle
        const { signal } = this.#stopping;
        const following = Promise.all([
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
            this.#stopping.abort();
            await Promise.all([this.#signingIn?.done, following]);
        }
    }

    /** Start a browser sign-in unless a person is signed in or one runs, which the follow shows. */
    async signIn(): Promise<void> {
        // leave a person signed in here or by another program, and a sign-in that runs
        const { native, shell } = this;
        if (this.#signingIn !== undefined || (await native.login()) !== undefined) {
            return;
        }

        // sign in in the person's profile until a person shows or the desktop stops (RFC 8252)
        await this.menu.set("account", Desktop.accountEntries({ status: "signingIn" }, this));
        const stopping = new AbortController();
        const signal = AbortSignal.any([this.#stopping.signal, stopping.signal]);
        const signedIn = native.signIn(
            { kind: "browser" },
            async (state) => {
                // open the issuer's sign-in in a window, which returns to this computer's loopback
                if (state.kind === "open") {
                    const redirect = new URL(state.url).searchParams.get("redirect_uri");
                    await shell.send({
                        action: "window.open",
                        id: SIGN_IN_WINDOW,
                        kind: "view",
                        url: state.url,
                        origins: redirect === null ? [] : [new URL(redirect).origin],
                        profile: PERSON_PROFILE,
                        title: this.localization.render(t`Sign in to Destack`),
                    });
                }
            },
            signal,
        );

        // report a failure and offer signing in again, unless the desktop stopped the sign-in
        const ended = signedIn
            .then(
                () => undefined,
                async (error: unknown) => {
                    if (!signal.aborted) {
                        this.report("sign-in.failed", error);
                        await this.menu.set(
                            "account",
                            Desktop.accountEntries({ status: "signedOut" }, this),
                        );
                    }
                },
            )
            .finally(() => {
                this.#signingIn = undefined;
            });

        // close the sign-in window however the sign-in ended
        const done = ended.then(() => shell.send({ action: "window.close", id: SIGN_IN_WINDOW }));
        this.#signingIn = { done, stopping };
    }

    /** Sign the person out on this computer, whom the login follow then clears from the screen. */
    async signOut(): Promise<void> {
        // send the person's telemetry while their session stands, then revoke this computer's client
        const workbench = this.#requireWorkbench();
        await workbench.telemetry.flush();
        await this.native.signOut(workbench.login);
    }

    /** Sign the person out and another person in. */
    async switch(): Promise<void> {
        await this.signOut();
        await this.signIn();
    }

    /** Answer one event of the shell. */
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
        // stop the sign-in the person closed its window of
        else if (event.action === "window.closed" && event.id === SIGN_IN_WINDOW) {
            this.#signingIn?.stopping.abort();
        }
        // leave the sign-in window's other events
        else if ("id" in event && event.id === SIGN_IN_WINDOW) {
            return;
        }
        // let the person answer every other event
        else {
            await this.#requireWorkbench().answer(event);
        }
    }

    /** Open a link in a window of this computer, or the person's start link for null. */
    async openLink(url: string | null): Promise<void> {
        // open it as a window row, which the person's windows show
        const link = url ?? (await this.#startLink(this.#requireWorkbench()));
        await this.#windows().open({ link }).confirmed;
    }

    /** Bring the window the person returns to into focus, or open the start link without one. */
    async reopen(): Promise<void> {
        // open the start link without a window to return to
        const front = this.#requireWorkbench().front();
        if (front === undefined) {
            await this.openLink(null);
        }
        // ask for the window's focus, which the person's windows give it
        else {
            await this.#windows().focus({ id: front.id }).confirmed;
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

    /** Open Home's settings view of the person in a window. */
    async openSettings(): Promise<void> {
        // open it as a window row
        const view = await this.#requireWorkbench().view("home");
        await this.#windows().open({ link: this.links.format({ ...view, view: SETTINGS_VIEW }) })
            .confirmed;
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
            const path =
                focus.link === undefined
                    ? "/"
                    : `/?${FOCUS_PARAMETER}=${encodeURIComponent(focus.link)}`;
            const view = await workbench.view("command", path);
            await workbench.closePalettes();
            await this.#windows().open({ link: this.links.format(view), kind: "palette" })
                .confirmed;
        }
    }

    /** Read what the palette opens over: the focused window, else the start link. */
    async focus(): Promise<Focus | undefined> {
        // take the focused window's
        const workbench = this.#requireWorkbench();
        const focused = workbench.inFocus();
        if (focused !== undefined) {
            return { space: focused.address.space, link: focused.link };
        }

        // take the start link's space, none for a link to no view or object
        const address = this.links.parse(await this.#startLink(workbench));

        return address === undefined ? undefined : { space: address.space };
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
        this.#stopping.abort();
        await this.#signingIn?.done;
        await this.#workbench?.stop();

        // close the distribution's and the record's clients
        await this.#opened.disposeAsync();
    }

    /** Show whoever any program signs in on this computer, at every change until aborted. */
    async #followLogin(link: string | undefined, signal: AbortSignal): Promise<void> {
        // follow the signed-in people, the setting choosing among them and the machine's enrollment
        const { local } = this.native;
        const followed = RelationalQuery.latest(
            {
                signedIn: local.query.login.findMany({}),
                chosen: local.query.deviceSetting.findMany({ where: currentLogin.reference }),
                computers: this.computers.query.computer.findMany({}),
            },
            signal,
        );

        // show the person chosen at each change, reporting a failure and following on
        let pending = link;
        for await (const { signedIn, chosen, computers } of followed) {
            try {
                // open the launch link for the first person shown, or the start link without windows
                const [record] = computers;
                const isShown = await this.#replace(this.native.choose(signedIn, chosen), record);
                const windows = await this.objects.query.window.findMany();
                if (isShown && (pending !== undefined || windows.length === 0)) {
                    await this.openLink(pending ?? null);
                    pending = undefined;
                }
            } catch (error) {
                this.report("login.failed", error);
            }
        }
    }

    /** Offer the distribution's update actions in the menus as it changes. */
    async #followUpdates(signal: AbortSignal): Promise<void> {
        await this.menu.follow(
            "update",
            this.#distributions,
            this.#distributions.query.distribution.findFirst().watch(signal),
            [
                { action: checkForUpdates, after: (id) => this.#tellCurrent(id) },
                { action: restartToUpdate },
            ],
        );
    }

    /** Tell the person the installed release is the latest once a check staged none. */
    async #tellCurrent(id: string): Promise<void> {
        const checked = await this.#distributions.query.distribution.findFirst({
            where: { id: schema.identifier("distribution").parse(id) },
        });
        if (checked === undefined) {
            throw DesktopError.of("DISTRIBUTION_NOT_FOUND", `distribution '${id}' not found`);
        } else if (checked.staged === null) {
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
        record: Select<typeof computer.table> | undefined,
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
            this.#signingIn?.stopping.abort();
            const session = await this.native.session(login.id);
            const signedIn = await this.native.signedIn(login.id);
            this.#workbench = await Workbench.open(
                this,
                session,
                signedIn,
                record.machineId,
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
        // read the setting first
        const link = await this.native.setting(start);

        return link ?? this.links.format(await workbench.view("home"));
    }

    /** Read the workbench of the person signed in, refusing while nobody is. */
    #requireWorkbench(): Workbench {
        if (this.#workbench === undefined) {
            throw DesktopError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: nobody is signed in on this desktop",
            );
        }

        return this.#workbench;
    }

    /** Change the window rows in the desktop's local objects. */
    #windows() {
        return this.objects.mutate(window);
    }
}
