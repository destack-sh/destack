import { expect, test } from "@destack/test";
import { Kbd, KbdGroup, KbdShortcut } from "./index.ts";
import { flush } from "@destack/view";
import { markup, render } from "@destack/view/test";

test("nest shortcut keys", () => {
    const { container } = render(() => (
        <KbdGroup>
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
        </KbdGroup>
    ));
    expect(markup(container)).toBe(
        '<kbd data-slot="kbd-group"><kbd data-slot="kbd">⌘</kbd><kbd data-slot="kbd">K</kbd></kbd>',
    );
});

test("label keys by platform", () => {
    // render on the test's platform, which labels mod as Control
    const { container } = render(() => <KbdShortcut keys="mod+shift+enter" />);
    flush();

    expect(markup(container)).toBe(
        '<kbd data-slot="kbd-shortcut"><kbd data-slot="kbd">Ctrl</kbd><kbd data-slot="kbd">Shift</kbd><kbd data-slot="kbd">Enter</kbd></kbd>',
    );
});

test("join sequence strokes", () => {
    const { container } = render(() => <KbdShortcut keys="g i" />);
    flush();

    expect(markup(container)).toBe(
        '<kbd data-slot="kbd-shortcut"><kbd data-slot="kbd">G</kbd><span>then</span><kbd data-slot="kbd">I</kbd></kbd>',
    );
});
