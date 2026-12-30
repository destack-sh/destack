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

/** Read the margin set on an element, the same on every side. */
function margin(element: Element): number {
    return element instanceof HTMLElement ? Number.parseFloat(element.style.margin) || 0 : 0;
}

/** Give every row room for some steps, each shown one taking one, and a menu as many as given. */
function measureSteps(room: number, menu = 1, onRead: () => void = () => undefined): void {
    // lay the shown steps of a row out one after the other
    stubPopovers();
    const width = (step: Element) => {
        const isEmpty = step.matches("[data-slot=overflow-item]") && step.textContent === "";

        return isEmpty ? 0 : step.matches("[data-slot=overflow-menu-trigger]") ? menu * 10 : 10;
    };
    const sizes = {
        clientWidth: (element: Element) => {
            // size the row by its content, up to the room
            const whole =
                element instanceof HTMLElement
                    ? element.style.getPropertyValue("contain-intrinsic-inline-size")
                    : "";

            return whole === "" ? room * 10 : Math.min(room * 10, Number.parseFloat(whole));
        },
        offsetWidth: (element: Element) =>
            shownSteps(rowOf(element)).includes(element) ? width(element) : 0,
        offsetLeft: (element: Element) => {
            // add up the steps before it with their margins
            const steps = shownSteps(rowOf(element));
            const before = steps.slice(0, Math.max(0, steps.indexOf(element)));

            return before.reduce(
                (left, step) => left + width(step) + 2 * margin(step),
                margin(element),
            );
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
                onRead();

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

test("show what fits", async () => {
    const letters = ["a", "b", "c", "d"];
    const shown: string[] = [];
    for (const room of [2, 3, 4]) {
        measureSteps(room);
        const { container } = render(() => <Letters letters={letters} />);
        await frame();
        shown.push(shownIn(container));
    }

    expect(shown).toEqual(["a …", "a b …", "a b c d"]);
});

test("hide by priority", async () => {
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
    await frame();

    expect(shownIn(container)).toBe("d e …");
});

test("hide from the menu outward", async () => {
    const shown: string[] = [];
    for (const room of [4, 3, 2]) {
        measureSteps(room);
        const { container } = render(() => (
            <Overflow>
                <OverflowItem>a</OverflowItem>
                <OverflowMenu />
                <OverflowItem>b</OverflowItem>
                <OverflowItem>c</OverflowItem>
                <OverflowItem>d</OverflowItem>
                <OverflowItem priority={Infinity}>z</OverflowItem>
            </Overflow>
        ));
        await frame();
        shown.push(shownIn(container));
    }

    expect(shown).toEqual(["a … d z", "a … z", "… z"]);
});

test("reflow on change", async () => {
    measureSteps(3);
    const [letters, setLetters] = createSignal<readonly string[]>(["a", "b", "c"], {
        ownedWrite: true,
    });
    const { container } = render(() => <Letters letters={letters()} />);
    await frame();
    const shown = [shownIn(container)];
    for (const next of [
        ["a", "b", "c", "d"],
        ["b", "c", "d"],
    ]) {
        setLetters(next);
        flush();
        await frame();
        shown.push(shownIn(container));
    }

    expect(shown).toEqual(["a b c", "a b …", "b c d"]);
});

test("show everything once it fits without a wide menu", async () => {
    // hide two of four, as the menu is wider than one
    const resize = stubResizes();
    measureSteps(3.7, 1.5);
    const { container } = render(() => <Letters letters={["a", "b", "c", "d"]} />);
    await frame();
    const shown = [shownIn(container)];

    // give room for all four, but not for three and the menu
    measureSteps(4, 1.5);
    resize();
    await frame();
    await frame();
    flush();
    shown.push(shownIn(container));

    expect(shown).toEqual(["a b …", "a b c d"]);
});

test("separate shown items", async () => {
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
    await frame();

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
    await frame();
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
    await frame();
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

test("report overflow without a menu", async () => {
    measureSteps(2);
    let state: OverflowState | undefined;
    const { container } = render(() => (
        <Letters letters={["a", "b", "c"]}>
            <Probe read={(each) => (state = each)} />
        </Letters>
    ));
    await frame();
    flush();

    expect({
        shown: shownIn(container),
        hidden: state?.hidden().map((entry) => entry.label()),
    }).toEqual({ shown: "a b", hidden: ["c"] });
});

test("render a menu of one's own", async () => {
    measureSteps(2);
    const { container } = render(() => (
        <Letters letters={["a", "b", "c"]}>
            <OverflowMenu>
                <OverflowMenuTrigger>all</OverflowMenuTrigger>
                <OverflowMenuContent>{(entry) => <b>{entry.label()}</b>}</OverflowMenuContent>
            </OverflowMenu>
        </Letters>
    ));
    await frame();
    flush();
    const trigger = container.querySelector<HTMLElement>("[data-slot=overflow-menu-trigger]");
    trigger?.click();
    flush();

    expect({
        trigger: trigger?.textContent,
        content: document.querySelector("[data-slot=overflow-menu-content]")?.textContent,
    }).toEqual({ trigger: "all", content: "bc" });
});

test("measure every row at once", async () => {
    // count the changes between two reads of a length
    const changes = new MutationObserver(() => undefined);
    let layouts = 0;
    measureSteps(2, 1, () => {
        layouts += changes.takeRecords().length > 0 ? 1 : 0;
    });
    const letters = ["a", "b", "c", "d", "e", "f"];
    const { container } = render(() => (
        <For each={["one", "two", "three"]}>{() => <Letters letters={letters} />}</For>
    ));
    changes.observe(container, { subtree: true, attributes: true, childList: true });
    await frame();
    changes.disconnect();

    // expect one for all, for the fewest, for the room, for the choice and for the filled row
    expect({ layouts, shown: [...container.children].map(shownIn) }).toEqual({
        layouts: 5,
        shown: ["a …", "a …", "a …"],
    });
});

test("show an entry with margins once it fills", async () => {
    // start with an empty entry
    const resize = stubResizes();
    measureSteps(4);
    const [text, setText] = createSignal("");
    const { container } = render(() => (
        <Overflow>
            <OverflowMenu />
            <OverflowItem style={{ margin: "10px" }}>{text()}</OverflowItem>
        </Overflow>
    ));
    await frame();
    const before = shownIn(container);

    // fill it
    setText("a");
    flush();
    resize();
    await frame();
    await frame();
    const row = container.querySelector<HTMLElement>("[data-slot=overflow]");

    // expect it shown, the row as long as the entry with its margins
    expect({
        before,
        after: shownIn(container),
        length: row?.style.getPropertyValue("contain-intrinsic-inline-size"),
    }).toEqual({ before: "", after: "a", length: "30px" });
});
