import { schema } from "@destack/schema";

/** The keys that only hold a stroke's modifiers. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph"]);

/** The shortcut words of the keys whose event names differ from them. */
export const EVENT_KEY_NAMES: Readonly<Record<string, string>> = {
    " ": "space",
    "+": "plus",
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
};

/** A key press as a keyboard event reports it. */
const keyPress = schema.object({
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
export const KeyPress = Object.assign(keyPress, {
    /** Take the press of a keyboard event, as it crosses to another page. */
    of({ key, code, altKey, ctrlKey, metaKey, shiftKey }: KeyPress): KeyPress {
        return { key, code, altKey, ctrlKey, metaKey, shiftKey };
    },

    /** Report whether a press only holds a modifier. */
    isModifier(press: KeyPress): boolean {
        return MODIFIER_KEYS.has(press.key);
    },

    /** Name the character a press typed as shortcuts do, with named keys spelled out. */
    typed(press: KeyPress): string {
        return EVENT_KEY_NAMES[press.key] ?? press.key;
    },

    /** Name a pressed key as shortcuts do: lowercase, with named keys spelled out. */
    name(press: KeyPress): string {
        // read the key the layout produced
        const key = KeyPress.typed(press).toLowerCase();

        // read the letter or digit from the physical key where Option typed another character
        const physical = /^(?:Key([A-Z])|Digit([0-9]))$/u.exec(press.code);
        if (press.altKey && !/^[a-z0-9]$/u.test(key) && physical !== null) {
            return (physical[1] ?? physical[2] ?? key).toLowerCase();
        }

        return key;
    },
});
/** A key press as a keyboard event reports it. */
export type KeyPress = Readonly<schema.Infer<typeof keyPress>>;
