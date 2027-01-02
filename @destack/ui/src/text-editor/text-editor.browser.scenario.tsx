import { defineScenario } from "@destack/scenario";
import { TextEditor } from "./text-editor.tsx";
import { viewInteraction } from "@destack/view/scenario";
import {
    notes,
    textEditorCallouts,
    textEditorCard,
    textEditorDocument,
    textEditorEmpty,
    textEditorPage,
    textEditorPlan,
    textEditorSuggestions,
    title,
} from "./text-editor.scenario.tsx";

/** The icon button of the third callout. */
const CALLOUT_ICON = { role: "button", name: "Change icon", nth: 2 };

/** The colors a color menu lists, once for the text and once for its background. */
const COLORS = [
    "Default",
    "Gray",
    "Brown",
    "Red",
    "Orange",
    "Yellow",
    "Green",
    "Cyan",
    "Blue",
    "Purple",
    "Pink",
];

/** Step onto a card from the line above it, then delete it. */
export const textEditorDeleteCard = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "deleteCard",
    from: textEditorCard,
    parameters: {},
    when: [
        { click: { text: "Read the plan first." } },
        { press: "End" },
        { press: "ArrowDown" },
        {
            press: "Delete",
            then: [
                { count: { css: "[data-type=bookmark]" }, is: 0 },
                {
                    texts: { css: "[data-type=paragraph]" },
                    is: ["Read the plan first.", "Then ask."],
                },
            ],
        },
    ],
});

/** Italicize and link selected words from the bubble over them. */
export const textEditorFormatFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "formatFromBubble",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Read the plan".split("").map((key) => ({ press: key })),
        ...[0, 1, 2, 3].map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Italic" },
        },
        { press: "ControlOrMeta+k" },
        ..."https://destack.sh".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
            then: [
                { attribute: "href", of: { role: "link" }, is: "https://destack.sh" },
                { texts: { css: "[role=textbox] :is(em, i)" }, is: ["plan"] },
            ],
        },
    ],
});

/** Change a link's address from the bubble around its caret, then remove the link. */
export const textEditorChangeLink = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "changeLink",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."the plan".split("").map((key) => ({ press: key })),
        ...[0, 1, 2, 3].map(() => ({ press: "Shift+ArrowLeft" })),
        { press: "ControlOrMeta+k" },
        { fill: { role: "textbox", name: "Address" }, value: "the docs" },
        {
            press: "Enter",
            then: [
                {
                    attribute: "aria-invalid",
                    of: { role: "textbox", name: "Address" },
                    is: "true",
                },
            ],
        },
        { fill: { role: "textbox", name: "Address" }, value: "destack.sh" },
        {
            press: "Enter",
            then: [
                {
                    attribute: "href",
                    of: { role: "link", within: notes },
                    is: "https://destack.sh",
                },
            ],
        },
        { press: "ArrowRight" },
        {
            press: "ArrowLeft",
            then: [{ count: { role: "button", name: "Edit link" }, is: 1 }],
        },
        { click: { role: "button", name: "Edit link" } },
        { fill: { role: "textbox", name: "Address" }, value: "https://destack.app" },
        {
            press: "Enter",
            then: [
                {
                    attribute: "href",
                    of: { role: "link", within: notes },
                    is: "https://destack.app",
                },
            ],
        },
        { press: "ArrowRight" },
        { press: "ArrowLeft" },
        {
            click: { role: "button", name: "Remove link" },
            then: [
                { count: { role: "link" }, is: 0 },
                { texts: { css: "[data-type=paragraph]" }, is: ["the plan"] },
            ],
        },
    ],
});

/** Write a line in Arabic letter by letter, then a list of it, each at its own side. */
export const textEditorWriteArabic = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeArabic",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        {
            press: "1",
            then: [{ attribute: "dir", of: { css: "[data-type=paragraph]" }, is: null }],
        },
        {
            compose: ["خ"],
            then: [{ attribute: "dir", of: { css: "[data-type=paragraph]" }, is: "rtl" }],
        },
        { compose: ["ط"] },
        {
            compose: ["ة"],
            then: [{ texts: { css: "[data-type=paragraph]" }, is: ["1خطة"] }],
        },
        { press: "Enter" },
        ..."- Plan".split("").map((key) => ({ press: key })),
        { press: "!", then: [{ texts: { css: "[data-type=list]" }, is: ["Plan!"] }] },
    ],
});

