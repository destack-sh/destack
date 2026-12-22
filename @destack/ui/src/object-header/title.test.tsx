import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import { objectHeaderCode } from "./object-header.scenario.tsx";

test("edit a title with code from the character clicked", () => {
    // place the caret in the code as the browser does, then click
    stubPopovers();
    const { container } = render(objectHeaderCode);
    const code = present(container.querySelector("[data-slot=line-text-code]"), "the code");
    document.getSelection()?.collapse(present(code.firstChild, "the code's text"), 3);
    code.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();

    // read the focused text and its caret
    const selection = document.getSelection();
    expect([
        document.activeElement?.textContent,
        selection?.anchorNode?.textContent,
        selection?.anchorOffset,
    ]).toEqual([
        "Write `sorts()` into the release notes",
        "Write `sorts()` into the release notes",
        10,
    ]);
});

test("keep the selected text of a title with code on click", () => {
    // select the code as a drag does, then click
    stubPopovers();
    const { container } = render(objectHeaderCode);
    const code = present(container.querySelector("[data-slot=line-text-code]"), "the code");
    document.getSelection()?.selectAllChildren(code);
    code.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();

    const selection = document.getSelection();
    expect([selection?.anchorNode, selection?.isCollapsed, document.activeElement]).toEqual([
        code,
        false,
        document.body,
    ]);
});
