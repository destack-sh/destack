import { expect, onTestFinished, test, vi } from "@destack/test";
import { createSignal, flush, For, type JSX } from "@destack/view";
import { frame, render, stubPopovers } from "@destack/view/test";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "../breadcrumb/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../toolbar/index.ts";
import {
    Overflow,
    type OverflowState,
    OverflowItem,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
    useOverflow,
} from "./index.ts";

/** What takes one step of room in a test. */
const STEPS =
    "[data-slot=overflow-item], [data-slot=overflow-menu-trigger], [data-slot=breadcrumb-item], [data-slot=breadcrumb-separator], [data-slot=toolbar-button], [data-slot=toolbar-separator], [role=tab]";

/** The page's own computed style, as the fake layout pads over it. */
const COMPUTED_STYLE = globalThis.getComputedStyle.bind(globalThis);

/** Find the row around an element. */
function rowOf(element: Element): Element {
    return element.closest("[data-slot=overflow]") ?? element;
}

/** Give every row room for some steps, each shown one taking one, and a menu as many as given. */
function measureSteps(room: number, menu = 1): void {
    // lay the shown steps of a row out one after the other
    stubPopovers();
    const width = (step: Element) =>
        step.matches("[data-slot=overflow-menu-trigger]") ? menu * 10 : 10;
    const sizes = {
        clientWidth: () => room * 10,
        offsetWidth: (element: Element) =>
            shownSteps(rowOf(element)).includes(element) ? width(element) : 0,
        offsetLeft: (element: Element) => {
            // add up the steps before it
            const steps = shownSteps(rowOf(element));
            const before = steps.slice(0, Math.max(0, steps.indexOf(element)));

            return before.reduce((left, step) => left + width(step), 0);
        },
        offsetParent: (element: Element) =>
            element === rowOf(element).firstElementChild
                ? rowOf(element)
                : rowOf(element).firstElementChild,
    };
    const names = Object.entries(sizes);
    const before = names.map(([name]) =>
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
    );
    for (const [name, read] of names) {
        Object.defineProperty(HTMLElement.prototype, name, {
            configurable: true,
            get(this: Element) {
                return read(this);
            },
        });
    }

    // give every row no padding, as the room counts inside it
    const padding = vi.spyOn(globalThis, "getComputedStyle").mockImplementation(
        (element, pseudo) =>
            new Proxy(COMPUTED_STYLE(element, pseudo), {
                get: (style, key) => {
                    // read the page's own value, but no padding
                    const value: unknown = Reflect.get(style, key, style);

                    return key === "paddingLeft" || key === "paddingTop" ? "0px" : value;
                },
            }),
    );
    onTestFinished(() => {
        padding.mockRestore();
        names.forEach(([name], index) => {
            const descriptor = before[index];
            if (descriptor !== undefined) {
                Object.defineProperty(HTMLElement.prototype, name, descriptor);
            }
        });
    });
}

/** Replace the resize observers of a test, to resize every element when called. */
function stubResizes(): () => void {
    // collect the callbacks in place of the browser's observers
    const callbacks: (() => void)[] = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class implements ResizeObserver {
        /** Take the callback to fire. */
        constructor(callback: ResizeObserverCallback) {
            callbacks.push(() => callback([], this));
        }

        /** Observe an element. */
        observe(): void {}

        /** Stop observing an element. */
        unobserve(): void {}

        /** Stop observing. */
        disconnect(): void {}
    };
    onTestFinished(() => {
        globalThis.ResizeObserver = original;
    });

    return () => callbacks.forEach((callback) => callback());
}

/** List the steps shown in an element, a menu in an item as one with it. */
function shownSteps(element: Element): Element[] {
    return [...element.querySelectorAll(STEPS)].filter(
        (step) =>
            step.closest("[hidden]") === null &&
            step.parentElement?.closest("[data-slot=breadcrumb-item]") == null,
    );
}

/** Write what shows, separators as lines and the menu as dots. */
function shownIn(container: Element): string {
    return shownSteps(container)
        .map((step) => {
            const slot = step.getAttribute("data-slot") ?? "";
            const isMenu = step.querySelector("[data-slot=overflow-menu-trigger]") !== null;

            return slot.endsWith("separator")
                ? "|"
                : isMenu || slot === "overflow-menu-trigger"
                  ? "…"
                  : (step.textContent?.trim() ?? "");
        })
        .join(" ");
}

