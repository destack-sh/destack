import { OWNER_EMAIL, TestComputer } from "@destack/machine/computer/test";
import accountPackage from "@destack/account/package";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { Install } from "@destack/update";
import { Profile, Release } from "@destack/update/release";
import { createRootKey, TestUpdate } from "@destack/update/test";
import { Link } from "../link/index.ts";
import { openShell } from "../test/index.ts";
import { Desktop } from "./desktop.ts";
import { DESKTOP_OBJECTS } from "../server/objects.ts";
import type { Command } from "../shell/index.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import * as scenarios from "@destack/machine/scenario";

/** The tray's tooltip while the laptop serves the owner's sandbox. */
const SERVING = "Destack: ⁨Serving 1 space⁩";

/** Report whether a command sets a menu offering an entry of a title. */
function isOffered(title: string): (command: Command) => boolean {
    return (command) =>
        command.action === "menu.set" &&
        command.items.some((item) => item.kind !== "separator" && item.title === title);
}

/** Report whether a command sets the tray's tooltip to a text. */
function isTooltip(tooltip: string): (command: Command) => boolean {
    return (command) => command.action === "tray.set" && command.tooltip === tooltip;
}

/** Report whether a command is of an action. */
function isAction(action: Command["action"]): (command: Command) => boolean {
    return (command) => command.action === action;
}

test("follow sign-in and sign-out", async () => {
    // run the owner's home in the cloud, and their laptop with the desktop's objects through the relay
    const world = await TestWorld.open(scenarios.home);
    const relay = (await world.computer(HOME)).relay();
    const laptop = await TestComputer.open({
        world,
        relay: { kind: "url", url: relay.url },
        localObjects: DESKTOP_OBJECTS,
    });
    const device = laptop.device;

    // start the desktop, which opens the issuer's sign-in in the browser while nobody is signed in
    const { shell, sent, next, emit, close, view } = openShell();
    const environment = { ...laptop.environment, process: testHost().process };
    const desktop = await Desktop.open(device, shell, Link.of(new Profile("local")), environment);
    const running = desktop.run(undefined);
    await world.simulation.wait(next(isAction("browser.open")));

    // press two banners while signed out
    emit({ action: "banner.pressed", id: "notice.palette" });
    emit({ action: "banner.pressed", id: "notice.failure" });

    // sign in by mail and enroll the laptop as the CLI does, and see the desktop show them, their start page and their sandbox
    const offering = next(isOffered("Sign Out"));
    const opened = next(isAction("window.open"));
    const serving = next(isTooltip(SERVING));
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, world.owner.account);
    await world.simulation.wait(Promise.all([offering, opened, serving]));
    const signedInView = view();

    // read the owner's spaces placed on the laptop, by title as the tray lists them
    const accounts = world.owner.client(accountPackage);
    const scope = world.owner.account;
    const placed = await accounts.placement.findMany({
        scope,
        where: { machine: { id: laptop.machine.id } },
    });
    const spaces = await accounts.space.findMany({
        scope,
        where: { id: { in: placed.map((each) => each.space.id) } },
    });
    const served = spaces
        .map((each) => ({ id: each.id, title: each.title ?? each.name }))
        .toSorted((left, right) => left.title.localeCompare(right.title))
        .map(({ id, title }) => ({ kind: "action", id: `serving.${id}`, title }));

    // press the palette's shortcut, and see the palette float over the start page
    const floated = next(isAction("window.open"));
    emit({ action: "shortcut.pressed", id: "palette" });
    const palette = await world.simulation.wait(floated);
    if (palette.action !== "window.open") {
        throw new TypeError("the palette opens a window");
    }
    const { kind, title, url } = palette;
    const { origin, pathname } = new URL(url);

    // sign them out as the CLI does, and see the desktop offer signing in and serve nothing
    const offered = next(isOffered("Sign In…"));
    const cleared = next(isTooltip("Destack"));
    await device.signOut(await device.row(signedIn.id));
    await world.simulation.wait(Promise.all([offered, cleared]));
    const signedOutView = view();

    // stop the desktop
    close();
    await world.simulation.wait(running);
    await desktop[Symbol.asyncDispose]();

    // list every other command in order, as the views above cover the menus and the tray
    const actions = sent
        .map((command) => command.action)
        .filter((action) => action !== "menu.set" && action !== "tray.set");

    // expect the palette over the start space, the views signed in and out, and every other command in order
    expect({
        palette: [kind, title, `${origin}${pathname}`],
        signedIn: signedInView,
        signedOut: signedOutView,
        actions,
    }).toEqual({
        palette: [
            "palette",
            "Commands",
            `https://${world.owner.handle}.destack.space/home/command`,
        ],
        signedIn: {
            menus: {
                application: [
                    { kind: "action", id: "settings.open", title: "Settings…", shortcut: "mod+," },
                ],
                tray: [
                    { kind: "label", id: "serving.label.0", title: "Serving 1 space" },
                    ...served,
                    { kind: "separator" },
                    { kind: "action", id: "settings.open", title: "Settings…", shortcut: "mod+," },
                    {
                        kind: "toggle",
                        id: "autostart.toggle",
                        title: "Open at Login",
                        isChecked: true,
                    },
                    { kind: "separator" },
                    { kind: "label", id: "account.label.0", title: OWNER_EMAIL },
                    { kind: "action", id: "account.switch", title: "Switch Account…" },
                    { kind: "action", id: "account.signOut", title: "Sign Out" },
                ],
            },
            tooltip: SERVING,
        },
        signedOut: {
            menus: {
                application: [],
                tray: [
                    {
                        kind: "toggle",
                        id: "autostart.toggle",
                        title: "Open at Login",
                        isChecked: true,
                    },
                    { kind: "separator" },
                    { kind: "action", id: "account.signIn", title: "Sign In…" },
                ],
            },
            tooltip: "Destack",
        },
        actions: [
            "menu.title",
            "autostart.set",
            "browser.open",
            "shortcut.register",
            "badge.set",
            "window.open",
            "window.open",
            "window.close",
            "window.close",
            "badge.set",
            "shortcut.unregister",
            "profile.remove",
        ],
    });
});

