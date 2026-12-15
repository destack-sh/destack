import { type KeyPress, Keyboard } from "@destack/locale";
import { flush } from "solid-js";
import type { Modifier } from "../step.ts";

/** The modifiers a key step lists before its key, with the keyboard event flag each sets. */
const MODIFIERS = new Map<string, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">([
    ["Control", "ctrlKey"],
    ["Meta", "metaKey"],
    ["Alt", "altKey"],
    ["Shift", "shiftKey"],
]);

/** The elements Tab can focus. */
const TABBABLE = [
    "a[href]",
    "button:not(:disabled)",
    "input:not(:disabled):not([type=hidden])",
    "select:not(:disabled)",
    "textarea:not(:disabled)",
    "[tabindex]",
    "[contenteditable=true]",
    "[contenteditable='']",
].join(", ");

/** The input types that act as buttons. */
const BUTTON_TYPES = new Set(["button", "submit", "reset", "checkbox", "radio"]);

/** The input types of key edits. */
type EditType = "insertText" | "insertParagraph" | "deleteContentBackward" | "deleteContentForward";

/** The edit of each editing key, in single-line and multiline fields. */
const EDITS = new Map<
    string,
    { readonly line: EditType | undefined; readonly lines: EditType | undefined }
>([
    ["Backspace", { line: "deleteContentBackward", lines: "deleteContentBackward" }],
    ["Delete", { line: "deleteContentForward", lines: "deleteContentForward" }],
    ["Enter", { line: undefined, lines: "insertParagraph" }],
]);

/**
 * A keyboard that presses keys and fills fields on a document.
 *
 * It runs the default actions itself, since browsers skip them for untrusted events.
 */
export class KeyboardDriver {
    /** The document it types into. */
    readonly document: Document;

    /** The platform keyboard, which sets the key `ControlOrMeta` presses. */
    readonly keyboard: Keyboard;

    /** The modifier keys held down, by the event flag each sets. */
    readonly held = new Set<"ctrlKey" | "metaKey" | "altKey" | "shiftKey">();