/** Pass the caret from a title in Arabic to the body and back with the arrow keys. */
export const textEditorPassArabic = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "passArabic",
    from: textEditorPage,
    parameters: {},
    when: [
        { fill: title, value: "خطة" },
        { press: "End" },
        { press: "ArrowRight" },
        { press: "ArrowLeft" },
        { press: "ArrowLeft" },
        { press: "X", then: [{ count: { role: "heading", name: "XLaunch plan" }, is: 1 }] },
        { press: "ArrowLeft" },
        { press: "ArrowLeft" },
        { press: "!", then: [{ texts: { role: "textbox", name: "Title" }, is: ["خطة!"] }] },
    ],
});

/** Turn a line into a quote from the bubble's block select, then open its colors. */
export const textEditorTurnFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "turnFromBubble",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship it".split("").map((key) => ({ press: key })),
        ..."Ship it".split("").map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Turn into: Text" },
        },
        ..."quo".split("").map((key) => ({ press: key })),
        {
            click: { role: "menuitemradio", name: "Quote" },
            then: [{ texts: { css: "blockquote" }, is: ["Ship it"] }],
        },
        {
            click: { role: "button", name: "Text color: Default" },
            then: [{ names: { role: "menuitemradio" }, is: COLORS }],
        },
        { press: "Escape" },
        {
            click: { role: "button", name: "Background: Default" },
            then: [{ names: { role: "menuitemradio" }, is: COLORS }],
        },
    ],
});

/** Compose words with an input method, then write a heading and a list by their shortcuts. */
export const textEditorCompose = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "compose",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { compose: ["k", "か", "かん", "漢字"] },
        { compose: ["を"] },
        {
            press: "Enter",
        },
        { press: "#" },
        { press: " " },
        { compose: ["み", "見出", "見出し"] },
        {
            press: "Enter",
        },
        { press: "-" },
        { press: " " },
        {
            compose: ["こ", "項目"],
            then: [
                {
                    texts: { css: "[role=textbox] :is(p, h1, h2, h3, li)" },
                    is: ["漢字を", "見出し", "項目"],
                },
            ],
        },
    ],
});

/** Tap the text with a finger and write lines with a phone keyboard that composes each word. */
export const textEditorTapAndWrite = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "tapAndWrite",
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
        },
        {
            click: { text: "Packing list" },
            then: [
                {
                    texts: { css: "[role=textbox] :is(p, h1, h2, h3, li)" },
                    is: ["Packing list", "Tent"],
                },
            ],
        },
    ],
});

/** Write in two columns, going from one to the other and back by the arrow keys. */
export const textEditorWriteInColumns = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeInColumns",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."/columns".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        { press: "A" },
        { press: "ArrowDown" },
        { press: "B" },
        { press: "ArrowUp" },
        {
            press: "C",
            then: [{ texts: { css: "[data-type=column]" }, is: ["AC", "B"] }],
        },
    ],
});

/** Break a quote's line with Shift and Enter, then leave the quote with Enter. */
export const textEditorBreakLine = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "breakLine",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."> A".split("").map((key) => ({ press: key })),
        { press: "Shift+Enter" },
        { press: "B" },
        { press: "Enter" },
        {
            press: "C",
            then: [
                { texts: { css: "[data-type=quote]" }, is: ["A B"] },
                { texts: { css: "[data-type=paragraph]" }, is: ["C"] },
            ],
        },
    ],
});

/** Break a cell's line with Enter and write on both sides of the break. */
export const textEditorBreakCell = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "breakCell",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."/table".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        { press: "A" },
        { press: "Enter" },
        { press: "B" },
        { press: "ArrowUp" },
        {
            press: "C",
            then: [{ texts: { css: "th" }, is: ["AC B", "", ""] }],
        },
    ],
});

