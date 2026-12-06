import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { TextEditor } from "./text-editor.tsx";
import {
    textEditorDocument,
    textEditorEmpty,
    textEditorLarge,
    textEditorPage,
    textEditorPlan,
    textEditorSuggestions,
    textEditorTogether,
} from "./text-editor.scenario.tsx";

/** A page's title. */
const title = { role: "textbox", name: "Title" };

/** The first block of a page's body. */
const opening = { css: '[aria-label="Plan"] > :first-child > :first-child' };

/** The empty text. */
const notes = { role: "textbox", name: "Notes" };

/** The suggestions over a text. */
const suggested = { css: "[data-suggestion]" };

/** Continue the todos with Enter, then leave them with Enter on an empty one. */
export const textEditorContinueTodos = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "continueTodos",
    description: t`Continue the todos with Enter, then leave them with Enter on an empty one.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Book the venue" } },
        { press: "End" },
        { press: "Enter" },
        ..."Cater".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
            then: [{ count: { role: "checkbox" }, is: 4 }],
        },
        {
            press: "Enter",
            then: [
                { count: { role: "checkbox" }, is: 3 },
                { count: { text: "Cater" }, is: 1 },
            ],
        },
    ],
});

/** Write a heading and a bold word into an empty text with Markdown shortcuts. */
export const textEditorWriteByShortcuts = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeByShortcuts",
    description: t`Write a heading and a bold word into an empty text, by its shortcuts.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."# Notes".split("").map((key) => ({ press: key })),
        { press: "Enter", then: [{ count: { role: "heading", name: "Notes" }, is: 1 }] },
        ..."Go now".split("").map((key) => ({ press: key })),
        { press: "Shift+ArrowLeft" },
        { press: "Shift+ArrowLeft" },
        { press: "Shift+ArrowLeft" },
        { press: "ControlOrMeta+b", then: [{ count: { css: "strong" }, is: 1 }] },
        { press: "Backspace", then: [{ count: { text: "Go" }, is: 1 }] },
    ],
});

/** Turn the quote into a paragraph with Backspace at its start, then join it to the todo before. */
export const textEditorJoinLines = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "joinLines",
    description: t`Turn the quote into a paragraph with Backspace at its start, then join it to the todo before.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        {
            click: { text: "Small and early beats big and late." },
            then: [{ count: { css: "blockquote" }, is: 1 }],
        },
        { press: "Home" },
        { press: "Backspace", then: [{ count: { css: "blockquote" }, is: 0 }] },
        {
            press: "Backspace",
            then: [{ count: { text: "Book the venueSmall and early beats big and late." }, is: 1 }],
        },
    ],
});

/** Turn a line into a heading from the slash menu by a keyword. */
export const textEditorTurnFromMenu = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "turnFromMenu",
    description: t`Turn a line into a heading from the slash menu, searching it by its keyword.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { press: "/", then: [{ count: { role: "option" }, is: 20 }] },
        { press: "h" },
        { press: "2", then: [{ count: { role: "option" }, is: 2 }] },
        { press: "Enter", then: [{ count: { role: "option" }, is: 0 }] },
        ..."Goals".split("").map((key) => ({ press: key })),
        { press: "Escape", then: [{ count: { role: "heading", name: "Goals" }, is: 1 }] },
    ],
});

/** Italicize and link selected words from the bubble over them. */
export const textEditorFormatFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "formatFromBubble",
    description: t`Italicize and link selected words from the bubble over them.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Read the plan".split("").map((key) => ({ press: key })),
        ...[0, 1, 2, 3].map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Italic" },
            then: [
                { count: { css: "em" }, is: 1 },
                { count: { role: "button", name: "Italic", pressed: true }, is: 1 },
            ],
        },
        { press: "ControlOrMeta+k", then: [{ focused: {}, is: "Address" }] },
        ..."https://destack.sh".split("").map((key) => ({ press: key })),
        { press: "Enter", then: [{ count: { role: "link", name: "plan" }, is: 1 }] },
    ],
});

/** Turn a line into a quote from the bubble's block select, then open its colors. */
export const textEditorTurnFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "turnFromBubble",
    description: t`Turn a line into a quote from the bubble's block select, then open its colors.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship it".split("").map((key) => ({ press: key })),
        ..."Ship it".split("").map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Turn into: Text" },
            then: [{ visible: { role: "menuitemradio", name: "Quote" }, is: true }],
        },
        ..."quo".split("").map((key) => ({ press: key })),
        {
            click: { role: "menuitemradio", name: "Quote" },
            then: [
                { count: { css: "blockquote" }, is: 1 },
                { focused: {}, is: "Notes" },
            ],
        },
        {
            click: { role: "button", name: "Color" },
            then: [{ count: { role: "menuitemradio", name: "Red" }, is: 2 }],
        },
    ],
});