    /** Create a keyboard on a document. */
    constructor(document: Document) {
        // read the platform from the user agent
        const view = document.defaultView;
        if (view === null) {
            throw new TypeError("a keyboard needs a document in a window");
        }
        this.document = document;
        this.keyboard = Keyboard.of(view.navigator.userAgent);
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
        const flags = new Set<string>(this.held);
        for (const modifier of held) {
            flags.add(this.#flag(modifier));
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

    /** Hold a modifier key down, which later presses and pointer events carry. */
    down(modifier: Modifier): void {
        this.held.add(this.#flag(modifier));
        this.#send("keydown", modifier);
    }

    /** Let go of a held modifier key. */
    up(modifier: Modifier): void {
        this.held.delete(this.#flag(modifier));
        this.#send("keyup", modifier);
    }

    /** Read the modifier flags of the keys held down, as events carry them. */
    modifiers(): {
        readonly altKey: boolean;
        readonly ctrlKey: boolean;
        readonly metaKey: boolean;
        readonly shiftKey: boolean;
    } {
        return {
            altKey: this.held.has("altKey"),
            ctrlKey: this.held.has("ctrlKey"),
            metaKey: this.held.has("metaKey"),
            shiftKey: this.held.has("shiftKey"),
        };
    }

    /** Read a modifier's event flag, `ControlOrMeta` by the platform. */
    #flag(modifier: string): "ctrlKey" | "metaKey" | "altKey" | "shiftKey" {
        // take the platform's command key, else the named one
        const command = this.keyboard.isCommand ? "metaKey" : "ctrlKey";
        const flag = modifier === "ControlOrMeta" ? command : MODIFIERS.get(modifier);
        if (flag === undefined) {
            throw new TypeError(`unknown modifier '${modifier}'`);
        }

        return flag;
    }

    /** Send a modifier key's own event to the focused element, with the keys held. */
    #send(type: "keydown" | "keyup", modifier: Modifier): void {
        // name the key, `ControlOrMeta` by the platform, on its left side
        const command = this.keyboard.isCommand ? "Meta" : "Control";
        const key = modifier === "ControlOrMeta" ? command : modifier;

        // send it to the focus
        const target = this.document.activeElement ?? this.document.body;
        flush();
        target.dispatchEvent(
            new KeyboardEvent(type, {
                key,
                code: `${key}Left`,
                ...this.modifiers(),
                bubbles: true,
            }),
        );
    }

    /** Dispatch a key press down and up on the focused element, each settling as its own task. */
    dispatch(press: KeyPress): void {
        // press the key down
        const target = this.document.activeElement ?? this.document.body;
        const options = { ...press, bubbles: true, cancelable: true };
        flush();
        const isDown = target.dispatchEvent(new KeyboardEvent("keydown", options));
        const isPlain = !press.ctrlKey && !press.metaKey && !press.altKey;

        // run the default action of an unmodified, unprevented press
        if (isDown && isPlain) {
            this.#act(target, press);
        }

        // release the key, Space clicking a button
        flush();
        const isUp = target.dispatchEvent(new KeyboardEvent("keyup", options));
        if (isDown && isUp && isPlain && press.key === " " && KeyboardDriver.#isButton(target)) {
            target.click();
        }
    }

    /** Run a key's default action. */
    #act(target: Element, press: KeyPress): void {
        // move the focus
        if (press.key === "Tab") {
            this.#tab(target, press.shiftKey ? -1 : 1);
        }
        // close the dialog
        else if (press.key === "Escape") {
            this.#cancel();
        }
        // click the button
        else if (press.key === "Enter" && KeyboardDriver.#isButton(target)) {
            target.click();
        }
        // edit
        else {
            KeyboardDriver.#edit(target, press.key);
        }
    }

    /** Edit a field or editable element by a key. */
    static #edit(target: Element, key: string): void {
        // find the edit
        const isField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
        const isEditable = isField || (target instanceof HTMLElement && target.isContentEditable);
        const edit = EDITS.get(key);
        const isLines = !(target instanceof HTMLInputElement);
        const type: EditType | undefined =
            key.length === 1 ? "insertText" : isLines ? edit?.lines : edit?.line;
        if (!isEditable || type === undefined) {
            return;
        }

        // send beforeinput, which an editor may prevent
        const data = type === "insertText" ? key : null;
        const announced = { inputType: type, data, bubbles: true, cancelable: true };
        if (!target.dispatchEvent(new InputEvent("beforeinput", announced))) {
            return;
        }

        // apply it to a field, and leave editable elements to their editor
        if (isField) {
            KeyboardDriver.#apply(target, type, data);
            target.dispatchEvent(new InputEvent("input", { inputType: type, data, bubbles: true }));
        }
    }

    /** Apply an edit at a field's selection. */
    static #apply(
        field: HTMLInputElement | HTMLTextAreaElement,
        type: EditType,
        data: string | null,
    ) {
        // read the selection, a deletion widening a caret by one character
        const { value } = field;
        let start = field.selectionStart ?? value.length;
        let end = field.selectionEnd ?? value.length;
        if (start === end && type === "deleteContentBackward") {
            start = Math.max(start - 1, 0);
        } else if (start === end && type === "deleteContentForward") {
            end = Math.min(end + 1, value.length);
        }

        // replace the selection and move the caret after it
        const inserted =
            type === "insertText" ? (data ?? "") : type === "insertParagraph" ? "\n" : "";
        field.value = value.slice(0, start) + inserted + value.slice(end);
        field.setSelectionRange(start + inserted.length, start + inserted.length);
    }

    /** Close the topmost modal dialog. */
    #cancel(): void {
        // find it, the topmost open dialog where `:modal` matches nothing
        // NOTE #Robustness: happy-dom opens modal dialogs but matches none by `:modal`
        const modal = [...this.document.querySelectorAll("dialog:modal")];
        const dialogs =
            modal.length > 0 ? modal : [...this.document.querySelectorAll("dialog[open]")];
        const dialog = dialogs.at(-1);

        // close it unless cancel is prevented
        if (dialog instanceof HTMLDialogElement) {
            const isAllowed = dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
            if (isAllowed) {
                dialog.close();
            }
        }
    }

    /** Move the focus forward or back in tab order. */
    #tab(from: Element, step: 1 | -1): void {
        // list the focusable elements in tab order
        const candidates = [...this.document.querySelectorAll<HTMLElement>(TABBABLE)].filter(
            (element) => element.tabIndex >= 0 && !element.closest("[inert], [hidden]"),
        );
        const positive = candidates.filter((element) => element.tabIndex > 0);
        const ordered = [
            ...positive.toSorted((left, right) => left.tabIndex - right.tabIndex),
            ...candidates.filter((element) => element.tabIndex === 0),
        ];

        // focus the next one, wrapping around
        const index = ordered.findIndex((element) => element === from);
        const next =
            index === -1
                ? ordered.at(step === 1 ? 0 : -1)
                : ordered.at((index + step) % ordered.length);
        next?.focus();
    }

    /** Check whether an element is a button. */
    static #isButton(target: Element): target is HTMLButtonElement | HTMLInputElement {
        return (
            target instanceof HTMLButtonElement ||
            (target instanceof HTMLInputElement && BUTTON_TYPES.has(target.type))
        );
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
