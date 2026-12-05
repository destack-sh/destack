import { present } from "@destack/schema";
import { type Command, type Event, type MenuItem, type MenuName, Shell } from "../shell/index.ts";

/** What the shell shows: each menu's items and the tray's tooltip, as the host last set them. */
export interface ShellView {
    /** The items of each menu, by menu. */
    readonly menus: Readonly<Partial<Record<MenuName, readonly MenuItem[]>>>;
    /** The tray's tooltip, none before the host sets one. */
    readonly tooltip: string | undefined;
}

/** A shell answering no events, with the commands the host sent it. */
export function recordShell(): { readonly shell: Shell; readonly sent: Command[] } {
    // record each command sent, and send no events
    const sent: Command[] = [];
    const silent = new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
    const shell = new Shell(async (command) => void sent.push(command), silent);

    return { shell, sent };
}

/** A shell recording the host's commands and sending the test's events, open until closed. */
export function openShell(): {
    readonly shell: Shell;
    readonly sent: Command[];
    readonly next: (isMatch: (command: Command) => boolean) => Promise<Command>;
    readonly emit: (event: Event) => void;
    readonly close: () => void;
    readonly view: () => ShellView;
} {
    // record each command sent, answering each wait its command matches
    const sent: Command[] = [];
    const waits = new Set<{
        isMatch: (command: Command) => boolean;
        resolve: (command: Command) => void;
    }>();
    const record = (command: Command) => {
        sent.push(command);
        for (const wait of waits) {
            if (wait.isMatch(command)) {
                waits.delete(wait);
                wait.resolve(command);
            }
        }
    };

    // send each event the test emits as a line, and close the pipe once the test asks
    const { promise: closed, resolve: close } = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    let pipe: ReadableStreamDefaultController<Uint8Array> | undefined;
    const events = new ReadableStream<Uint8Array>({
        start: async (controller) => {
            pipe = controller;
            await closed;
            controller.close();
        },
    });
    const emit = (event: Event) => {
        present(pipe, "the event pipe").enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    };
    const shell = new Shell(async (command) => record(command), events);

    return {
        shell,
        sent,
        next: (isMatch) => {
            const { promise, resolve } = Promise.withResolvers<Command>();
            waits.add({ isMatch, resolve });

            return promise;
        },
        emit,
        close: () => close(),
        view: () => view(sent),
    };
}

/** Fold the commands sent so far into what the shell shows. */
function view(sent: readonly Command[]): ShellView {
    // take each menu's last items and the last tooltip
    const menus: Partial<Record<MenuName, readonly MenuItem[]>> = {};
    let tooltip: string | undefined;
    for (const command of sent) {
        if (command.action === "menu.set") {
            menus[command.menu] = command.items;
        } else if (command.action === "tray.set") {
            ({ tooltip } = command);
        }
    }

    return { menus, tooltip };
}
