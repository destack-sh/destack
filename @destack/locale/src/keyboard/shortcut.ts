import { schema } from "@destack/schema";

/** The symbol keys, each the character typed: ASCII punctuation but `+`, which is `plus`. */
const SYMBOL = "[!-*,-/:-@[-`{-~]";

/** A stroke of a shortcut: a key with the modifiers held, a symbol without Shift or Option. */
const STROKE = `(?:(?:(?:mod|ctrl|alt|shift|meta)\\+)*(?:[a-z0-9]|space|enter|escape|tab|backspace|delete|up|down|left|right|f[0-9]{1,2})|(?:(?:mod|ctrl|meta)\\+)*(?:${SYMBOL}|plus))`;

/** A symbol key of a stroke, matched by the character the layout types. */
export const SYMBOL_KEY = new RegExp(`^(?:${SYMBOL}|plus)$`, "u");

/** One key with the modifiers held, such as `mod+shift+s`. */
export const Stroke = schema.string().regex(new RegExp(`^${STROKE}$`, "u"));
/** One key with the modifiers held, such as `mod+shift+s`. */
export type Stroke = schema.Infer<typeof Stroke>;

/** A key combination, or several pressed after one another, in the syntax editors write. */
export const Shortcut = Object.assign(
    schema
        .string()
        .regex(new RegExp(`^${STROKE}(?: ${STROKE})*$`, "u"))
        .meta({ id: "locale.shortcut", title: "Shortcut" }),
    {
        /** List the strokes of a shortcut, pressed after one another. */
        strokes(shortcut: Shortcut): Stroke[] {
            return shortcut.split(" ");
        },
    },
);
/** A key combination in the keybinding syntax editors write. */
export type Shortcut = schema.Infer<typeof Shortcut>;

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
