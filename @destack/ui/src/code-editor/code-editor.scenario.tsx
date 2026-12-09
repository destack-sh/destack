import typescript from "@destack/code/grammar/typescript";
import { t } from "@destack/locale";
import { PLAIN_TEXT, LocalTextBuffer } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { TextEditorGroup } from "../text-editor/index.ts";
import { CodeEditor, CodeEditorContent } from "./code-editor.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A function that counts a note's words. */
const WORDS = `/** Count the words of a note. */
export function words(note: { readonly body: string }): number {
\tconst pieces = note.body.split(/\\s+/u);

\treturn pieces.filter((piece) => piece !== "").length;
}
`;

/** A test of the function in a second file. */
const CHECK = `test("count words", () => {
\texpect(words({ body: "ship the beta" })).toBe(3);
});
`;

/** Write code into a new field. */
function field(code: string): LocalTextBuffer {
    const written = new LocalTextBuffer(PLAIN_TEXT);
    void written.replace(code);

    return written;
}

/** A TypeScript function with numbered and colored rows. */
export const codeEditorFunction = defineScenario({
    of: CodeEditor,
    name: "function",
    description: t`A TypeScript function to edit, its rows numbered and colored.`,
    layout: "padded",
    render: () => (
        <CodeEditor text={field(WORDS)}>
            <CodeEditorContent aria-label="Words" grammar={typescript} />
        </CodeEditor>
    ),
});

/** A function and its test; the arrow keys move the caret between them. */
export const codeEditorCells = defineScenario({
    of: CodeEditor,
    name: "cells",
    description: t`A function and its check, the caret passing between them by the arrow keys.`,
    layout: "padded",
    render: () => (
        <TextEditorGroup>
            <CodeEditor text={field(WORDS)}>
                <CodeEditorContent aria-label="Words" grammar={typescript} />
            </CodeEditor>
            <CodeEditor text={field(CHECK)}>
                <CodeEditorContent aria-label="Check" grammar={typescript} />
            </CodeEditor>
        </TextEditorGroup>
    ),
});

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
