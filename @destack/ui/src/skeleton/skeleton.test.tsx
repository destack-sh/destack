import { expect, test } from "@destack/test";
import { Skeleton } from "./index.ts";
import { markup, render } from "@destack/view/test";

test("render a hidden placeholder", () => {
    const { container } = render(() => <Skeleton aria-hidden="true" />);
    expect(markup(container)).toBe('<div data-slot="skeleton" aria-hidden="true"></div>');
});
