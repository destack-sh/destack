import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { Textarea } from "./index.ts";
import { markup, render } from "@destack/view/test";

test("render a native textarea", () => {
    const { container } = render(() => <Textarea name="body" rows={4} placeholder="Write" />);
    expect(markup(container)).toBe(
        '<textarea data-slot="textarea" name="body" rows="4" placeholder="Write"></textarea>',
    );
});

test("focus when autofocused once mounted", () => {
    const { container } = render(() => <Textarea autofocus aria-label="Body" />);
    flush();

    expect(document.activeElement === container.querySelector("textarea")).toBe(true);
});
