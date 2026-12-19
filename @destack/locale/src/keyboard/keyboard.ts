import { KeyPress, EVENT_KEY_NAMES } from "./press.ts";
import { Shortcut, Stroke, SYMBOL_KEY } from "./shortcut.ts";

/** The user agents of platforms whose `mod` key is Command. */
const COMMAND_PLATFORM = /Mac|iPhone|iPad/u;

/** The symbols Command platforms label each modifier with. */
const COMMAND_MODIFIERS: Readonly<Record<string, string>> = {
    mod: "⌘",
    meta: "⌘",
    ctrl: "⌃",
    alt: "⌥",
    shift: "⇧",
};

/** The words other platforms label each modifier with. */
const MODIFIERS: Readonly<Record<string, string>> = {
    mod: "Ctrl",
    meta: "Win",
    ctrl: "Ctrl",
    alt: "Alt",
    shift: "Shift",
};

/** The labels of named keys on Command platforms, after Apple's menus and key caps. */
const COMMAND_KEY_LABELS: Readonly<Record<string, string>> = {
    enter: "↵",
    escape: "Esc",
    tab: "⇥",
    backspace: "⌫",
    delete: "⌦",
};

/** The labels of named keys. */
const KEY_LABELS: Readonly<Record<string, string>> = {
    space: "Space",
    enter: "Enter",
    escape: "Esc",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    plus: "+",
    up: "↑",
    down: "↓",
    left: "←",
    right: "→",
};

/** The keys keyboard events name for the shortcut words on Command platforms. */
const COMMAND_KEYS: Readonly<Record<string, string>> = {
    mod: "Meta",
    meta: "Meta",
    ctrl: "Control",
    alt: "Alt",
    shift: "Shift",
    space: " ",
    enter: "Enter",
    escape: "Escape",
    tab: "Tab",
    backspace: "Backspace",
    delete: "Delete",
    plus: "+",
    up: "ArrowUp",
    down: "ArrowDown",
    left: "ArrowLeft",
    right: "ArrowRight",
};

/** The keys keyboard events name for the shortcut words elsewhere. */
const KEYS: Readonly<Record<string, string>> = { ...COMMAND_KEYS, mod: "Control" };

/** The keys screen readers are told by another word than their event's. */
const ARIA_KEYS: Readonly<Record<string, string>> = { " ": "Space", "+": "Plus" };

/** The key values keyboard events report for the keys shortcuts name otherwise, such as `up`. */
const STROKE_KEY_VALUES: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(EVENT_KEY_NAMES).map(([value, name]) => [name, value]),
);

/** A person's keyboard: whether `mod` is Command, and how it labels and presses strokes. */
export class Keyboard {
    /** Whether `mod` is Command, as on Apple's platforms, else Control. */
    readonly isCommand: boolean;

    /** Create a keyboard whose `mod` is Command or Control. */
    constructor({ isCommand }: { readonly isCommand: boolean }) {
        this.isCommand = isCommand;
    }

    /** Read the keyboard of a user agent's platform. */
    static of(userAgent: string): Keyboard {
        return new Keyboard({ isCommand: COMMAND_PLATFORM.test(userAgent) });
    }

    /** Check whether a key press types one character, with no shortcut modifier. */
    static isPrintable(press: {
        readonly key: string;
        readonly ctrlKey: boolean;
        readonly metaKey: boolean;
        readonly altKey: boolean;
    }): boolean {
        return press.key.length === 1 && !press.ctrlKey && !press.metaKey && !press.altKey;
    }

    /** List the labels of a stroke's modifiers and key the way this keyboard prints them. */
    labels(stroke: Stroke): string[] {
        // name each modifier, refusing one the syntax lacks, then the key
        const parts = stroke.split("+");
        const key = parts.at(-1) ?? stroke;
        const modifiers = parts.slice(0, -1).map((modifier) => {
            const label = this.isCommand ? COMMAND_MODIFIERS[modifier] : MODIFIERS[modifier];
            if (label === undefined) {
                throw new RangeError(`shortcut '${stroke}' has no modifier '${modifier}'`);
            }

            return label;
        });

        // label the key with its symbol on Command platforms, else its name
        const symbol = this.isCommand ? COMMAND_KEY_LABELS[key] : undefined;

        return [...modifiers, symbol ?? KEY_LABELS[key] ?? key.toUpperCase()];
    }

    /** Write a shortcut for people. */
    format(shortcut: Shortcut): string {
        return Shortcut.strokes(shortcut)
            .map((stroke) => this.labels(stroke).join(this.isCommand ? "" : "+"))
            .join(" ");
    }

