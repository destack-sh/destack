import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render } from "@destack/view/test";
import { codeEditorFunction } from "./code-editor.scenario.tsx";

test("break a row and number it", () => {
    // put the caret after the statement's semicolon
    const { container } = render(codeEditorFunction);
    const content = container.querySelector<HTMLElement>("[contenteditable='true']");
    if (content === null) {
        throw new TypeError("the editor has no content");
    }
    content.focus();
    const code = content.textContent ?? "";
    let offset = code.indexOf(";", code.indexOf("const pieces")) + 1;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null && offset > (node.textContent?.length ?? 0)) {
        offset -= node.textContent?.length ?? 0;
        node = walker.nextNode();
    }
    document.getSelection()?.collapse(node, offset);

    // break the row, then type on the new one
    for (const [inputType, data] of [
        ["insertParagraph", null],
        ["insertText", "x"],
    ] as const) {
        content.dispatchEvent(
            new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }),
        );
        flush();
    }

    // expect the new row and its number
    const gutter = container.querySelector("[data-slot=code-editor-gutter]")?.textContent;
    expect([content.textContent, gutter]).toEqual([
        [
            "/** Count the words of a note. */",
            "export function words(note: { readonly body: string }): number {",
            "\tconst pieces = note.body.split(/\\s+/u);",
            "\tx",
            "",
            '\treturn pieces.filter((piece) => piece !== "").length;',
            "}",
            "",
        ].join("\n"),
        "1\n2\n3\n4\n5\n6\n7\n8",
    ]);
});
