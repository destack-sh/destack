import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { CodeEditor } from "./code-editor.tsx";
import { codeEditorCells, codeEditorFunction } from "./code-editor.scenario.tsx";

/** The function's code as shown. */
const code = { css: "[aria-label=Words] pre" };

/** The function's row numbers. */
const gutter = { css: "[data-slot=code-editor-gutter]" };

/** The function's code with a new row after its first statement. */
const WRITTEN = [
    "/** Count the words of a note. */",
    "export function words(note: { readonly body: string }): number {",
    "const pieces = note.body.split(/\\s+/u);",
    "x",
    'return pieces.filter((piece) => piece !== "").length;',
    "}",
].join(" ");

/** Break a row after a statement. */
export const codeEditorBreak = defineScenario({
    of: CodeEditor,
    interaction: viewInteraction,
    name: "break",
    description: t`Break a row after a statement, a new row numbered for it.`,
    from: codeEditorFunction,
    parameters: {},
    when: [
        { click: { text: "const" } },
        { press: "End" },
        { press: "Enter" },
        {
            press: "x",
            then: [
                { text: code, is: WRITTEN },
                { text: gutter, is: "1 2 3 4 5 6 7 8" },
            ],
        },
    ],
});

/** Move the caret from the function's last row to its test with the arrow keys. */
export const codeEditorPassCaret = defineScenario({
    of: CodeEditor,
    interaction: viewInteraction,
    name: "passCaret",
    description: t`Pass the caret from the function's last row to its check by the arrow keys.`,
    from: codeEditorCells,
    parameters: {},
    when: [
        { click: { text: "const" } },
        ...Array.from({ length: 5 }, () => ({ press: "ArrowDown" })),
        { press: "/", then: [{ focused: {}, is: "Check" }] },
    ],
});