/** Duplicate a todo and turn another into a heading from the handle beside them. */
export const textEditorActFromHandle = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "actFromHandle",
    description: t`Duplicate a todo and turn another into a heading from the handle beside them.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { pointerMove: { text: "Book the venue" } },
        { click: { role: "button", name: "Open block menu" } },
        {
            click: { role: "menuitem", name: "Duplicate" },
            then: [{ count: { text: "Book the venue" }, is: 2 }],
        },
        { pointerMove: { text: "Pick a date" } },
        { click: { role: "button", name: "Open block menu" } },
        { click: { role: "menuitem", name: "Turn into" } },
        {
            click: { role: "menuitem", name: "Heading 2" },
            then: [{ count: { role: "heading", name: "Pick a date" }, is: 1 }],
        },
    ],
});

/** Sweep lines into a block selection from the margin, then select a table row from its grip. */
export const textEditorSelectFromMargin = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "selectFromMargin",
    description: t`Sweep lines into a block selection from the margin, then select a table row from its grip.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Steps" }, position: { x: -40, y: 4 } },
        { pointerDown: {} },
        { pointerMove: { text: "Write the email" }, position: { x: -40, y: 4 } },
        {
            pointerUp: {},
            then: [
                {
                    texts: { css: "[data-selected]" },
                    is: ["Steps", "Invite the teams", "Write the email"],
                },
            ],
        },
        { wheel: { deltaY: 400 } },
        { pointerMove: { text: "4,000" } },
        {
            click: { role: "button", name: "Open row menu" },
            then: [
                { texts: { css: "[data-selected]" }, is: ["Venue", "4,000", "Grace"] },
                { count: { role: "menuitem", name: "Background" }, is: 1 },
            ],
        },
    ],
});

/** Drag a todo by its handle above the todo before it, and drop it there. */
export const textEditorDragLine = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "dragLine",
    description: t`Drag a todo by its handle above the todo before it, and drop it there.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { pointerMove: { text: "Book the venue" } },
        { pointerMove: { role: "button", name: "Open block menu" } },
        { pointerDown: {} },
        { pointerMove: { text: "Pick a date" }, position: { x: 10, y: 2 } },
        {
            pointerMove: { text: "Pick a date" },
            position: { x: 12, y: 3 },
            then: [{ count: { css: "[data-slot=text-editor-drop]" }, is: 1 }],
        },
        {
            pointerUp: {},
            then: [
                {
                    texts: { css: "[data-type=todo]" },
                    is: ["Book the venue", "Pick a date"],
                },
                { count: { css: "[data-slot=text-editor-drop]" }, is: 0 },
                { count: { role: "menu" }, is: 0 },
            ],
        },
    ],
});

/** Mention a person by typing an at sign and the start of their name. */
export const textEditorMention = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "mention",
    description: t`Mention a person by typing an at sign and the start of their name.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Book the venue" } },
        { press: "End" },
        ..." with @gr".split("").map((key) => ({ press: key })),
        {
            press: "a",
            then: [{ names: { role: "option" }, is: ["Grace Hopper"] }],
        },
        {
            press: "Enter",
            then: [
                { count: { role: "listbox", name: "People" }, is: 0 },
                { text: { css: "[data-mention]" }, is: "@Grace Hopper" },
            ],
        },
        ..."soo".split("").map((key) => ({ press: key })),
        {
            press: "n",
            then: [
                {
                    texts: { css: "[data-type=todo]" },
                    is: ["Pick a date", "Book the venue with @Grace Hopper soon"],
                },
            ],
        },
    ],
});

/** Show each empty line's placeholder: the text's, then a heading's title. */
export const textEditorPlaceholders = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "placeholders",
    description: t`Show what each empty line asks for: the text's placeholder, then a heading's name.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        {
            click: { role: "textbox", name: "Notes" },
            then: [{ texts: { css: "[data-placeholder]" }, is: ["Write, or type / for blocks…"] }],
        },
        { press: "#" },
        {
            press: " ",
            then: [{ texts: { css: "[data-placeholder]" }, is: ["Heading 1"] }],
        },
        ..."Notes".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-placeholder]" }, is: ["Write, or type / for blocks…"] },
                { visible: { css: "[data-placeholder]" }, is: true },
            ],
        },
    ],
});

/** Select lines as blocks with Escape and Shift, move them, then remove them. */
export const textEditorSelectBlocks = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "selectBlocks",
    description: t`Select lines as blocks with Escape and Shift, move them, then remove them.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Pick a date" } },
        {
            press: "Escape",
            then: [{ texts: { css: "[data-selected]" }, is: ["Pick a date"] }],
        },
        {
            press: "Shift+ArrowDown",
            then: [{ texts: { css: "[data-selected]" }, is: ["Pick a date", "Book the venue"] }],
        },
        {
            press: "a",
            then: [{ texts: { css: "[data-type=todo]" }, is: ["Pick a date", "Book the venue"] }],
        },
        {
            press: "ControlOrMeta+Shift+ArrowUp",
            then: [
                {
                    texts: { css: "[data-line]:not([data-type=embed])" },
                    is: [
                        "Launch plan",
                        "Ship the beta to the first ten teams.",
                        "Pick a date",
                        "Book the venue",
                        "Invite the teams",
                        "Write the email",
                        "Small and early beats big and late.",
                    ],
                },
                { texts: { css: "[data-selected]" }, is: ["Pick a date", "Book the venue"] },
            ],
        },
        {
            press: "Backspace",
            then: [
                { count: { css: "[data-type=todo]" }, is: 0 },
                { count: { css: "[data-selected]" }, is: 0 },
            ],
        },
    ],
});