/** Render letters in an overflow. */
function Letters(properties: {
    readonly letters: readonly string[];
    readonly priority?: (letter: string) => number;
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <Overflow>
            <For each={properties.letters}>
                {(letter) => (
                    <OverflowItem priority={properties.priority?.(letter) ?? 0}>
                        {letter}
                    </OverflowItem>
                )}
            </For>
            {"children" in properties ? properties.children : <OverflowMenu />}
        </Overflow>
    );
}

/** Read the overflow around it. */
function Probe(properties: { readonly read: (state: OverflowState) => void }): JSX.Element {
    properties.read(useOverflow());

    return null;
}

test("show what fits", () => {
    const letters = ["a", "b", "c", "d"];
    const shown = [2, 3, 4].map((room) => {
        measureSteps(room);

        return shownIn(render(() => <Letters letters={letters} />).container);
    });

    expect(shown).toEqual(["a …", "a b …", "a b c d"]);
});

test("hide by priority", () => {
    measureSteps(3);
    const priorities = new Map([
        ["a", -1],
        ["d", Infinity],
        ["e", 1],
    ]);
    const { container } = render(() => (
        <Letters
            letters={["a", "b", "c", "d", "e"]}
            priority={(letter) => priorities.get(letter) ?? 0}
        />
    ));

    expect(shownIn(container)).toBe("d e …");
});

test("hide from the menu outward", () => {
    const shown = [4, 3, 2].map((room) => {
        measureSteps(room);

        return shownIn(
            render(() => (
                <Overflow>
                    <OverflowItem>a</OverflowItem>
                    <OverflowMenu />
                    <OverflowItem>b</OverflowItem>
                    <OverflowItem>c</OverflowItem>
                    <OverflowItem>d</OverflowItem>
                    <OverflowItem priority={Infinity}>z</OverflowItem>
                </Overflow>
            )).container,
        );
    });

    expect(shown).toEqual(["a … d z", "a … z", "… z"]);
});

test("reflow on change", () => {
    measureSteps(3);
    const [letters, setLetters] = createSignal<readonly string[]>(["a", "b", "c"], {
        ownedWrite: true,
    });
    const { container } = render(() => <Letters letters={letters()} />);
    const shown = [shownIn(container)];
    for (const next of [
        ["a", "b", "c", "d"],
        ["b", "c", "d"],
    ]) {
        setLetters(next);
        flush();
        shown.push(shownIn(container));
    }

    expect(shown).toEqual(["a b c", "a b …", "b c d"]);
});

test("show everything once it fits without a wide menu", async () => {
    // hide two of four, as the menu is wider than one
    const resize = stubResizes();
    measureSteps(3.7, 1.5);
    const { container } = render(() => <Letters letters={["a", "b", "c", "d"]} />);
    const shown = [shownIn(container)];

    // give room for all four, but not for three and the menu
    measureSteps(4, 1.5);
    resize();
    await frame();
    flush();
    shown.push(shownIn(container));

    expect(shown).toEqual(["a b …", "a b c d"]);
});

test("separate shown items", () => {
    measureSteps(5);
    const trail = render(() => (
        <Breadcrumb>
            <Overflow>
                <BreadcrumbList>
                    <BreadcrumbItem>Home</BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <OverflowMenu />
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>Trips</BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>Lisbon</BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <BreadcrumbPage>Day</BreadcrumbPage>
                    </BreadcrumbItem>
                </BreadcrumbList>
            </Overflow>
        </Breadcrumb>
    ));
    const toolbar = render(() => (
        <Toolbar>
            <Overflow>
                <ToolbarButton>B</ToolbarButton>
                <ToolbarButton>I</ToolbarButton>
                <ToolbarButton>U</ToolbarButton>
                <ToolbarSeparator />
                <ToolbarButton>L</ToolbarButton>
                <ToolbarButton>N</ToolbarButton>
                <OverflowMenu>
                    <OverflowMenuTrigger />
                </OverflowMenu>
            </Overflow>
        </Toolbar>
    ));

    expect([shownIn(trail.container), shownIn(toolbar.container)]).toEqual([
        "Home | … | Day",
        "B I U | …",
    ]);
});

