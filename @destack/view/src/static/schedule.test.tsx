import { expect, onTestFinished, test, vi } from "@destack/test";
import { present } from "@destack/schema";
import { wait } from "../test/dom.ts";
import { INTERACTIVE_MARK } from "./mark.ts";
import { IslandSchedule, type IslandHydrator } from "./schedule.ts";

/** A page of two islands: the first with a link, the second with a form and near the screen. */
const PAGE = [
    '<div data-island="bar"><button id="menu"></button><a id="link" href="#docs"></a></div>',
    '<div data-island="chart" data-island-hydration="visible"><button id="zoom"></button><form id="form"><input id="name"></form></div>',
].join("");

/** A started schedule: what happened on its page, and the moments a test decides. */
interface StartedPage {
    /** Each load, hydration, and event an island handled, in order. */
    readonly events: string[];
    /** Finish loading the page's code, or fail to. */
    readonly loading: PromiseWithResolvers<void>[];
    /** Let the page be idle. */
    readonly idle: () => void;
    /** Bring an element near the screen. */
    readonly approach: (id: string) => void;
}

/** Count the marks that say a page is interactive. */
function marks(): number {
    return performance.getEntriesByName(INTERACTIVE_MARK).length;
}

/** Find an element of the page. */
function element(id: string): HTMLElement {
    return present(document.querySelector<HTMLElement>(`#${id}`), id);
}

/** Start the schedule of a page whose islands record the events they handle. */
function startPage(): StartedPage {
    // show the page, whose elements come near the screen as the test says
    const events: string[] = [];
    const loading: PromiseWithResolvers<void>[] = [];
    document.body.innerHTML = PAGE;
    const listeners: ((entries: unknown[]) => void)[] = [];
    vi.stubGlobal(
        "IntersectionObserver",
        vi.fn(function observe(listener: (entries: unknown[]) => void) {
            listeners.push(listener);

            return { observe() {}, disconnect() {} };
        }),
    );

    // handle an island's clicks, and the page's keys with the first island
    const hydrator: IslandHydrator = {
        hydrate: async (roots) => {
            for (const root of roots) {
                events.push(`hydrate ${root.dataset["island"]}`);
                root.addEventListener("click", ({ target }) => {
                    events.push(`click ${target instanceof Element ? target.id : ""}`);
                });
                if (root.dataset["island"] === "bar") {
                    window.addEventListener("keydown", ({ key }) => events.push(`key ${key}`), {
                        signal: closing.signal,
                    });
                }
            }
        },
    };
    const load = async () => {
        const loaded = Promise.withResolvers<void>();
        loading.push(loaded);
        events.push("load");
        await loaded.promise;

        return hydrator;
    };

    // start it until the test ends
    const closing = new AbortController();
    const idle = Promise.withResolvers<void>();
    new IslandSchedule(load, { idle: () => idle.promise }).start(closing.signal);
    onTestFinished(() => {
        closing.abort();
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    return {
        events,
        loading,
        idle: idle.resolve,
        approach: (id) => {
            for (const listener of listeners) {
                listener([{ isIntersecting: true, target: element(id) }]);
            }
        },
    };
}

/** Finish the page's last load, and let its islands hydrate. */
async function finish({ loading }: StartedPage): Promise<void> {
    present(loading.at(-1), "the load").resolve();
    await wait(0);
}

test("hydrate the idle page", async () => {
    // load nothing before the page is idle, then leave the far island out
    const page = startPage();
    const marked = marks();
    const before = [...page.events];
    page.idle();
    await vi.waitFor(() => expect(page.loading.length).toBe(1));
    await finish(page);

    // expect it to be interactive once
    expect({ before, events: page.events, marks: marks() - marked }).toEqual({
        before: [],
        events: ["load", "hydrate bar"],
        marks: 1,
    });
});

test("hydrate an island near the screen", async () => {
    const page = startPage();
    page.approach("zoom");
    await finish(page);

    expect(page.events).toEqual(["load", "hydrate chart"]);
});

test("repeat the last press", async () => {
    // press both islands before the code loaded, then once more after
    const page = startPage();
    element("menu").click();
    element("zoom").click();
    await finish(page);
    element("menu").click();

    expect(page.events).toEqual([
        "load",
        "hydrate bar",
        "hydrate chart",
        "click zoom",
        "click menu",
    ]);
});

test("repeat a key beside a press", async () => {
    // press a button and a shortcut, and Enter on a button, which the browser follows with a click
    const page = startPage();
    element("menu").click();
    element("menu").dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
    element("menu").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await finish(page);

    expect(page.events).toEqual(["load", "hydrate bar", "click menu", "key k"]);
});

test("leave links to the browser", () => {
    // follow the link at once, loading nothing for it
    const page = startPage();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    element("link").dispatchEvent(click);

    expect([click.defaultPrevented, page.events]).toEqual([false, []]);
});

test("leave a button to the browser that opens served content", async () => {
    // press the menu, then buttons that open content, by popover, by command, and without either
    const page = startPage();
    const served = document.createElement("div");
    served.append(document.createElement("p"));
    const targets = {
        popover: { popoverTargetElement: served },
        command: { command: "show-modal", commandForElement: served },
        commandless: { command: "", commandForElement: served },
        empty: { popoverTargetElement: document.createElement("div") },
    };
    element("menu").click();
    const held = Object.entries(targets).flatMap(([id, target]) => {
        const button = Object.assign(document.createElement("button"), { id });
        for (const [key, value] of Object.entries(target)) {
            Object.defineProperty(button, key, { value });
        }
        element("zoom").before(button);
        const click = new MouseEvent("click", { bubbles: true, cancelable: true });
        button.dispatchEvent(click);

        return click.defaultPrevented ? [id] : [];
    });
    await finish(page);

    // expect the last held press alone to repeat
    expect({ held, events: page.events }).toEqual({
        held: ["commandless", "empty"],
        events: ["load", "hydrate bar", "hydrate chart", "click empty"],
    });
});

test("repeat an edit and a submit", async () => {
    // edit the field of an island that waits, then submit its form
    const page = startPage();
    const field = element("name");
    const form = element("form");
    const handled: string[] = [];
    form.addEventListener("input", () => handled.push(`input, ${page.events.join(", ")}`));
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        handled.push(`submit, ${page.events.join(", ")}`);
    });
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    const early = [submit.defaultPrevented, handled.length];
    await finish(page);

    // expect the island to handle each once, after it hydrated
    expect({ early, handled }).toEqual({
        early: [true, 0],
        handled: ["input, load, hydrate chart", "submit, load, hydrate chart"],
    });
});

test("load again after a failure", async () => {
    // report the failed load, then press again
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    const page = startPage();
    element("menu").click();
    const failure = new Error("offline");
    present(page.loading[0], "the load").reject(failure);
    await vi.waitFor(() => expect(reported.mock.calls).toEqual([[failure]]));
    element("menu").click();
    await finish(page);

    expect(page.events).toEqual(["load", "load", "hydrate bar", "click menu"]);
});