/** Read a document with every block kind, then select table cells. */
export const textEditorReadDocument = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "readDocument",
    description: t`Read a document of every kind of block from top to bottom, then select its table's cells.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            pointerMove: { role: "heading", name: "Launch plan" },
            then: [
                { count: { css: "table" }, is: 1 },
                { count: { css: "pre" }, is: 3 },
                { count: { role: "checkbox" }, is: 2 },
            ],
        },
        { wheel: { deltaY: 700 } },
        { wheel: { deltaY: 700 } },
        { click: { text: "Venue" } },
        { press: "Shift+ArrowDown" },
        {
            press: "Shift+ArrowRight",
            then: [{ texts: { css: "[data-selected]" }, is: ["Venue", "4,000", "Food", "1,200"] }],
        },
    ],
});

/** Compose words with an input method, then write a heading and a list by their shortcuts. */
export const textEditorCompose = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "compose",
    description: t`Compose words with an input method, then write a heading and a list by their shortcuts.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { compose: ["k", "か", "かん", "漢字"] },
        { compose: ["を"] },
        {
            press: "Enter",
            then: [{ count: { text: "漢字を" }, is: 1 }],
        },
        { press: "#" },
        { press: " " },
        { compose: ["み", "見出", "見出し"] },
        {
            press: "Enter",
            then: [{ text: { role: "heading" }, is: "見出し" }],
        },
        { press: "-" },
        { press: " " },
        {
            compose: ["こ", "項目"],
            then: [
                { count: { role: "listitem" }, is: 1 },
                { texts: { css: "[data-line]" }, is: ["漢字を", "見出し", "項目"] },
            ],
        },
    ],
});

/** Tap the text with a finger and write lines with a phone keyboard that composes each word. */
export const textEditorTapAndWrite = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "tapAndWrite",
    description: t`Tap the text with a finger and write lines with a phone keyboard that composes each word.`,
    from: textEditorEmpty,
    globals: { pointer: "touch", width: 390 },
    parameters: {},
    when: [
        { click: notes },
        { compose: ["Pack", "Packing"] },
        { compose: [" list"] },
        { press: "Enter" },
        { press: "-" },
        { press: " " },
        { compose: ["Ten", "Tent"] },
        { press: "Backspace" },
        {
            compose: ["t"],
            then: [
                { count: { role: "listitem" }, is: 1 },
                { texts: { css: "[data-line]" }, is: ["Packing list", "Tent"] },
            ],
        },
        {
            click: { text: "Packing list" },
            then: [{ visible: { role: "button", name: "Open block menu" }, is: true }],
        },
    ],
});

/** Correct a typed word with a keyboard that composes over it, as phone keyboards do. */
export const textEditorCorrect = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "correct",
    description: t`Correct a typed word with a keyboard that composes over it, as phone keyboards do.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship teh".split("").map((key) => ({ press: key })),
        {
            compose: ["the"],
            replace: 3,
            then: [{ count: { text: "Ship the" }, is: 1 }],
        },
    ],
});

/** Open a formula's TeX by pressing it, edit the TeX, then fold it by leaving. */
export const textEditorEditMath = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "editMath",
    description: t`Open a formula's TeX by pressing it, edit the TeX, then fold it by leaving.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            pointerMove: { role: "heading", name: "Launch plan" },
            then: [{ visible: { css: '[data-type="mathBlock"]' }, is: false }],
        },
        { wheel: { deltaY: 700 } },
        { wheel: { deltaY: 700 } },
        {
            click: { css: "math" },
            then: [{ visible: { css: '[data-type="mathBlock"]' }, is: true }],
        },
        ..."+1".split("").map((key) => ({ press: key })),
        {
            click: { text: "Venue" },
            then: [
                { visible: { css: '[data-type="mathBlock"]' }, is: false },
                {
                    text: { css: '[data-type="mathBlock"]' },
                    is: "\\sum_{i=1}^{n} t_i \\le \\frac{B}{2}+1",
                },
            ],
        },
    ],
});

