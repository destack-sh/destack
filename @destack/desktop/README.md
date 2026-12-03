# @destack/desktop

Open Destack apps in desktop windows, with banners, a badge, a tray and a command palette.

## Overview

`@destack/desktop` is the desktop app beside a computer's machine: native windows, banners, a badge, a tray, menus and a command palette over a Tauri shell.

1. **Desktop**: start this computer's machine, and run the `Desktop` for the `Person` signed in.
2. **Links**: write and read `destack:` deep links to addresses with `Link`.
3. **Shell**: drive the native `Shell` with commands, and answer its events.

For example, this is how you start the machine and run the desktop until its shell closes, opening a link.

```ts
import { Desktop } from "@destack/desktop";
import { BunEnvironment } from "@destack/environment/bun";

// start the machine and run the desktop on a space's link
await Desktop.start(BunEnvironment.system, "https://destack.app/@example/trips");
```

## Reference

### Desktop

`Desktop.start(environment, link)` starts this computer's machine and runs the desktop until the shell closes its pipe.

```ts
import { Desktop } from "@destack/desktop";
import { BunEnvironment } from "@destack/environment/bun";

// run the desktop on the person's start link
await Desktop.start(BunEnvironment.system, undefined);
```

The desktop shows views in native windows, unread notifications as a `Banner` and a `Badge`, and its status in a `Tray` and a `Menu`.

| Verb                             | What it does                                         |
| -------------------------------- | ---------------------------------------------------- |
| `Desktop.run(link)`              | signs in, opens a link, and answers each shell event |
| `Desktop.signIn()`, `.signOut()` | starts a browser sign-in, or signs the person out    |
| `Desktop.switch()`               | signs the person out and another in                  |
| `Desktop.openLink(url)`          | opens a link in a window, or the person's start link |
| `Desktop.dispatch(event)`        | answers one shell event                              |

### Links

`Link.of(profile)` writes and reads the deep links of a profile's scheme, such as `destack:`, and `Link.format` writes an address's link.

```ts
import { Link } from "@destack/desktop";
import { Profile } from "@destack/update/release";

// link to the open projects on a space's task board
export const href = Link.of(new Profile("release")).format(
    "@example/work/tasks/board/projects?filter=open",
);
```

`Link.parse` reads the address a link opens, and nothing for a link of another scheme.

```ts
import { Link } from "@destack/desktop";
import { Profile } from "@destack/update/release";

/** Read the name a deep link's window shows under, absent for a link of another profile. */
export function windowTitle(href: string): string | undefined {
    const address = Link.of(new Profile("release")).parse(href);

    return address === undefined ? undefined : Link.title(address);
}
```

`Link.title` reads the name a view's window shows under, its installation.

| Verb                   | What it does                      |
| ---------------------- | --------------------------------- |
| `Link.parse(href)`     | reads the address of a link       |
| `Link.format(address)` | writes the link of an address     |
| `Link.title(address)`  | reads the name a link shows under |

### Shell

The `Shell` is a Tauri process on the host's private pipes, one JSON line per command or event.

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

Each command is one JSON line with its `action`, such as `"badge.set"`.

| Command                                       | What it does                                |
| --------------------------------------------- | ------------------------------------------- |
| `window.open`, `window.focus`, `window.close` | opens, focuses or closes a window           |
| `banner.show`, `banner.withdraw`              | shows or withdraws a banner                 |
| `badge.set`                                   | shows or clears the icon's count            |
| `menu.set`, `menu.title`                      | fills a menu, and titles its built-in items |
| `tray.set`                                    | sets the tray's status text                 |
| `shortcut.register`, `shortcut.unregister`    | registers or releases a global shortcut     |
| `browser.open`                                | opens a location in the default browser     |
| `profile.remove`                              | removes a browser profile and its storage   |
| `autostart.set`                               | opens the desktop at login, or stops        |
| `application.quit`                            | closes every window and exits               |

`Shell.events` reads each event as the shell writes it.

| Event                                             | What happened                                 |
| ------------------------------------------------- | --------------------------------------------- |
| `window.closed`, `window.moved`, `window.focused` | a window closed, moved or came into focus     |
| `window.navigated`                                | a window navigated off its origin             |
| `banner.acted`, `banner.dismissed`                | a banner's action was chosen, or dismissed    |
| `link.opened`                                     | a link was opened, or a new window asked for  |
| `menu.chosen`, `shortcut.pressed`                 | a menu item was chosen, or a shortcut pressed |
| `application.reopened`                            | the desktop was launched again                |
| `shell.failed`                                    | a command or native step failed               |

## Comparison

### Tauri

The native shell is Tauri 2, with its tray, notification, global shortcut and autostart plugins.

| Tauri                       | `@destack/desktop`    | Difference                                                    |
| --------------------------- | --------------------- | ------------------------------------------------------------- |
| commands and events         | `Command` and `Event` | The host logic runs in Bun, and drives the shell over pipes.  |
| windows                     | `window` objects      | Windows are rows, so their state syncs and survives restarts. |
| `tauri-plugin-notification` | `Banner`              | Banners follow the person's inbox and withdraw once read.     |
