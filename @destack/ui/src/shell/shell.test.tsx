import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Shell, ShellContent, ShellSidebar } from "./index.ts";

test("render a shell around its sidebar and content", () => {
    const { container } = render(() => (
        <Shell>
            <ShellSidebar>Projects</ShellSidebar>
            <ShellContent>Tasks</ShellContent>
        </Shell>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="shell"><nav data-slot="shell-sidebar">Projects</nav><main data-slot="shell-content">Tasks</main></div>',
    );
});
