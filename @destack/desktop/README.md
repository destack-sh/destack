# @destack/desktop

Open Destack apps in desktop windows, with banners, a badge, a tray and a command palette.

## Overview

`@destack/desktop` is Destack's desktop app, like a Tauri app with the computer's machine beside it.
You run the machine, and open Destack apps in native windows with banners, a badge, a tray, menus and a command palette.

1. **Desktop**: start this computer's machine, and run the `Desktop` for the person signed in.
2. **Links**: write and read `destack:` deep links to addresses with `Link`.
3. **Shell**: drive the native `Shell` with commands, and handle its events.

For example, this is how you start the machine and run the desktop on a link until its shell closes.

```ts
import { Desktop } from "@destack/desktop";
import { BunEnvironment } from "@destack/environment/bun";

// start the machine and run the desktop on a space's link
await Desktop.start(BunEnvironment.system, "https://destack.app/@example/trips");
```

## Reference

### Desktop

`Desktop.start` starts the machine of this computer, and runs the `Desktop` until the shell closes its pipe.

```ts
import { Desktop } from "@destack/desktop";
import { BunEnvironment } from "@destack/environment/bun";

// run the desktop on the person's start link
await Desktop.start(BunEnvironment.system, undefined);
```

The desktop shows views in native windows, unread notifications as a `Banner` and a `Badge`, and its status in a `Tray` and a `Menu`.

```ts excerpt src/workload/desktop.ts
export class Desktop {
    /** Start this computer's machine and run the desktop until the shell closes its pipe. */
    static async start(
        environment: DesktopHost,
        link: string | undefined,
        shell = Shell.of(environment.process),
    ): Promise<void>;
    /** Run until the shell closes its pipe: sign in, open a link and handle each event. */
    async run(link: string | undefined): Promise<void>;
    /** Start a browser sign-in unless a person is signed in or a sign-in runs. */
    async signIn(): Promise<void>;
    /** Sign the person out on this computer. */
    async signOut(): Promise<void>;
    /** Sign the person out and another person in. */
    async switch(): Promise<void>;
    /** Show a link in the person's windows, or a new window at their start link for null. */
    async openLink(url: string | null): Promise<void>;
    /** Handle one event of the shell. */
    async dispatch(event: Event): Promise<void>;
}
```

### Links

A `destack:` link opens an address in a desktop window, and `Link.of` writes and reads the links of a profile's scheme.

```ts
import { Link } from "@destack/desktop";
import { Profile } from "@destack/update/release";

// link to the open projects on a space's task board
export const href = Link.of(new Profile("release")).format(
    "@example/work/tasks/board/projects?filter=open",
);
```

`Link.parse` returns `undefined` for a link of another scheme, and `Link.title` reads the installation a window shows under.

```ts
/** Read the name a deep link's window shows under, absent for a link of another profile. */
export function windowTitle(href: string): string | undefined {
    const address = Link.of(new Profile("release")).parse(href);

    return address === undefined ? undefined : Link.title(address);
}
```

### Shell

The `Shell` is a Tauri process on private pipes of the host, with one JSON line per command or event.

```ts
import { Shell } from "@destack/desktop";
import { BunEnvironment } from "@destack/environment/bun";

/** Show an unread count on the app icon, then log the shell's events until it closes. */
export async function showUnread(count: number) {
    const shell = Shell.of(BunEnvironment.system.process);
    await shell.send({ action: "badge.set", count });
    for await (const event of shell.events()) {
        console.log(event);
    }
}
```

`Shell.events` ends when the shell closes the pipe, and throws on a line that is not an event.

```ts excerpt src/shell/shell.ts
export class Shell {
    /** Connect to the shell over the standard output and input of a process, its private pipes. */
    static of(running: Environment<"process">["process"]): Shell;
    /** Send one command to the shell. */
    send(command: Command): Promise<void>;
    /** Read the shell's events until it closes the pipe, refusing a line that is not an event. */
    async *events(): AsyncIterable<Event>;
}
```

Each command is one JSON line with its `action`, such as `"badge.set"`.

| Command                                       | What it does                                 |
| --------------------------------------------- | -------------------------------------------- |
| `window.open`, `window.focus`, `window.close` | opens, focuses or closes a window            |
| `window.navigate`                             | shows a location in a window, and focuses it |
| `banner.show`, `banner.withdraw`              | shows or withdraws a banner                  |
| `badge.set`                                   | shows or clears the icon's count             |
| `menu.set`, `menu.title`                      | fills a menu, and titles its built-in items  |
| `tray.set`                                    | sets the tray's status text                  |
| `shortcut.register`, `shortcut.unregister`    | registers or releases a global shortcut      |
| `browser.open`                                | opens a location in the default browser      |
| `profile.remove`                              | removes a browser profile and its storage    |
| `autostart.set`                               | opens the desktop at login, or stops         |
| `application.quit`                            | closes every window and exits                |

Each event is one JSON line with its `action` too, such as `"window.closed"`.

| Event                                             | What happened                                 |
| ------------------------------------------------- | --------------------------------------------- |
| `window.closed`, `window.moved`, `window.focused` | a window closed, moved or came into focus     |
| `window.navigated`                                | a window navigated off its origin             |
| `banner.pressed`                                  | a banner was pressed                          |
| `banner.acted`, `banner.dismissed`                | a banner's action was chosen, or dismissed    |
| `computer.presence`                               | the person is at the computer, or away        |
| `link.opened`                                     | a link was opened, or a new window asked for  |
| `menu.chosen`, `shortcut.pressed`                 | a menu item was chosen, or a shortcut pressed |
| `application.reopened`                            | the desktop was launched again                |
| `shell.failed`                                    | a command or native step failed               |

## Comparison

### Tauri

The native shell is Tauri 2, with the tray, notification, global shortcut and autostart plugins.
The desktop logic runs in Bun instead of Rust, and sends the shell JSON commands over its standard input.

| Tauri                          | `@destack/desktop`           | Difference                   |
| ------------------------------ | ---------------------------- | ---------------------------- |
| commands and events            | `Shell.send`, `Shell.events` |                              |
| `WebviewWindow`                | `window` object              | syncs, and survives restarts |
| `tauri-plugin-notification`    | `Banner`                     | withdrawn once read          |
| tray                           | `Tray`                       |                              |
| `tauri-plugin-global-shortcut` | `shortcut.register`          |                              |
| `tauri-plugin-autostart`       | `autostart.set`              |                              |
