import typescript from "@destack/code/grammar/typescript";
import { t } from "@destack/locale";
import { PLAIN_TEXT } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { LocalTextBuffer } from "@destack/object";
import { TextEditorGroup } from "../text-editor/index.ts";
import { CodeEditor, CodeEditorContent } from "./code-editor.tsx";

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
