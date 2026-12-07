import { schema } from "@destack/schema";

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

/** The symbols Command platforms label named keys with, after Apple's menus. */
const COMMAND_KEY_LABELS: Readonly<Record<string, string>> = {
    enter: "↵",
    escape: "⎋",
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

/** The shortcut words of the keys whose event names differ from them. */
const EVENT_KEY_NAMES: Readonly<Record<string, string>> = {
    " ": "space",
    "+": "plus",
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
};

/** The key values keyboard events report for the keys shortcuts name otherwise, such as `up`. */
const STROKE_KEY_VALUES: Readonly<Record<string, string>> = Object.fromEntries(
    Object.entries(EVENT_KEY_NAMES).map(([value, name]) => [name, value]),
);

/** A modifier that is pressed with a shortcut's key. */
type ShortcutModifier = "mod" | "ctrl" | "alt" | "shift" | "meta";

/** A letter key. */
type Letter =
    | "a"
    | "b"
    | "c"
    | "d"
    | "e"
    | "f"
    | "g"
    | "h"
    | "i"
    | "j"
    | "k"
    | "l"
    | "m"
    | "n"
    | "o"
    | "p"
    | "q"
    | "r"
    | "s"
    | "t"
    | "u"
    | "v"
    | "w"
    | "x"
    | "y"
    | "z";

/** A digit key. */
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

/** A key a shortcut presses, as its schema reads it. */
type ShortcutKey =
    | Letter
    | Digit
    | "space"
    | "enter"
    | "escape"
    | "tab"
    | "backspace"
    | "delete"
    | "plus"
    | "up"
    | "down"
    | "left"
    | "right"
    | `f${Digit}`
    | `f${Digit}${Digit}`
    | SymbolKey;

/** A symbol key: the character typed, whatever Shift or Option it takes on the person's layout. */
type SymbolKey =
    | "!"
    | '"'
    | "#"
    | "$"
    | "%"
    | "&"
    | "'"
    | "("
    | ")"
    | "*"
    | ","
    | "-"
    | "."
    | "/"
    | ":"
    | ";"
    | "<"
    | "="
    | ">"
    | "?"
    | "@"
    | "["
    | "\\"
    | "]"
    | "^"
    | "_"
    | "`"
    | "{"
    | "|"
    | "}"
    | "~"
    | "plus";

/** The key at the end of a stroke. */
type KeyOf<Text extends string> = Text extends `${string}+${infer Rest}` ? KeyOf<Rest> : Text;

/** A literal stroke the compiler checks, never for one the syntax refuses. */
type StrokeText<Text extends string> = Text extends `${ShortcutModifier}+${infer Rest}`
    ? [StrokeText<Rest>] extends [never]
        ? never
        : Text extends `${"shift" | "alt"}+${string}`
          ? KeyOf<Text> extends SymbolKey
              ? never
              : Text
          : Text
    : Text extends ShortcutKey
      ? Text
      : never;

/** A literal shortcut the compiler checks, never for one the syntax refuses. */
export type ShortcutText<Text extends string> = Text extends `${infer First} ${infer Rest}`
    ? [StrokeText<First>] extends [never]
        ? never
        : [ShortcutText<Rest>] extends [never]
          ? never
          : Text
    : StrokeText<Text>;

/** The symbol keys, each the character typed: ASCII punctuation but `+`, which is `plus`. */
const SYMBOL = "[!-*,-/:-@[-`{-~]";

/** A stroke of a shortcut: a key with the modifiers held, a symbol without Shift or Option. */
const STROKE = `(?:(?:(?:mod|ctrl|alt|shift|meta)\\+)*(?:[a-z0-9]|space|enter|escape|tab|backspace|delete|up|down|left|right|f[0-9]{1,2})|(?:(?:mod|ctrl|meta)\\+)*(?:${SYMBOL}|plus))`;

/** A symbol key of a stroke, matched by the character the layout types. */
const SYMBOL_KEY = new RegExp(`^(?:${SYMBOL}|plus)$`, "u");

/** A key combination, or several pressed after one another, in the syntax editors write. */
export const Shortcut = Object.assign(
    schema.string().regex(new RegExp(`^${STROKE}(?: ${STROKE})*$`, "u")),
    {
        /** Report whether a user agent runs on a platform whose `mod` key is Command. */
        isCommand(userAgent: string): boolean {
            return COMMAND_PLATFORM.test(userAgent);
        },

        /** List the strokes of a shortcut, pressed after one another. */
        strokes(shortcut: string): string[] {
            return shortcut.split(" ");
        },

        /** List the labels of a stroke's modifiers and key the way each platform prints them. */
        labels(stroke: string, isCommand: boolean): string[] {
            // name each modifier, refusing one the syntax lacks, then the key
            const parts = stroke.split("+");
            const key = parts.at(-1) ?? stroke;
            const modifiers = parts.slice(0, -1).map((modifier) => {
                const label = isCommand ? COMMAND_MODIFIERS[modifier] : MODIFIERS[modifier];
                if (label === undefined) {
                    throw new RangeError(`shortcut '${stroke}' has no modifier '${modifier}'`);
                }

                return label;
            });

            // label the key with its symbol on Command platforms, else its name
            const symbol = isCommand ? COMMAND_KEY_LABELS[key] : undefined;

            return [...modifiers, symbol ?? KEY_LABELS[key] ?? key.toUpperCase()];
        },

        /** Write a shortcut for people. */
        format(shortcut: string, isCommand: boolean): string {
            return Shortcut.strokes(shortcut)
                .map((stroke) => Shortcut.labels(stroke, isCommand).join(isCommand ? "" : "+"))
                .join(" ");
        },

        /** List the keys of a stroke as keyboard events call them. */
        keys(stroke: string, isCommand: boolean): string[] {
            return stroke
                .split("+")
                .map((part) => (isCommand ? COMMAND_KEYS[part] : KEYS[part]) ?? part.toUpperCase());
        },

        /** Write a shortcut for `aria-keyshortcuts`, undefined for several strokes. */
        aria(shortcut: string, isCommand: boolean): string | undefined {
            const [stroke, ...others] = Shortcut.strokes(shortcut);

            return stroke === undefined || others.length > 0
                ? undefined
                : Shortcut.keys(stroke, isCommand)
                      .map((key) => ARIA_KEYS[key] ?? key)
                      .join("+");
        },

        /** Read the key press a person makes for a stroke, which `matches` reads back. */
        press(stroke: string, isCommand: boolean): KeyPress {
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
                ctrlKey: modifiers.has("ctrl") || (hasMod && !isCommand),
                metaKey: modifiers.has("meta") || (hasMod && isCommand),
                shiftKey: isShifted,
            };
        },

        /** Report whether a key press presses a stroke. */
        matches(stroke: string, event: KeyPress, isCommand: boolean): boolean {
            // read the modifiers and the stroke's key
            const parts = stroke.split("+");
            const modifiers = new Set(parts.slice(0, -1));
            const hasMod = modifiers.has("mod");

            // match a symbol by the character typed, leaving out the Shift, Option or AltGr typing it
            const key = parts.at(-1) ?? stroke;
            const isSymbol = SYMBOL_KEY.test(key);
            const isAltGraph = isSymbol && !isCommand && event.ctrlKey && event.altKey;
            const isTyped = isSymbol ? key === typedName(event) : key === keyName(event);

            // require exactly the named modifiers otherwise
            return (
                isTyped &&
                (isSymbol || event.altKey === modifiers.has("alt")) &&
                (isSymbol || event.shiftKey === modifiers.has("shift")) &&
                (isAltGraph ||
                    event.ctrlKey === (modifiers.has("ctrl") || (hasMod && !isCommand))) &&
                event.metaKey === (modifiers.has("meta") || (hasMod && isCommand))
            );
        },
    },
);
/** A key combination in the keybinding syntax editors write. */
export type Shortcut = schema.Infer<typeof Shortcut>;

