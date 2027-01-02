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
            { sizes: {}, folded: ["start"], mode: "all" },
            { sizes: {}, folded: [], mode: "all" },
        ],
        folded: { inert: true, pressed: "false" },
        inert: false,
        pressed: "true",
    });
});

test("show a region at its dragged size", () => {
    // render a start whose layout is saved later
    const [layout, setLayout] = createSignal(ShellLayout.of());
    const saved: ShellLayout[] = [];
    const { container } = render(() => (
        <Shell layout={layout()} onLayoutChange={(next) => saved.push(next)}>
            <ShellStart>Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
        </Shell>
    ));
    const start = present(container.querySelector("aside"), "the start");
    const handle = present(start.querySelector('[role="separator"]'), "the start's handle");

    // measure the start at the size it draws, 240 pixels before it has one, at most 400
    const width = () => {
        const drawn = /(\d+)px/u.exec(start.getAttribute("style") ?? "");

        return Math.min(Number(drawn?.[1] ?? 240), 400);
    };
    start.getBoundingClientRect = () => new DOMRect(0, 0, width(), 600);

    // drag the handle past the limit and let go, then save the layout
    const pointer = (type: string, x: number) => {
        handle.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, pointerId: 1 }),
        );
        flush();
    };
    pointer("pointerdown", 240);
    pointer("pointermove", 500);
    pointer("pointerup", 500);
    const released = start.getAttribute("style");
    setLayout(present(saved[0], "the dragged layout"));
    flush();
    const settled = start.getAttribute("style");

    // step back by a key
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    flush();
    const stepped = width();

    // take another device's size
    setLayout(ShellLayout.resize(ShellLayout.of(), "start", 320));
    flush();

    expect({ saved, isStill: released === settled, stepped, followed: width() }).toEqual({
        saved: [
            { sizes: { start: 400 }, folded: [], mode: "all" },
            { sizes: { start: 384 }, folded: [], mode: "all" },
        ],
        isStill: true,
        stepped: 384,
        followed: 320,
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
        layout: { sizes: {}, folded: ["end"], mode: "all" },
        inert: true,
        pressed: "false",
    });
});

test("close the start sheet by a swipe", () => {
    // open the sheet of a focused shell
    const { container } = render(() => (
        <Shell layout={{ ...ShellLayout.of(), mode: "focus" }} onLayoutChange={() => undefined}>
            <ShellStart>Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
            <ShellToggle region="start" aria-label="Projects" />
        </Shell>
    ));
    const toggle = present(container.querySelector("button"), "the start's toggle");
    const start = present(container.querySelector("aside"), "the start");
    toggle.click();
    flush();

    // swipe down, a little aside, then toward the edge
    const states = [start.inert];
    const swipes = [
        { clientX: 300, clientY: 400 },
        { clientX: 288, clientY: 100 },
        { clientX: 100, clientY: 100 },
    ];
    for (const to of swipes) {
        const from = { clientX: 300, clientY: 100 };
        for (const [type, at] of [
            ["pointerdown", from],
            ["pointermove", to],
            ["pointerup", to],
        ] as const) {
            start.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    pointerId: 1,
                    pointerType: "touch",
                    ...at,
                }),
            );
            flush();
        }
        states.push(start.inert);
    }

    expect(states).toEqual([false, false, false, true]);
});

test("close the start sheet on the way to another place", () => {
    // open the sheet while the first place loads
    const [place, setPlace] = createSignal<string | undefined>(undefined);
    const { container } = render(() => (
        <Shell
            layout={{ ...ShellLayout.of(), mode: "focus" }}
            onLayoutChange={() => undefined}
            place={place()}
        >
            <ShellStart>Projects</ShellStart>
            <ShellContent>Tasks</ShellContent>
            <ShellToggle region="start" aria-label="Projects" />
        </Shell>
    ));
    const start = present(container.querySelector("aside"), "the start");
    present(container.querySelector("button"), "the start's toggle").click();
    flush();

    // show the first place, then another
    const states = [start.inert];
    for (const next of ["/tasks", "/calendar"]) {
        setPlace(next);
        flush();
        states.push(start.inert);
    }

    expect(states).toEqual([false, false, true]);
});

test("close the start sheet on a press of the current place", () => {
    // open the sheet over the place it links to
    const { container } = render(() => (
        <Shell layout={{ ...ShellLayout.of(), mode: "focus" }} onLayoutChange={() => undefined}>
            <ShellStart>
                <button type="button">Filter</button>
                <button type="button" aria-current="page">
                    Tasks
                </button>
            </ShellStart>
            <ShellContent>Tasks</ShellContent>
            <ShellToggle region="start" aria-label="Projects" />
        </Shell>
    ));
    const start = present(container.querySelector("aside"), "the start");
    present(container.querySelector<HTMLElement>("[aria-label=Projects]"), "the toggle").click();
    flush();

    // press another button, then the current place
    const states = [start.inert];
    for (const button of start.querySelectorAll("button")) {
        button.click();
        flush();
        states.push(start.inert);
    }

    expect(states).toEqual([false, false, true]);
});
