import { canonicalize, type JsonValue } from "@destack/schema";
import { DeclarationReference } from "@destack/package/declare";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    type Setter,
} from "../solid/reactive.ts";
import type { MenuChoice, MenuEntry, MenuInput, MenuSource } from "../page/menu.ts";
import type { FrameChannel } from "./channel.ts";
import type { FrameRect } from "./method.ts";

/** The choices and values of an input of a framed app's menu, as the app last set them. */
interface FrameMenuInput {
    /** The choices the text finds. */
    readonly choices: readonly MenuChoice[];
    /** The values the objects the action runs on have. */
    readonly values: readonly JsonValue[];
}

/** A framed app's open menu as its shell draws it: the entries and inputs the app sets. */
export class FrameMenu implements MenuSource {
    /** The box the menu opens at, in the window's viewport. */
    readonly anchor: FrameRect;
    /** The entries the app lists. */
    readonly entries: Accessor<readonly MenuEntry[]>;
    /** Set the entries the app lists. */
    readonly #setEntries: Setter<readonly MenuEntry[]>;
    /** Set each followed input, by its action's key. */
    readonly #inputs = new Map<string, Setter<FrameMenuInput>>();
    /** The channel to the app. */
    readonly #channel: FrameChannel<"shell">;
    /** Answer the app once the person closes the menu. */
    readonly #closed: () => void;

    /** Open a framed app's menu at a box in the window, with its first entries. */
    constructor(
        anchor: FrameRect,
        entries: readonly MenuEntry[],
        channel: FrameChannel<"shell">,
        closed: () => void,
    ) {
        // list the entries the app sends, until it closes
        this.anchor = anchor;
        const [listed, setListed] = createSignal(entries, { ownedWrite: true });
        this.entries = listed;
        this.#setEntries = setListed;
        this.#channel = channel;
        this.#closed = closed;
    }

    /** Set the entries the app lists. */
    set(entries: readonly MenuEntry[]): void {
        this.#setEntries(entries);
    }

    /** Set the choices and values of a followed input, ignoring one no longer followed. */
    input(action: DeclarationReference, input: FrameMenuInput): void {
        this.#inputs.get(DeclarationReference.key(action))?.(input);
    }

    /** Follow the input of an entry in the app while its text is not null. */
    follow(entry: MenuEntry, text: Accessor<string | null>): MenuInput {
        // take what the app sets for the input while followed
        const key = DeclarationReference.key(entry.action);
        const [input, setInput] = createSignal<FrameMenuInput>(
            { choices: [], values: [] },
            { ownedWrite: true },
        );
        this.#inputs.set(key, setInput);
        const shortcuts = createMemo(
            () =>
                new Map(
                    input().choices.map((choice) => [canonicalize(choice.value), choice.shortcut]),
                ),
        );

        // ask the app to follow the input by each text, and to stop once the submenu goes
        createEffect(text, (current) =>
            this.#channel.notify("menu.follow", { action: entry.action, text: current }),
        );
        onCleanup(() => {
            this.#inputs.delete(key);
            this.#channel.notify("menu.follow", { action: entry.action, text: null });
        });

        return {
            choices: () => input().choices,
            values: () => input().values,
            shortcut: (value) => shortcuts().get(canonicalize(value)) ?? null,
        };
    }

    /** Run an entry in the app. */
    run(entry: MenuEntry, value: JsonValue | undefined): void {
        this.#channel.notify("menu.run", {
            action: entry.action,
            ...(value === undefined ? {} : { value }),
        });
    }

    /** Show what an entry would do in the app with a value, or stop at undefined. */
    preview(entry: MenuEntry, value: JsonValue | undefined): void {
        this.#channel.notify("menu.preview", { action: entry.action, value: value ?? null });
    }

    /** Create an object with a title in the app for a pick entry. */
    async create(entry: MenuEntry, title: string): Promise<JsonValue | undefined> {
        const value = await this.#channel.request("menu.create", { action: entry.action, title });

        return value ?? undefined;
    }

    /** Write the command that runs an entry in the app. */
    async command(entry: MenuEntry, value: JsonValue | undefined): Promise<string> {
        return await this.#channel.request("menu.command", {
            action: entry.action,
            ...(value === undefined ? {} : { value }),
        });
    }

    /** Close the menu, answering the app; closing it again does nothing more. */
    close(): void {
        this.#closed();
    }
}