/** A key press as a keyboard event reports it. */
export const KeyPress = schema.object({
    /** The key's value. */
    key: schema.string(),
    /** The physical key, such as `KeyD`, which Option leaves unchanged on Command platforms. */
    code: schema.string(),
    /** Whether Alt or Option was held. */
    altKey: schema.boolean(),
    /** Whether Control was held. */
    ctrlKey: schema.boolean(),
    /** Whether Command or the system key was held. */
    metaKey: schema.boolean(),
    /** Whether Shift was held. */
    shiftKey: schema.boolean(),
});
/** A key press as a keyboard event reports it. */
export type KeyPress = Readonly<schema.Infer<typeof KeyPress>>;

/** Name the character a press typed as shortcuts do, with named keys spelled out. */
function typedName(press: KeyPress): string {
    return EVENT_KEY_NAMES[press.key] ?? press.key;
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

/** Name a pressed key as shortcuts do: lowercase, with named keys spelled out. */
function keyName(press: KeyPress): string {
    // read the key the layout produced
    const key = typedName(press).toLowerCase();

    // read the letter or digit from the physical key where Option typed another character
    const physical = /^(?:Key([A-Z])|Digit([0-9]))$/u.exec(press.code);
    if (press.altKey && !/^[a-z0-9]$/u.test(key) && physical !== null) {
        return (physical[1] ?? physical[2] ?? key).toLowerCase();
    }

    return key;
}
