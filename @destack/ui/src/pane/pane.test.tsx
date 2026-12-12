import { expect, onTestFinished, test } from "@destack/test";
import { ActionRegistry, createSignal, Errored, flush, type JSX } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import {
    Pane,
    PaneHeader,
    PaneContent,
    PaneEmpty,
    PaneGroup,
    PaneLayout,
    type PaneChange,
    type PaneGroupControl,
    type PaneMove,
    PaneTabsList,
    usePane,
    usePaneGroup,
} from "./index.ts";
import { Overflow, OverflowMenu } from "../overflow/index.ts";
import { Tabs } from "../tabs/index.ts";

/** Render a group whose layout a test changes, counting the contents it builds. */
function renderGroup(start: PaneLayout, onMove?: (move: PaneMove) => void) {
    stubPopovers();
    const [layout, setLayout] = createSignal(start, { ownedWrite: true });
    const built: string[] = [];
    const actions = new ActionRegistry();
    const { container } = render(
        () => (
            <PaneGroup
                layout={layout()}
                onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
                {...(onMove === undefined ? {} : { onMove })}
                content={(item) => {
                    built.push(item().id);

                    return <input aria-label={item().value} />;
                }}
            />
        ),
        { actions },
    );
    flush();
    const change = (verb: (all: PaneLayout) => PaneLayout): void => {
        setLayout(verb);
        flush();
    };

    return { container, layout, change, built, actions };
}

/** Press a key on an element. */
function press(element: Element | null, key: string): void {
    element?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    flush();
}

test("build content once", () => {
    const { container, layout, change, built } = renderGroup(PaneLayout.of(["a", "b"], ["c"]));
    const input = container.querySelector<HTMLInputElement>("input[aria-label=a]");
    if (input !== null) {
        input.value = "typed";
    }
    const [one, two] = PaneLayout.panes(layout()).map(({ id }) => id);
    change((all) => PaneLayout.move(all, "a", { kind: "side", pane: one ?? "", side: "bottom" }));
    change((all) => PaneLayout.swap(all, one ?? "", two ?? ""));
    change((all) => PaneLayout.move(all, "a", { kind: "item", pane: two ?? "" }));
    const after = container.querySelector<HTMLInputElement>("input[aria-label=a]");

    expect({ isSame: after === input, value: after?.value, built }).toEqual({
        isSame: true,
        value: "typed",
        built: ["a", "c", "b"],
    });
});

test("manage tabs", () => {
    const { container, layout } = renderGroup(PaneLayout.of(["a", "b"]));
    const tab = (name: string) =>
        [...container.querySelectorAll<HTMLElement>("[role=tab]")].find(
            (each) => each.textContent === name,
        );
    tab("b")?.click();
    flush();
    const selected = PaneLayout.panes(layout()).map((pane) => PaneLayout.selected(pane)?.id);
    for (let count = 0; count < 2; count += 1) {
        container.querySelector<HTMLElement>("[data-slot=tabs-close]")?.click();
        flush();
    }

    // keep the last pane, empty
    expect({
        selected,
        panes: PaneLayout.panes(layout()).map((pane) => pane.items.length),
    }).toEqual({
        selected: ["b"],
        panes: [0],
    });
});

test("label content by tab", () => {
    const { container } = renderGroup(PaneLayout.of(["a"]));
    const panel = container.querySelector("[role=tabpanel]");
    const labelled = panel?.getAttribute("aria-labelledby") ?? "";
    const [layout] = createSignal(PaneLayout.of(["a"]));
    const plain = render(() => (
        <PaneGroup layout={layout()} content={() => <p>text</p>}>
            {() => (
                <Pane>
                    <PaneHeader>bar</PaneHeader>
                    <PaneContent />
                </Pane>
            )}
        </PaneGroup>
    )).container;
    flush();

    expect({
        tab: container.ownerDocument.getElementById(labelled)?.textContent,
        isControlled:
            container.querySelector("[role=tab]")?.getAttribute("aria-controls") === panel?.id,
        plain: plain.querySelectorAll("[role=tabpanel]").length,
    }).toEqual({ tab: "a", isControlled: true, plain: 0 });
});

test("show empty pane text", () => {
    stubPopovers();
    const start = PaneLayout.of(["a"]);
    const kept: PaneLayout =
        start.root?.kind === "leaf"
            ? { ...start, empty: "keep", root: { ...start.root, items: [], recent: [] } }
            : start;
    const { container } = render(() => (
        <PaneGroup layout={kept}>
            {() => (
                <Pane>
                    <Tabs control={usePane().tabs}>
                        <PaneHeader render={(bar) => <Overflow {...bar} />}>
                            <PaneTabsList />
                            <OverflowMenu />
                        </PaneHeader>
                    </Tabs>
                    <PaneContent />
                    <PaneEmpty>drop something here</PaneEmpty>
                </Pane>
            )}
        </PaneGroup>
    ));
    flush();

    expect(container.querySelector("[data-slot=pane]")?.textContent).toBe("drop something here");
});

