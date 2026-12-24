import { expect, test } from "@destack/test";
import { createSignal, Errored, flush, For, type JSX } from "@destack/view";
import { markup, render } from "@destack/view/test";
import { tabsTriggerDisabled } from "./tabs.scenario.tsx";
import {
    Tabs,
    TabsClose,
    TabsContent,
    TabsItem,
    TabsList,
    TabsPanels,
    TabsTrigger,
} from "./tabs.tsx";
import { type TabsState, useTabs } from "./index.ts";

test("show only the selected panel", () => {
    const frame = render(tabsTriggerDisabled).container.querySelector("[data-slot=scenario]");
    expect(frame === null ? "" : markup(frame)).toBe(
        '<div data-slot="tabs" data-orientation="horizontal">' +
            '<div data-slot="tabs-list" role="tablist" data-variant="default" data-orientation="horizontal" aria-orientation="horizontal" aria-label="Note"><div role="presentation">' +
            '<button data-slot="tabs-trigger" type="button" role="tab" id="id-1-tab-edit" aria-controls="id-1-panel-edit" aria-selected="true" tabindex="0" data-active="" data-value="edit" data-orientation="horizontal"><span data-slot="tabs-title" dir="auto">Edit</span></button>' +
            '<button data-slot="tabs-trigger" type="button" role="tab" id="id-1-tab-preview" aria-controls="id-1-panel-preview" aria-selected="false" tabindex="-1" data-value="preview" data-orientation="horizontal"><span data-slot="tabs-title" dir="auto">Preview</span></button>' +
            '<button data-slot="tabs-trigger" type="button" role="tab" id="id-1-tab-history" aria-controls="id-1-panel-history" aria-selected="false" tabindex="-1" data-value="history" data-orientation="horizontal" disabled=""><span data-slot="tabs-title" dir="auto">History</span></button></div></div>' +
            '<div data-slot="tabs-content" role="tabpanel" id="id-1-panel-edit" aria-labelledby="id-1-tab-edit" tabindex="0" data-orientation="horizontal">Editor</div>' +
            '<div data-slot="tabs-content" role="tabpanel" id="id-1-panel-preview" aria-labelledby="id-1-tab-preview" tabindex="0" hidden="" data-hidden="" data-orientation="horizontal"></div>' +
            '<div data-slot="tabs-content" role="tabpanel" id="id-1-panel-history" aria-labelledby="id-1-tab-history" tabindex="0" hidden="" data-hidden="" data-orientation="horizontal"></div></div>',
    );
});

test("keep stacked panels, focusing a chosen panel's autofocus field", () => {
    const view = render(() => (
        <Tabs defaultValue="a">
            <TabsList>
                <TabsTrigger value="a">A</TabsTrigger>
                <TabsTrigger value="b">B</TabsTrigger>
            </TabsList>
            <TabsPanels>
                <TabsContent value="a">
                    <input aria-label="first" autofocus />
                </TabsContent>
                <TabsContent value="b">
                    <input aria-label="second" autofocus />
                </TabsContent>
            </TabsPanels>
        </Tabs>
    ));
    const panels = () =>
        [...view.container.querySelectorAll("[data-slot=tabs-content]")].map((panel) => [
            panel.hasAttribute("hidden"),
            panel.hasAttribute("data-hidden"),
            panel.querySelector("input")?.getAttribute("aria-label"),
        ]);
    const before = panels();

    // choose the second tab, which focuses its field
    view.container.querySelector<HTMLElement>("[role=tab][data-value=b]")?.click();
    flush();

    // both panels stay rendered, the other one hidden by its style
    expect({
        before,
        after: panels(),
        focused: document.activeElement?.getAttribute("aria-label"),
    }).toEqual({
        before: [
            [false, false, "first"],
            [false, true, "second"],
        ],
        after: [
            [false, true, "first"],
            [false, false, "second"],
        ],
        focused: "second",
    });
});