test("notify of a failed check for updates", async () => {
    // run a computer whose feed refuses every request
    const world = await TestWorld.open();
    const { files } = world.simulation.environment("files");
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    onTestFinished(() => files.remove(home, { recursive: true, force: true }));
    const keys = await Promise.all(
        Array.from({ length: 3 }, () => createRootKey(testHost().crypto)),
    );
    await using fixture = await TestUpdate.create(home, keys, world.simulation);
    const refusing = world.simulation.network.server("refusing").http({
        hostname: "127.0.0.1",
        fetch: () => new Response(null, { status: 404 }),
    });
    onTestFinished(() => refusing.stop(true));
    const installed = new Install({
        home,
        repository: refusing.url,
        root: fixture.options.root,
        running: new Release("2026.9.0", "x86_64-unknown-linux-gnu"),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: fixture.environment,
    });
    const computer = await TestComputer.open({
        world,
        localObjects: DESKTOP_OBJECTS,
        distribution: { distribution: installed, activate: () => {} },
    });

    // open the desktop, and choose the check in its menu
    const { shell, next, emit, close } = openShell();
    const environment = { ...computer.environment, process: testHost().process };
    const link = Link.of(new Profile("local"));
    const offered = next(isOffered("Check for Updates…"));
    const desktop = await Desktop.open(computer.device, shell, link, environment);
    const running = desktop.run(undefined);
    await world.simulation.wait(offered);
    const told = next(isAction("banner.show"));
    emit({ action: "menu.chosen", item: "update.stage" });
    const banner = await world.simulation.wait(told);

    // stop the desktop
    close();
    await world.simulation.wait(running);
    await desktop[Symbol.asyncDispose]();
    world.telemetry.take();

    expect(banner).toEqual({
        action: "banner.show",
        id: "notice.failure",
        title: "Destack could not check for updates",
        body: "Destack checks again later.",
        interruption: "active",
        actions: [],
    });
});
