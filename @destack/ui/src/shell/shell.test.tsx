import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Shell, ShellBottom, ShellContent, ShellEnd, ShellStart } from "./index.ts";

test("render a shell around its regions and content", () => {
    const { container } = render(() => (
        <Shell>
            <ShellStart>Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
            <ShellEnd>Details</ShellEnd>
            <ShellBottom>Activity</ShellBottom>
        </Shell>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="shell"><aside data-slot="shell-start">Projects</aside><main data-slot="shell-content">Tasks</main><aside data-slot="shell-end">Details</aside><aside data-slot="shell-bottom">Activity</aside></div>',
    );
});
