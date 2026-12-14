import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { ShellLayout } from "@destack/view/frame/layout";
import { markup, render } from "@destack/view/test";
import { StatusBar } from "../status-bar/index.ts";
import {
    Shell,
    ShellBottom,
    ShellContent,
    ShellEnd,
    ShellMap,
    ShellMapRegion,
    ShellStart,
    ShellToggle,
} from "./index.ts";

test("render a shell around its regions and content", () => {
    const { container } = render(() => (
        <Shell layout={ShellLayout.of()} onLayoutChange={() => undefined}>
            <ShellStart>Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
            <ShellEnd>Details</ShellEnd>
            <ShellBottom>Activity</ShellBottom>
        </Shell>
    ));

    expect(markup(container)).toBe(
        [
            '<div data-slot="shell">',
            '<aside data-slot="shell-start">Projects<div data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize"></div></aside>',
            '<main data-slot="shell-content">Tasks</main>',
            '<aside data-slot="shell-end">Details<div data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize"></div></aside>',
            '<aside data-slot="shell-bottom">Activity<div data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Resize"></div></aside>',
            "</div>",
        ].join(""),
    );
});

test("fold and unfold a region from the status bar, saving each layout", () => {
    // store the layout the shell saves
    const [layout, setLayout] = createSignal(ShellLayout.of());
    const saved: ShellLayout[] = [];
    const { container } = render(() => (
        <Shell
            layout={layout()}
            onLayoutChange={(next) => {
                saved.push(next);
                setLayout(next);
            }}
        >
            <ShellStart aria-label="Projects">Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
            <StatusBar aria-label="Status">
                <ShellToggle region="start" label="Projects" aria-label="Projects" />
            </StatusBar>
        </Shell>
    ));

    // fold the start, read it, then unfold it
    const toggle = present(container.querySelector("button"), "the start's toggle");
    const start = present(container.querySelector("aside"), "the start");
    toggle.click();
    flush();
    const folded = { hidden: start.hidden, pressed: toggle.getAttribute("aria-pressed") };
    toggle.click();
    flush();

    expect({
        saved,
        folded,
        hidden: start.hidden,
        pressed: toggle.getAttribute("aria-pressed"),
    }).toEqual({
        saved: [
            { sizes: {}, folded: ["start"], alignment: "center" },
            { sizes: {}, folded: [], alignment: "center" },
        ],
        folded: { hidden: true, pressed: "false" },
        hidden: false,
        pressed: "true",
    });
});

test("step a bottom running across off from the shell's map", () => {
    const [layout, setLayout] = createSignal(ShellLayout.align(ShellLayout.of(), "justify"));
    const { container } = render(() => (
        <Shell layout={layout()} onLayoutChange={setLayout}>
            <ShellBottom aria-label="Output">Output</ShellBottom>
            <ShellContent>
                <ShellMap aria-label="Panels">
                    <ShellMapRegion region="bottom" aria-label="Output" />
                </ShellMap>
            </ShellContent>
        </Shell>
    ));

    // step the bottom off from its picture
    const region = present(
        container.querySelector<HTMLElement>('button[aria-label="Output"]'),
        "the bottom's picture",
    );
    const bottom = present(container.querySelector("aside"), "the bottom");
    region.click();
    flush();

    expect({
        layout: layout(),
        hidden: bottom.hidden,
        pressed: region.getAttribute("aria-pressed"),
    }).toEqual({
        layout: { sizes: {}, folded: ["bottom"], alignment: "center" },
        hidden: true,
        pressed: "false",
    });
});
