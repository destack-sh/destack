import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { visuallyHiddenIconButton } from "./visually-hidden.scenario.tsx";
import { VisuallyHidden } from "./index.ts";

test("render a span", () => {
    const { container } = render(() => <VisuallyHidden id="name">Delete note</VisuallyHidden>);

    expect(markup(container)).toBe(
        '<span data-slot="visually-hidden" id="name">Delete note</span>',
    );
});

test("label an icon button", () => {
    const { container } = render(visuallyHiddenIconButton);

    expect(container.querySelector("button")?.textContent).toBe("Delete note");
});