test("move focus by Tab", () => {
    const { container } = renderGroup(PaneLayout.of(["a", "b"], ["c"]));
    const focused: (string | null)[] = [];
    container.querySelector<HTMLElement>("[role=tab]")?.focus();
    for (let count = 0; count < 4; count += 1) {
        const { activeElement } = document;
        focused.push(
            activeElement?.getAttribute("aria-label") ?? activeElement?.textContent ?? null,
        );
        press(activeElement, "Tab");
    }

    expect(focused).toEqual(["a", "a", "c", "c"]);
});

test("activate the pane a person focuses", () => {
    const { container, layout } = renderGroup(PaneLayout.of(["a"], ["b"]));
    container.querySelector<HTMLElement>("input[aria-label=b]")?.focus();
    flush();

    expect(PaneLayout.active(layout())?.items.map(({ id }) => id)).toEqual(["b"]);
});

/** Press a shortcut on an element, as Control on the platform of the tests. */
function shortcut(element: Element | null | undefined, key: string, keys: KeyboardEventInit): void {
    element?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...keys }),
    );
    flush();
}

/** Write what each pane has open. */
function openIn(layout: PaneLayout): readonly string[] {
    return PaneLayout.panes(layout).map(({ items }) => items.map(({ value }) => value).join(" "));
}

test("edit layout by keys", () => {
    const { container, layout } = renderGroup(PaneLayout.of(["a", "b"]));
    const tab = (name: string) =>
        [...container.querySelectorAll<HTMLElement>("[role=tab]")].find(
            (each) => each.textContent === name,
        );
    const states = [openIn(layout())];
    const act = (name: string, key: string, keys: KeyboardEventInit): void => {
        tab(name)?.focus();
        flush();
        shortcut(tab(name), key, keys);
        states.push(openIn(layout()));
    };
    act("a", "ArrowRight", { shiftKey: true, altKey: true });
    act("a", "w", { ctrlKey: true });
    act("b", "T", { ctrlKey: true, shiftKey: true });
    act("a", "\\", { ctrlKey: true });

    expect(states).toEqual([["a b"], ["b a"], ["b"], ["b a"], ["b a", "a"]]);
});

test("apply same-moment changes in order", () => {
    const layout = PaneLayout.of(["a", "b", "c"]);
    const given: PaneChange[] = [];
    let control: PaneGroupControl | undefined;
    const Probe = (): JSX.Element => {
        control = usePaneGroup();

        return null;
    };
    render(() => (
        <PaneGroup layout={layout} onLayoutChange={(change) => given.push(change)}>
            {() => (
                <Pane>
                    <Probe />
                </Pane>
            )}
        </PaneGroup>
    ));
    control?.close("b");
    control?.close("c");

    // give the owner each change, which composes in order
    expect(given).toEqual([
        { verb: "close", item: "b" },
        { verb: "close", item: "c" },
    ]);
    expect(openIn(given.reduce((all, change) => PaneLayout.apply(all, change), layout))).toEqual([
        "a",
    ]);
});

test("open a closed pane's tabs again", () => {
    let control: PaneGroupControl | undefined;
    const [layout, setLayout] = createSignal(PaneLayout.of(["a"], ["b", "c"]));
    const Probe = (): JSX.Element => {
        control = usePaneGroup();

        return null;
    };
    render(() => (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
        >
            {() => (
                <Pane>
                    <Probe />
                </Pane>
            )}
        </PaneGroup>
    ));
    control?.remove("pane-2");
    flush();
    control?.reopen();
    flush();
    control?.reopen();
    flush();

    expect(openIn(layout())).toEqual(["a c b"]);
});