test("show a chosen tab", async () => {
    measureSteps(3);
    const { container } = render(() => (
        <Tabs defaultValue="a">
            <Overflow>
                <TabsList>
                    <For each={["a", "b", "c", "d"]}>
                        {(value) => <TabsTrigger value={value}>{value}</TabsTrigger>}
                    </For>
                </TabsList>
                <OverflowMenu />
            </Overflow>
        </Tabs>
    ));
    const before = shownIn(container);
    container.querySelector<HTMLElement>("[data-slot=overflow-menu-trigger]")?.click();
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    items.find((item) => item.textContent === "d")?.click();
    flush();
    await frame();
    await frame();
    flush();

    expect({
        before,
        items: items.map((item) => item.textContent),
        after: shownIn(container),
        focused: document.activeElement?.textContent,
    }).toEqual({ before: "a b …", items: ["c", "d"], after: "a d …", focused: "d" });
});

test("press a hidden button while it shows", async () => {
    measureSteps(2);
    const pressed: string[] = [];
    const { container } = render(() => (
        <Toolbar>
            <Overflow>
                <For each={["a", "b", "c"]}>
                    {(letter) => (
                        <OverflowItem>
                            <button onClick={() => pressed.push(shownIn(container))}>
                                {letter}
                            </button>
                        </OverflowItem>
                    )}
                </For>
                <OverflowMenu />
            </Overflow>
        </Toolbar>
    ));
    flush();
    const before = shownIn(container);
    container.querySelector<HTMLElement>("[data-slot=overflow-menu-trigger]")?.click();
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    items.find((item) => item.textContent === "c")?.click();
    flush();
    await frame();
    await frame();
    flush();

    // the pressed button shows beside the menu during the press alone
    expect({ before, pressed, after: shownIn(container) }).toEqual({
        before: "a …",
        pressed: ["a c …"],
        after: "a …",
    });
});

test("report overflow without a menu", () => {
    measureSteps(2);
    let state: OverflowState | undefined;
    const { container } = render(() => (
        <Letters letters={["a", "b", "c"]}>
            <Probe read={(each) => (state = each)} />
        </Letters>
    ));
    flush();

    expect({
        shown: shownIn(container),
        hidden: state?.hidden().map((entry) => entry.label()),
    }).toEqual({ shown: "a b", hidden: ["c"] });
});

test("render a menu of one's own", () => {
    measureSteps(2);
    const { container } = render(() => (
        <Letters letters={["a", "b", "c"]}>
            <OverflowMenu>
                <OverflowMenuTrigger>all</OverflowMenuTrigger>
                <OverflowMenuContent>{(entry) => <b>{entry.label()}</b>}</OverflowMenuContent>
            </OverflowMenu>
        </Letters>
    ));
    flush();
    const trigger = container.querySelector<HTMLElement>("[data-slot=overflow-menu-trigger]");
    trigger?.click();
    flush();

    expect({
        trigger: trigger?.textContent,
        content: document.querySelector("[data-slot=overflow-menu-content]")?.textContent,
    }).toEqual({ trigger: "all", content: "bc" });
});

test("shrink a non-hideable entry when room is narrower than its whole width", () => {
    // shrink one non-hideable item at width 0
    measureSteps(2);
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "offsetWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get(this: HTMLElement) {
            if (!this.matches("[data-slot=overflow-item]")) {
                return 0;
            }
            const content = this.parentElement;

            return content?.style.width === "0px" || content?.style.width === "0" ? 15 : 40;
        },
    });
    onTestFinished(() => {
        if (originalOffsetWidth !== undefined) {
            Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
        }
    });

    const { container } = render(() => (
        <Overflow>
            <OverflowItem priority={Infinity}>Long title</OverflowItem>
        </Overflow>
    ));
    flush();

    const overflow = container.querySelector<HTMLElement>("[data-slot=overflow]");
    expect(overflow?.style.getPropertyValue("min-inline-size")).toBe("15px");
    expect(overflow?.style.getPropertyValue("contain-intrinsic-inline-size")).toBe("40px");
});
