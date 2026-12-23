import { schema } from "@destack/schema";
import { Locator } from "./locator.ts";

/** A point relative to an element's top left corner, in CSS pixels. */
const Position = schema.object({
    /** The distance from the left edge. */
    x: schema.number(),
    /** The distance from the top edge. */
    y: schema.number(),
});

/** A button of the pointer. */
const Button = schema.enum(["primary", "secondary"]);

/** A modifier key a person holds across steps, `ControlOrMeta` for the platform's command key. */
export const Modifier = schema.enum(["Shift", "Control", "Alt", "Meta", "ControlOrMeta"]);
/** A modifier key a person holds across steps. */
export type Modifier = schema.Infer<typeof Modifier>;

/** A file on the clipboard: its name, media type and bytes. */
export const ClipboardFile = schema.object({
    /** The file's name, such as `plan.png`. */
    name: schema.string().min(1),
    /** The media type, such as `image/png`. */
    type: schema.string().min(1),
    /** The bytes, in base64. */
    base64: schema.base64(),
});
/** A file on the clipboard. */
export type ClipboardFile = schema.Infer<typeof ClipboardFile>;

/** A person by name, such as `alice`. */
const Actor = schema.string().regex(/^[a-z][a-zA-Z0-9]*$/u);

/** One input step a person takes on a page, after WebDriver BiDi's input actions. */
export const Step = schema.union([
    schema.object({
        /** Move the focus to the element, as the keyboard does. */
        focus: Locator,
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Click the element. */
        click: Locator,
        /** The button, the primary one when absent. */
        button: Button.exactOptional(),
        /** The clicks in a row, one when absent, two for a double click. */
        clickCount: schema.number().int().min(1).exactOptional(),
        /** The point on the element, its center by default. */
        position: Position.exactOptional(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Move the pointer onto the element. */
        pointerMove: Locator,
        /** The point on the element, its center by default. */
        position: Position.exactOptional(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Press a button of the pointer, the primary one when absent. */
        pointerDown: schema.object({ button: Button.exactOptional() }),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Release the button of the pointer. */
        pointerUp: schema.object({}),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Turn the wheel where the pointer is, by CSS pixels. */
        wheel: schema.object({
            deltaX: schema.number().exactOptional(),
            deltaY: schema.number().exactOptional(),
        }),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Press a key with its modifiers, such as `ArrowDown` or `Control+r`. */
        press: schema.string().min(1),
        /** The element to focus first, the focused element when absent. */
        target: Locator.exactOptional(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Hold a modifier key down until a keyUp step. */
        keyDown: Modifier,
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Let go of a modifier key a step held down. */
        keyUp: Modifier,
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Compose text with an input method: each draft in turn, then the last one written. */
        compose: schema.array(schema.string().min(1)).min(1),
        /** The characters before the caret the drafts replace, as a keyboard correcting a word. */
        replace: schema.number().int().min(1).exactOptional(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Run an action by its name, as the `action` global says. */
        run: schema.string().min(1),
        /** The element it runs at, the focused element when absent. */
        target: Locator.exactOptional(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Paste files into the element. */
        paste: Locator,
        /** The files on the clipboard. */
        files: schema.array(ClipboardFile).min(1),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Drag files over the element's center from the desktop, without letting go. */
        dragOver: Locator,
        /** The files dragged. */
        files: schema.array(ClipboardFile).min(1),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Drop files onto the element's center, as a drag from the desktop does. */
        drop: Locator,
        /** The files dragged. */
        files: schema.array(ClipboardFile).min(1),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Replace a field's value as a person typing it would. */
        fill: Locator,
        /** The new value. */
        value: schema.string(),
        /** The person. */
        as: Actor.exactOptional(),
    }),
    schema.object({
        /** Go back with the browser's button or the edge of the screen. */
        goBack: schema.object({}),
    }),
    schema.object({
        /** End the sign-in of a node's person, `device` for the page's. */
        signOut: schema.string().min(1),
    }),
]);
/** One input step a person takes on a page. */
export type Step = schema.Infer<typeof Step>;

/** A step running an action, which a page plays as the input that runs it. */
export type ActionStep = Extract<Step, { readonly run: string }>;
