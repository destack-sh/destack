import { expect, test } from "@destack/test";
import { createSignal, flush, type JSX, Show } from "@destack/view";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./index.ts";
import { render } from "@destack/view/test";

/** The custom property StyleX sets to a panel's dynamic flex grow, its share of the group. */
const SHARE_PROPERTY = "--x-flexGrow";

/** Read the computed share of each panel. */
function shares(container: Element): string[] {
    return [...container.querySelectorAll<HTMLElement>("[data-slot=resizable-panel]")].map(
        (panel) => getComputedStyle(panel).getPropertyValue(SHARE_PROPERTY),
    );
}

test("split by panel shares", () => {
    const { container } = render(() => (
        <ResizablePanelGroup direction="horizontal">
            <ResizablePanel defaultSize={30} minSize={20} maxSize={60}>
                Notebooks
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel>Note</ResizablePanel>
        </ResizablePanelGroup>
    ));
    const handle = container.querySelector<HTMLElement>("[role=separator]");
    expect([
        shares(container),
        handle?.getAttribute("aria-valuenow"),
        handle?.getAttribute("aria-valuemin"),
        handle?.getAttribute("aria-valuemax"),
        handle?.getAttribute("aria-orientation"),
    ]).toEqual([["30", "70"], "30", "20", "60", "vertical"]);
});

/** Press a key on a container's first handle. */
function press(container: Element, key: string): void {
    container
        .querySelector("[role=separator]")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
}

test("reflow after a panel mounts", async () => {
    // show the list between the notebooks and the note, then move its handle a step
    const [isListed, setListed] = createSignal(false);
    const layouts: (readonly number[])[] = [];
    const { container } = render(() => (
        <ResizablePanelGroup onLayout={(layout) => layouts.push(layout)}>
            <ResizablePanel defaultSize={20}>Notebooks</ResizablePanel>
            <ResizableHandle />
            <Show when={isListed()}>
                <ResizablePanel defaultSize={30}>List</ResizablePanel>
                <ResizableHandle />
            </Show>
            <ResizablePanel defaultSize={50}>Note</ResizablePanel>
        </ResizablePanelGroup>
    ));
    setListed(true);
    flush();
    await Promise.resolve();
    flush();
    const panels = [...container.querySelectorAll("[data-slot=resizable-panel]")];
    const handles = [...container.querySelectorAll("[role=separator]")];
    const controlled = handles.map((handle) =>
        panels.findIndex((panel) => panel.id === handle.getAttribute("aria-controls")),
    );
    handles[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flush();

    expect({ controlled, shares: shares(container), layouts }).toEqual({
        controlled: [0, 1],
        shares: ["20", "40", "40"],
        layouts: [[20, 40, 40]],
    });
});

test("collapse and restore by Enter", () => {
    const layouts: (readonly number[])[] = [];
    const { container } = render(() => (
        <ResizablePanelGroup onLayout={(layout) => layouts.push(layout)}>
            <ResizablePanel defaultSize={30} minSize={20} collapsible>
                Notebooks
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel>Note</ResizablePanel>
        </ResizablePanelGroup>
    ));
    press(container, "Enter");
    const collapsed = container
        .querySelector("[data-slot=resizable-panel]")
        ?.hasAttribute("data-collapsed");
    press(container, "Enter");
    expect([collapsed, layouts]).toEqual([
        true,
        [
            [0, 100],
            [20, 80],
        ],
    ]);
});

test("follow a given layout and commit moves", () => {
    // start from a kept layout, step once by key, then take a layout set elsewhere
    const [layout, setLayout] = createSignal<readonly number[]>([45, 55]);
    const commits: (readonly number[])[] = [];
    const { container } = render(() => (
        <ResizablePanelGroup layout={layout()} onLayoutCommit={(next) => commits.push(next)}>
            <ResizablePanel defaultSize={30}>Notebooks</ResizablePanel>
            <ResizableHandle />
            <ResizablePanel>Note</ResizablePanel>
        </ResizablePanelGroup>
    ));
    flush();
    const kept = shares(container);
    press(container, "ArrowRight");
    const stepped = shares(container);
    setLayout([30, 70]);
    flush();

    expect({ kept, stepped, commits, set: shares(container) }).toEqual({
        kept: ["45", "55"],
        stepped: ["55", "45"],
        commits: [[55, 45]],
        set: ["30", "70"],
    });
});

test("fill the group when a panel leaves, and share it again when it returns", () => {
    // step a two panel group once, close the second panel, then open it again
    const [isOpen, setOpen] = createSignal(true);
    const { container } = render(() => (
        <ResizablePanelGroup>
            <ResizablePanel>Notes</ResizablePanel>
            <Show when={isOpen()}>
                <ResizableHandle />
                <ResizablePanel defaultSize={30}>Peek</ResizablePanel>
            </Show>
        </ResizablePanelGroup>
    ));
    flush();
    const opened = shares(container);
    press(container, "ArrowLeft");
    const stepped = shares(container);
    setOpen(false);
    flush();
    const closed = shares(container);
    setOpen(true);
    flush();

    // keep the stepped share as a weight beside the returning panel's default
    expect({ opened, stepped, closed, reopened: shares(container) }).toEqual({
        opened: ["70", "30"],
        stepped: ["60", "40"],
        closed: ["100"],
        reopened: ["66.66666666666667", "33.333333333333336"],
    });
});

test("retain panel content", () => {
    let built = 0;
    const Count = (): JSX.Element => {
        built += 1;

        return null;
    };
    const { container } = render(() => (
        <ResizablePanelGroup>
            <ResizablePanel>
                <Count />
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel />
        </ResizablePanelGroup>
    ));
    const handle = container.querySelector<HTMLElement>("[role=separator]");
    handle?.focus();
    handle?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flush();

    expect({ built, now: handle?.getAttribute("aria-valuenow") }).toEqual({ built: 1, now: "60" });
});