/** Select two lines as blocks, then make both bold from the toolbar. */
export const textEditorFormatBlocks = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "formatBlocks",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { press: "A" },
        { press: "Enter" },
        { press: "B" },
        {
            press: "Escape",
            then: [{ count: { role: "toolbar", name: "Format" }, is: 0 }],
        },
        {
            press: "Shift+ArrowUp",
            then: [{ count: { role: "toolbar", name: "Format" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Bold" },
            then: [{ texts: { css: "[data-type=paragraph] strong" }, is: ["A", "B"] }],
        },
    ],
});

/** Correct a typed word with a keyboard that composes over it, as phone keyboards do. */
export const textEditorCorrect = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "correct",
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship teh".split("").map((key) => ({ press: key })),
        {
            compose: ["the"],
            replace: 3,
            then: [{ texts: { css: "[role=textbox] :is(p, h1, h2, h3, li)" }, is: ["Ship the"] }],
        },
    ],
});

/** Open a formula's TeX by pressing it, edit the TeX, then fold it by leaving. */
export const textEditorEditMath = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "editMath",
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            pointerMove: { role: "heading", name: "Launch plan" },
        },
        { wheel: { deltaY: 700 } },
        { wheel: { deltaY: 700 } },
        {
            click: { css: "math" },
        },
        ..."+1".split("").map((key) => ({ press: key })),
        { click: { text: "Venue" }, then: [{ texts: { css: "math" }, is: ["∑i=1nti≤B2+1"] }] },
    ],
});

/** Accept, then reject suggestions from the bar and with keys. */
export const textEditorReviewSuggestions = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "reviewSuggestions",
    from: textEditorSuggestions,
    parameters: {},
    when: [
        {
            click: { text: "twenty" },
        },
        {
            click: { role: "button", name: "Accept suggestion" },
        },
        { click: { text: "ten" } },
        {
            press: "ControlOrMeta+Alt+Enter",
        },
        { click: { text: "Start with design partners." } },
        {
            click: { role: "button", name: "Reject suggestion" },
            then: [
                {
                    texts: { css: "[role=textbox] p" },
                    is: [
                        "Ship the beta to the first twenty teams.",
                        "Goals, audience and dates",
                        "Small and early beats big and late.",
                    ],
                },
            ],
        },
    ],
});

/** Write a plan by keys alone: a nested list, a heading, then move, duplicate and turn it back. */
export const textEditorWriteByKeys = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeByKeys",
    from: textEditorEmpty,
    parameters: {},
    when: [
        // write a list, nest one item and lift the next back out
        { click: notes },
        ..."- Venue".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        ..."Hall".split("").map((key) => ({ press: key })),
        { press: "Tab" },
        { press: "Enter" },
        ..."Food".split("").map((key) => ({ press: key })),
        {
            press: "Shift+Tab",
            then: [
                {
                    texts: { css: "[data-type]" },
                    is: ["Venue", "Hall", "Food"],
                },
                {
                    texts: { css: "li li [data-type]" },
                    is: ["Hall"],
                },
            ],
        },

        // leave the list by Enter on an empty item, and make the next line a heading
        { press: "Enter" },
        { press: "Enter" },
        ..."Budget".split("").map((key) => ({ press: key })),
        {
            press: "ControlOrMeta+Alt+1",
            then: [{ texts: { css: "[data-type=heading]" }, is: ["Budget"] }],
        },

        // move the heading to the top, then duplicate it
        { press: "ControlOrMeta+Shift+ArrowUp" },
        { press: "ControlOrMeta+Shift+ArrowUp" },
        { press: "ControlOrMeta+Shift+ArrowUp" },
        {
            press: "ControlOrMeta+d",
            then: [
                {
                    texts: { css: "[data-type]" },
                    is: ["Budget", "Budget", "Venue", "Hall", "Food"],
                },
            ],
        },

        // turn the heading back into text by Backspace at its start
        { press: "Home" },
        {
            press: "Backspace",
            then: [
                { texts: { css: "[data-type=heading]" }, is: ["Budget"] },
                { texts: { css: "[data-type=paragraph]" }, is: ["Budget"] },
            ],
        },
    ],
});

