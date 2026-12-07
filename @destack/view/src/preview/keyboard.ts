import type { KeyPress } from "@destack/locale";
import { flush } from "solid-js";

/** The modifiers a key step lists before its key, with the keyboard event flag each sets. */
const MODIFIERS = new Map<string, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">([
    ["Control", "ctrlKey"],
    ["Meta", "metaKey"],
    ["Alt", "altKey"],
    ["Shift", "shiftKey"],
]);

/** A keyboard that presses keys and fills fields on a document as a person's does. */
export class KeyboardDriver {
    /** The document it types into. */
    readonly document: Document;

    /** Create a keyboard on a document. */
    constructor(document: Document) {
        this.document = document;
    }

    /** Write a key press as press steps do, its modifiers before its key, such as `Control+r`. */
    static text(press: KeyPress): string {
        // refuse the plus key, which the plus signs between the keys leave no room for
        if (press.key === "+") {
            throw new TypeError("a press step cannot write the '+' key");
        }

        // list the modifiers held, then the key
        const held = [...MODIFIERS].filter(([, flag]) => press[flag]).map(([modifier]) => modifier);

        return [...held, press.key].join("+");
    }

    /** Press a key with its modifiers joined by plus signs, such as `Control+r`. */
    press(shortcut: string): void {
        // read the modifiers before the key
        const [key, ...held] = shortcut.split("+").toReversed();
        if (key === undefined || key === "") {
            throw new TypeError(`no key in '${shortcut}'`);
        }
        const flags = new Set<string>();
        for (const modifier of held) {
            const flag = MODIFIERS.get(modifier);
            if (flag === undefined) {
                throw new TypeError(`unknown modifier '${modifier}' in '${shortcut}'`);
            }
            flags.add(flag);
        }

        // press the key with them
        this.dispatch({
            key,
            code: keyCode(key),
            altKey: flags.has("altKey"),
            ctrlKey: flags.has("ctrlKey"),
            metaKey: flags.has("metaKey"),
            shiftKey: flags.has("shiftKey"),
        });
    }

    /** Dispatch a key press down and up on the focused element, each settling as its own task. */
    dispatch(press: KeyPress): void {
        const target = this.document.activeElement ?? this.document.body;
        for (const type of ["keydown", "keyup"]) {
            flush();
            target.dispatchEvent(
                new KeyboardEvent(type, { ...press, bubbles: true, cancelable: true }),
            );
        }
    }

    /** Replace a field's value as a person typing it would, focusing it first. */
    fill(element: HTMLElement, value: string): void {
        if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
            throw new TypeError("only a field can be filled");
        }
        element.focus();
        element.value = value;
        element.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
    }
}

/** Read the physical key a key value sits on in a US layout, such as `KeyT` for `t`. */
function keyCode(key: string): string {
    if (/^[a-z]$/iu.test(key)) {
        return `Key${key.toUpperCase()}`;
    } else if (/^[0-9]$/u.test(key)) {
        return `Digit${key}`;
    }

    return key === " " ? "Space" : key;
}