/** Type, break and erase lines in a short document, as a baseline for long texts. */
export const textEditorWriteDocument = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeDocument",
    description: t`Type, break and erase lines in a short document, as a baseline for long texts.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        { click: { role: "heading", name: "Launch plan" } },
        { press: "End" },
        { press: "a", operation: "text.type", times: 50 },
        { press: "Enter", operation: "text.split", times: 20 },
        { press: "Backspace", operation: "text.erase", times: 20 },
    ],
});

/** Write at the end and the start of a long text as fast as in a short one. */
export const textEditorWriteLarge = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeLarge",
    description: t`Write at the end of a long text and at its start, as fast as in a short one.`,
    from: textEditorLarge,
    parameters: {},
    when: [
        { click: { text: "Section 1" } },
        { press: "End" },
        ..." begins".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
            then: [{ count: { text: "Section 1 begins" }, is: 1 }],
        },
        { press: "ControlOrMeta+End" },
        ..."The end".split("").map((key) => ({ press: key })),
        { press: "a", operation: "text.type", times: 50 },
        { press: "Enter", operation: "text.split", times: 20 },
        { press: "Backspace", operation: "text.erase", times: 20 },
        { wheel: { deltaY: -400 } },
    ],
});

/** Move the caret between a page's title and body with Enter, Backspace and arrows. */
export const textEditorPassCaret = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "passCaret",
    description: t`Pass the caret between a page's title and body by Enter, Backspace and the arrows.`,
    from: textEditorPage,
    parameters: {},
    when: [
        { click: title },
        { press: "End" },
        ...Array.from({ length: 6 }, () => ({ press: "ArrowLeft" })),
        {
            press: "Enter",
            then: [
                { texts: { css: '[aria-label="Title"]' }, is: ["Q3"] },
                { texts: opening, is: ["launch"] },
            ],
        },
        {
            press: "Backspace",
            then: [
                { texts: { css: '[aria-label="Title"]' }, is: ["Q3 launch"] },
                { texts: opening, is: ["Launch plan"] },
            ],
        },
        { press: "ArrowDown" },
        { press: "X", then: [{ texts: opening, is: ["XLaunch plan"] }] },
        { press: "ArrowUp" },
        { press: "!", then: [{ texts: { css: '[aria-label="Title"]' }, is: ["Q3 launch!"] }] },
    ],
});

/** Show others' cursors and comments, with the caret's comment stronger, and add a comment. */
export const textEditorShowOthers = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "showOthers",
    description: t`Show others' cursors and comments, the comment under the caret stronger, and add a comment.`,
    from: textEditorTogether,
    parameters: {},
    when: [
        {
            click: { text: "beta" },
            then: [
                { texts: { css: "[data-slot=text-editor-cursor]" }, is: ["Ada", "Ben"] },
                { count: { css: "[data-slot=text-editor-highlight]" }, is: 1 },
            ],
        },
        {
            press: "ArrowLeft",
            then: [{ count: { css: "[data-slot=text-editor-highlight][data-active]" }, is: 1 }],
        },
        { click: { text: "Book the venue" } },
        { press: "End" },
        ...Array.from({ length: 5 }, () => ({ press: "Shift+ArrowLeft" })),
        {
            press: "ControlOrMeta+Shift+m",
            then: [{ count: { css: "[data-slot=text-editor-highlight]" }, is: 2 }],
        },
    ],
});

/** Accept, then reject suggestions from the bar and with keys. */
export const textEditorReviewSuggestions = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "reviewSuggestions",
    description: t`Accept, then reject suggestions from the bar under the caret and by the keys.`,
    from: textEditorSuggestions,
    parameters: {},
    when: [
        {
            click: { text: "twenty" },
            then: [
                { texts: suggested, is: ["twenty", "ten", "Start with design partners."] },
                { count: { css: "[data-slot=text-editor-suggestion]" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Accept suggestion" },
            then: [{ texts: suggested, is: ["ten", "Start with design partners."] }],
        },
        { click: { text: "ten" } },
        {
            press: "ControlOrMeta+Alt+Enter",
            then: [{ texts: suggested, is: ["Start with design partners."] }],
        },
        { click: { text: "Start with design partners." } },
        {
            click: { role: "button", name: "Reject suggestion" },
            then: [
                { texts: suggested, is: [] },
                { count: { css: "[data-slot=text-editor-suggestion]" }, is: 0 },
            ],
        },
    ],
});