/** Render tabs that close, the first pinned by having no close button. */
function Closable(properties: { readonly onValueChange?: (value: string) => void }): JSX.Element {
    const [tabs, setTabs] = createSignal<readonly string[]>(["a", "b", "c", "d"], {
        ownedWrite: true,
    });

    return (
        <Tabs
            defaultValue="b"
            onValueChange={(value) => properties.onValueChange?.(value)}
            onClose={(closed) => setTabs((all) => all.filter((tab) => tab !== closed))}
        >
            <TabsList>
                <For each={tabs()}>
                    {(tab) => (
                        <TabsItem value={tab}>
                            <TabsTrigger>{tab}</TabsTrigger>
                            {tab === "a" ? undefined : <TabsClose />}
                        </TabsItem>
                    )}
                </For>
            </TabsList>
        </Tabs>
    );
}

/** Write the tabs, the selected one in brackets. */
function tabsIn(container: Element): string {
    return [...container.querySelectorAll("[role=tab]")]
        .map((tab) =>
            tab.getAttribute("aria-selected") === "true"
                ? `[${tab.textContent ?? ""}]`
                : tab.textContent,
        )
        .join(" ");
}

/** Press and release the middle button. */
function middleClick(): MouseEvent {
    return new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
}

test("close tabs", () => {
    const { container } = render(() => <Closable />);
    const tab = (name: string) =>
        [...container.querySelectorAll<HTMLElement>("[role=tab]")].find(
            (each) => each.textContent === name,
        );
    const states = [tabsIn(container)];
    const act = (run: () => void): void => {
        run();
        flush();
        states.push(tabsIn(container));
    };
    act(() => tab("d")?.dispatchEvent(middleClick()));
    act(() => tab("a")?.dispatchEvent(middleClick()));
    act(() => {
        tab("b")?.focus();
        tab("b")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    act(() => container.querySelector<HTMLElement>("[data-slot=tabs-close]")?.click());

    expect(states).toEqual(["a [b] c d", "a [b] c", "a [b] c", "a [c]", "[a]"]);
});

test("take the middle click on a closable tab alone", () => {
    const { container } = render(() => <Closable />);
    const [first, second] = container.querySelectorAll("[role=tab]");

    // expect the browser to open the link of the first tab, which does not close
    const clicks = [first, second].map((tab) => {
        const click = middleClick();
        tab?.dispatchEvent(click);

        return click.defaultPrevented;
    });
    expect(clicks).toEqual([false, true]);
});

test("select after removal", () => {
    const told: string[] = [];
    const { container } = render(() => <Closable onValueChange={(value) => told.push(value)} />);
    container.querySelectorAll<HTMLElement>("[data-slot=tabs-close]")[0]?.click();
    flush();

    expect({ tabs: tabsIn(container), told }).toEqual({ tabs: "a [c] d", told: ["c"] });
});

/** Read the error a part is refused with. */
function refused(view: () => JSX.Element): string {
    return render(() => (
        <Errored fallback={(error) => String(error())}>
            <Tabs>{view()}</Tabs>
        </Errored>
    )).container.textContent;
}

test("refuse invalid tabs", () => {
    expect([refused(() => <TabsTrigger>a</TabsTrigger>), refused(() => <TabsClose />)]).toEqual([
        "TypeError: a tab is invalid: has neither a value nor an item around it",
        "TypeError: a tab's close button needs a tab's item around it",
    ]);
});

test("close and step by control", () => {
    let state: TabsState | undefined;
    const Probe = (): JSX.Element => {
        state = useTabs();

        return null;
    };
    const closed: string[] = [];
    render(() => (
        <Tabs defaultValue="b" onClose={(value) => closed.push(value)} onMove={() => undefined}>
            <Probe />
            <TabsList>
                <For each={["a", "b", "c", "d"]}>
                    {(tab) => (
                        <TabsItem value={tab}>
                            <TabsTrigger>{tab}</TabsTrigger>
                            {tab === "a" ? undefined : <TabsClose />}
                        </TabsItem>
                    )}
                </For>
            </TabsList>
        </Tabs>
    ));
    flush();
    const closable = (["all", "others", "after"] as const).map((place) =>
        state?.closable(place, "b"),
    );
    state?.step(-2);
    flush();

    expect({
        closable,
        stepped: state?.value(),
        moves: [state?.canMove("a", -1), state?.canMove("a", 1), state?.canMove("d", 1)],
        closed,
    }).toEqual({
        closable: [
            ["b", "c", "d"],
            ["c", "d"],
            ["c", "d"],
        ],
        stepped: "d",
        moves: [false, true, false],
        closed: [],
    });
});
