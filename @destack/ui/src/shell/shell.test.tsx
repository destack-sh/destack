import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Shell, ShellContent } from "./index.ts";

test("render a shell around its content", () => {
    const { container } = render(() => (
        <Shell>
            <ShellContent>Tasks</ShellContent>
        </Shell>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="shell"><main data-slot="shell-content">Tasks</main></div>',
    );
});
