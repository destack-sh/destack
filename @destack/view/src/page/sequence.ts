import { type Keyboard, KeyPress, Shortcut } from "@destack/locale";
import { Keybinding } from "@destack/object";
import { isServer } from "@solidjs/web";
import { type Accessor, createSignal, type Setter } from "solid-js";

/** The time a person has for the next stroke, in milliseconds, half of VS Code's. */
export const STROKE_TIME = 2500;

/** The strokes a person presses after one another, matched against the shortcuts where they are. */
export class ShortcutSequence {
    /** The strokes typed of longer shortcuts, as they write them, undefined between them. */
    readonly typed: Accessor<string | undefined>;
    /** The keybindings that go on from the strokes typed. */
    readonly next: Accessor<readonly Keybinding[]>;
    /** Replace the strokes typed. */
    readonly #setTyped: Setter<string | undefined>;
    /** Replace the keybindings that go on. */
    readonly #setNext: Setter<readonly Keybinding[]>;
    /** The strokes typed, ahead of the signal's next flush. */
    #typed: string | undefined;
    /** The time of the last stroke typed, as events tell it. */
    #at: number;

    /** Start without strokes. */
    constructor() {
        // follow the strokes typed and what goes on from them
        const [typed, setTyped] = createSignal<string | undefined>(undefined, { ownedWrite: true });
        const [next, setNext] = createSignal<readonly Keybinding[]>([], { ownedWrite: true });
        this.typed = typed;
        this.next = next;
        this.#setTyped = setTyped;
        this.#setNext = setNext;
        this.#typed = undefined;
        this.#at = 0;
    }

    /** Read a press: the keybindings it completes, and whether it is a stroke of some shortcut. */
    press(
        event: KeyPress & Pick<KeyboardEvent, "timeStamp">,
        bindings: readonly Keybinding[],
        keyboard: Keyboard,
    ): { readonly bindings: readonly Keybinding[]; readonly isTaken: boolean } {
        // wait while a modifier alone is down, and forget strokes typed too long ago
        if (KeyPress.isModifier(event)) {
            return { bindings: [], isTaken: false };
        }
        if (this.#typed !== undefined && event.timeStamp - this.#at > STROKE_TIME) {
            this.cancel();
        }

        // find the shortcuts that go on from what is typed with this stroke
        const typed = this.#typed;
        const prefix = typed === undefined ? [] : Shortcut.strokes(typed);
        const matches = bindings.flatMap((binding) =>
            Keybinding.on(binding, keyboard).flatMap((key) => {
                // compare the strokes typed, then this one
                const strokes = Shortcut.strokes(key);
                const stroke = strokes[prefix.length];
                const isNext =
                    stroke !== undefined &&
                    prefix.every((each, index) => each === strokes[index]) &&
                    keyboard.matches(stroke, event);

                return isNext ? [{ binding, strokes }] : [];
            }),
        );
        const longer = matches.filter(({ strokes }) => strokes.length > prefix.length + 1);
        const exact = matches.filter(({ strokes }) => strokes.length === prefix.length + 1);
        const [first] = longer;

        // wait for the next stroke of a longer one
        if (first !== undefined) {
            this.#at = event.timeStamp;
            this.#show(first.strokes.slice(0, prefix.length + 1).join(" "), [
                ...new Set(longer.map(({ binding }) => binding)),
            ]);

            return { bindings: [], isTaken: true };
        }
        // take each one it completes, as several actions may share a key
        else if (exact.length > 0) {
            this.cancel();

            return { bindings: [...new Set(exact.map((each) => each.binding))], isTaken: true };
        }

        return { bindings: [], isTaken: false };
    }

    /** Report whether strokes of a longer shortcut are typed. */
    isTyping(): boolean {
        return this.#typed !== undefined;
    }

    /** Forget the strokes typed. */
    cancel(): void {
        this.#show(undefined, []);
    }

    /** Take the strokes typed and what goes on from them, writing no signal on a server. */
    #show(typed: string | undefined, next: readonly Keybinding[]): void {
        this.#typed = typed;
        if (!isServer) {
            this.#setTyped(typed);
            this.#setNext(next);
        }
    }
}
