import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { ShellLayout } from "@destack/view/frame/layout";
import { markup, render } from "@destack/view/test";
import {
    Shell,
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
        </Shell>
    ));

    expect(markup(container)).toBe(
        [
            '<div data-slot="shell">',
            '<aside data-slot="shell-start">Projects<div data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize"></div></aside>',
            '<main data-slot="shell-content">Tasks</main>',
            '<aside data-slot="shell-end">Details<div data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize"></div></aside>',
            '<div data-slot="shell-scrim" aria-hidden="true"></div>',
            "</div>",
        ].join(""),
    );
});

test("fold and unfold a region from its toggle, saving each layout", () => {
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
            <ShellToggle region="start" aria-label="Projects" />
        </Shell>
    ));

    // fold the start, read it, then unfold it
    const toggle = present(container.querySelector("button"), "the start's toggle");
    const start = present(container.querySelector("aside"), "the start");
    toggle.click();
    flush();
    const folded = { inert: start.inert, pressed: toggle.getAttribute("aria-pressed") };
    toggle.click();
    flush();

    expect({
        saved,
        folded,
        inert: start.inert,
        pressed: toggle.getAttribute("aria-pressed"),
    }).toEqual({
        saved: [
            { sizes: {}, regions: { start: "folded" }, mode: "all" },
            { sizes: {}, regions: {}, mode: "all" },
        ],
        folded: { inert: true, pressed: "false" },
        inert: false,
        pressed: "true",
    });
});

test("fold the end from the shell's map", () => {
    const [layout, setLayout] = createSignal(ShellLayout.of());
    const { container } = render(() => (
        <Shell layout={layout()} onLayoutChange={setLayout}>
            <ShellEnd aria-label="Details">Details</ShellEnd>
            <ShellContent>
                <ShellMap aria-label="Panels">
                    <ShellMapRegion region="end" aria-label="Details" />
                </ShellMap>
            </ShellContent>
        </Shell>
    ));

    // fold the end from its picture
    const region = present(
        container.querySelector<HTMLElement>('button[aria-label="Details"]'),
        "the end's picture",
    );
    const end = present(container.querySelector("aside"), "the end");
    region.click();
    flush();

    expect({
        layout: layout(),
        inert: end.inert,
        pressed: region.getAttribute("aria-pressed"),
    }).toEqual({
        layout: { sizes: {}, regions: { end: "folded" }, mode: "all" },
        inert: true,
        pressed: "false",
    });
});