/** Drag a todo by its handle above the todo before it, and drop it there. */
export const textEditorDragLine = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "dragLine",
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
        },
        {
            pointerUp: {},
            then: [{ names: { role: "checkbox" }, is: ["Book the venue", "Pick a date"] }],
        },
    ],
});

/** Insert a row from the row menu, mark the header column, add a column, then drag a row up. */
export const textEditorEditTable = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "editTable",
    from: textEditorDocument,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Budget" } },
        { wheel: { deltaY: 700 } },
        { pointerMove: { text: "4,000" } },
        { click: { role: "button", name: "Open row menu" } },
        {
            click: { role: "menuitem", name: "Insert row below" },
            then: [{ count: { role: "row" }, is: 4 }],
        },
        { pointerMove: { text: "Venue" } },
        { click: { role: "button", name: "Open column menu" } },
        {
            click: { role: "menuitemcheckbox", name: "Header column" },
            then: [{ count: { css: "th[scope=row]" }, is: 3 }],
        },
        { pointerMove: { text: "Linus" } },
        {
            click: { role: "button", name: "Add column" },
            then: [{ count: { css: "th[scope=col]" }, is: 4 }],
        },
        { pointerMove: { text: "Food" } },
        { pointerMove: { role: "button", name: "Open row menu" } },
        { pointerDown: {} },
        { pointerMove: { text: "Venue" }, position: { x: 10, y: 2 } },
        { pointerMove: { text: "Venue" }, position: { x: 12, y: 3 } },
        {
            pointerUp: {},
            then: [{ texts: { css: "th[scope=row]" }, is: ["Food", "Venue", ""] }],
        },
    ],
});

/** Select cells of two rows, then bold and color them together from the bubble. */
export const textEditorFormatCells = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "formatCells",
    from: textEditorDocument,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Budget" } },
        { wheel: { deltaY: 700 } },
        { pointerMove: { text: "Venue" } },
        { pointerDown: {} },
        { pointerMove: { text: "4,000" } },
        { pointerMove: { text: "1,200" } },
        {
            pointerUp: {},
            then: [{ count: { css: "td[data-slot=table-cell] [data-selected]" }, is: 4 }],
        },
        {
            click: { role: "button", name: "Bold" },
            then: [
                {
                    texts: { css: "td :is(strong, b)" },
                    is: ["Venue", "4,000", "Food", "1,200"],
                },
            ],
        },
        { click: { role: "button", name: "Background: Mixed" } },
        { click: { role: "menuitemradio", name: "Green" } },
        {
            click: { role: "button", name: "Header column" },
            then: [{ count: { css: "th[scope=row]" }, is: 2 }],
        },
    ],
});

/** Cross a table's border to the bar under it, which stays in reach, and add a row. */
export const textEditorReachTableBar = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "reachTableBar",
    from: textEditorDocument,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Budget" } },
        { wheel: { deltaY: 700 } },
        { pointerMove: { text: "Linus" } },
        // cross the border slowly, up to the bar over it
        ...[22, 24, 26, 28].map((y) => ({
            pointerMove: { text: "Linus" },
            position: { x: 10, y },
        })),
        {
            click: { role: "button", name: "Add row" },
            then: [{ count: { role: "row" }, is: 4 }],
        },
    ],
});

/** Add an emoji to a callout, then remove it. */
export const textEditorCalloutIcon = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "calloutIcon",
    from: textEditorCallouts,
    parameters: {},
    when: [
        { click: { text: "Bring a coat." } },
        { click: CALLOUT_ICON },
        { click: { role: "tab", name: "Emoji" } },
        ..."coat".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
            then: [{ texts: CALLOUT_ICON, is: ["🧥"] }],
        },
        { click: CALLOUT_ICON },
        {
            click: { role: "button", name: "Remove" },
            then: [{ texts: CALLOUT_ICON, is: [""] }],
        },
    ],
});

/** A small square image, as a person drags one from the desktop. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** Drag a photo over the text, which shows its drop line. */
export const textEditorDragPhoto = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "dragPhoto",
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            dragOver: { role: "heading", name: "Steps" },
            files: [{ name: "beach.png", type: "image/png", base64: SQUARE }],
            then: [{ visible: { css: "[data-slot=text-editor-drop]" }, is: true }],
        },
    ],
});