    /** List the keys of a stroke as keyboard events call them. */
    #keys(stroke: Stroke): string[] {
        return stroke
            .split("+")
            .map(
                (part) => (this.isCommand ? COMMAND_KEYS[part] : KEYS[part]) ?? part.toUpperCase(),
            );
    }

    /** Write a shortcut for `aria-keyshortcuts`, undefined for several strokes. */
    aria(shortcut: Shortcut): string | undefined {
        const [stroke, ...others] = Shortcut.strokes(shortcut);

        return stroke === undefined || others.length > 0
            ? undefined
            : this.#keys(stroke)
                  .map((key) => ARIA_KEYS[key] ?? key)
                  .join("+");
    }

    /** Read the key press a person makes for a stroke, which `matches` reads back. */
    press(stroke: Stroke): KeyPress {
        // read the modifiers and the stroke's key
        const parts = stroke.split("+");
        const modifiers = new Set(parts.slice(0, -1));
        const hasMod = modifiers.has("mod");
        const name = parts.at(-1) ?? stroke;

        // type a letter in its case, and a named key as events spell it, such as `Enter`
        const isShifted = modifiers.has("shift");
        const isCharacter = name.length === 1;
        const letter = isShifted ? name.toUpperCase() : name;
        const named = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
        const key = STROKE_KEY_VALUES[name] ?? (isCharacter ? letter : named);

        return {
            key,
            code: codeOf(name, key),
            altKey: modifiers.has("alt"),
            ctrlKey: modifiers.has("ctrl") || (hasMod && !this.isCommand),
            metaKey: modifiers.has("meta") || (hasMod && this.isCommand),
            shiftKey: isShifted,
        };
    }

    /** Read the stroke of a key press, or undefined for a modifier alone. */
    stroke(press: KeyPress): Stroke | undefined {
        // read the key, and read a symbol as its typed character
        const name = KeyPress.name(press);
        const isSymbol = SYMBOL_KEY.test(KeyPress.typed(press));
        const key = isSymbol ? KeyPress.typed(press) : name;
        const isAltGraph = isSymbol && !this.isCommand && press.ctrlKey && press.altKey;

        // read the modifiers in the order strokes write them
        const held = {
            mod: this.isCommand ? press.metaKey : press.ctrlKey && !isAltGraph,
            ctrl: this.isCommand && press.ctrlKey,
            alt: !isSymbol && press.altKey,
            shift: !isSymbol && press.shiftKey,
            meta: !this.isCommand && press.metaKey,
        };
        const modifiers = Object.entries(held).flatMap(([modifier, isHeld]) =>
            isHeld ? [modifier] : [],
        );
        const stroke = [...modifiers, key].join("+");

        // skip a modifier alone and an invalid stroke
        return KeyPress.isModifier(press) || !Stroke.safeParse(stroke).success ? undefined : stroke;
    }

    /** Report whether a key press presses a stroke. */
    matches(stroke: Stroke, press: KeyPress): boolean {
        // read the modifiers and the stroke's key
        const parts = stroke.split("+");
        const modifiers = new Set(parts.slice(0, -1));
        const hasMod = modifiers.has("mod");

        // match a symbol by the character typed, leaving out the Shift, Option or AltGr typing it
        const key = parts.at(-1) ?? stroke;
        const isSymbol = SYMBOL_KEY.test(key);
        const isAltGraph = isSymbol && !this.isCommand && press.ctrlKey && press.altKey;
        const isTyped = isSymbol ? key === KeyPress.typed(press) : key === KeyPress.name(press);

        // require exactly the named modifiers otherwise
        return (
            isTyped &&
            (isSymbol || press.altKey === modifiers.has("alt")) &&
            (isSymbol || press.shiftKey === modifiers.has("shift")) &&
            (isAltGraph ||
                press.ctrlKey === (modifiers.has("ctrl") || (hasMod && !this.isCommand))) &&
            press.metaKey === (modifiers.has("meta") || (hasMod && this.isCommand))
        );
    }
}

/** Name the physical key of a stroke's key, none for a symbol, which layouts place anywhere. */
function codeOf(name: string, key: string): string {
    // a letter
    if (/^[a-z]$/u.test(name)) {
        return `Key${name.toUpperCase()}`;
    }
    // a digit
    else if (/^[0-9]$/u.test(name)) {
        return `Digit${name}`;
    }
    // space, named apart from the character it types
    else if (name === "space") {
        return "Space";
    }
    // a symbol
    else if (name.length === 1 || name === "plus") {
        return "";
    }
    // a named key, such as `Enter`
    else {
        return key;
    }
}