test("pop a tab into a window", () => {
    stubPopovers();
    const opened: unknown[] = [];
    let isRefused = true;
    let control: PaneGroupControl | undefined;
    const [layout, setLayout] = createSignal(PaneLayout.of(["a", "b"]));
    const Probe = (): JSX.Element => {
        control = usePaneGroup();

        return null;
    };
    const { container } = render(() => (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
            href={(item) => `/files/${item.value}`}
        >
            {() => (
                <Pane>
                    <Probe />
                    <Tabs control={usePane().tabs}>
                        <PaneHeader render={(bar) => <Overflow {...bar} />}>
                            <PaneTabsList />
                            <OverflowMenu />
                        </PaneHeader>
                    </Tabs>
                </Pane>
            )}
        </PaneGroup>
    ));
    const view = container.ownerDocument.defaultView;
    if (view !== null) {
        view.open = (href, target) => {
            opened.push([href, target]);

            return isRefused ? null : view;
        };
    }
    const move = { id: "b", type: "tab", isCopied: false, items: [] };
    const states = [openIn(layout())];
    for (const refused of [true, false]) {
        isRefused = refused;
        void control?.move({ ...move, place: { kind: "window" } });
        flush();
        states.push(openIn(layout()));
    }

    expect({
        opened,
        states,
        links: [...container.querySelectorAll("[role=tab]")].map((tab) => tab.getAttribute("href")),
    }).toEqual({
        opened: [
            ["/files/b", "_blank"],
            ["/files/b", "_blank"],
        ],
        states: [["a b"], ["a b"], ["a"]],
        links: ["/files/a"],
    });
});

/** Lay every element out as wide as a phone, or as a desktop, until the test ends. */
function layOut(width: number): void {
    const page = Object.getOwnPropertyDescriptors(HTMLElement.prototype);
    for (const [name, value] of [
        ["clientWidth", width],
        ["clientHeight", 700],
    ] as const) {
        Object.defineProperty(HTMLElement.prototype, name, {
            configurable: true,
            get: () => value,
        });
    }
    onTestFinished(() => {
        // give it back what it had of its own
        for (const name of ["clientWidth", "clientHeight"] as const) {
            const own = page[name];
            if (own === undefined) {
                Reflect.deleteProperty(HTMLElement.prototype, name);
            } else {
                Object.defineProperty(HTMLElement.prototype, name, own);
            }
        }
    });
}

test("stack narrow panes", () => {
    layOut(360);
    const { container, layout } = renderGroup(PaneLayout.of(["a"], ["b", "c"]));
    const shown = () =>
        [...container.querySelectorAll("[data-slot=pane]:not([hidden])")].map((pane) =>
            [...pane.querySelectorAll("[role=tab]")].map((tab) => tab.textContent).join(" "),
        );
    const states = [shown()];
    [...container.querySelectorAll<HTMLElement>("[role=tab]")]
        .find((each) => each.textContent === "c")
        ?.click();
    flush();
    states.push(shown());

    expect({
        states,
        selected: PaneLayout.panes(layout()).map((pane) => PaneLayout.selected(pane)?.id),
        active: layout().active,
    }).toEqual({ states: [["a b c"], ["a b c"]], selected: ["a", "c"], active: "pane-2" });
});

test("keep wide panes side by side", () => {
    layOut(1000);
    const { container } = renderGroup(PaneLayout.of(["a"], ["b"], ["c"], ["d"], ["e"], ["f"]));

    expect(container.querySelectorAll("[data-slot=pane]:not([hidden])").length).toBe(6);
});

test("lock unhandled layouts", () => {
    stubPopovers();
    const { container } = render(() => <PaneGroup layout={PaneLayout.of(["a", "b"], ["c"])} />);
    flush();

    expect({
        tab: container
            .querySelector("[data-slot=tabs-item], [data-tab]")
            ?.hasAttribute("data-disabled"),
        line: container.querySelector("[data-slot=pane-handle]")?.getAttribute("tabindex"),
    }).toEqual({ tab: true, line: "-1" });
});

test("tell ids apart", () => {
    const { container } = renderGroup(PaneLayout.of(["my file", "my-file"]));
    const ids = [...container.querySelectorAll("[role=tab]")].map(({ id }) => id);

    expect(new Set(ids).size).toBe(2);
});

test("offer tab and pane menus", () => {
    const { container, actions } = renderGroup(PaneLayout.of(["a", "b"], ["c"]));
    const names = (selector: string) =>
        actions.actionsOn(container.querySelector(selector)).map(({ name }) => name);

    expect({
        tab: names("[role=tab]"),
        bar: names("[data-slot=pane-header]"),
        content: names("input"),
    }).toEqual({
        tab: [
            "tab.close",
            "tab.closeOthers",
            "tab.closeAfter",
            "tab.closeAll",
            "item.move",
            "pane.splitRight",
            "pane.splitDown",
            "pane.moveTabTo",
            "pane.floatTab",
        ],
        bar: ["pane.maximize", "pane.close", "pane.keepEmpty", "pane.even"],
        content: [],
    });
});

test("refuse parts outside a pane", () => {
    const { container } = render(() => (
        <Errored fallback={(error) => String(error())}>
            <PaneContent />
        </Errored>
    ));

    expect(container.textContent).toBe("TypeError: a pane's elements need a pane around them");
});
