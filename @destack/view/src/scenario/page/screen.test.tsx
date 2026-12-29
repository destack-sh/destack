import { expect, onTestFinished, test, vi } from "@destack/test";
import { createEffect, createRoot, createSignal, flush } from "../../solid/reactive.ts";
import { Screen } from "./screen.ts";

test("count only the texts a person sees", () => {
    // draw a status beside a closed menu that offers it, and a hidden copy
    const container = document.createElement("div");
    container.innerHTML = `
        <span>Started</span>
        <div popover="auto"><div>Started</div></div>
        <div hidden><span>Started</span></div>
    `;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // the closed menu and the hidden copy stay out of the count
    const counted = screen.observe({ count: { text: "Started" } });
    container.remove();

    expect(counted).toBe(1);
});

test("read text without what a picture draws", () => {
    // draw a name after its initials, and a separator no one hears
    const container = document.createElement("div");
    container.innerHTML = `<p>shared with <span role="img">D</span>Dana <i aria-hidden="true">/</i> Mira</p>`;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // read the line, and the initials where a check asks for them
    const line = screen.observe({ text: { css: "p" } });
    const initials = screen.observe({ text: { css: "span" } });
    container.remove();

    expect({ line, initials }).toEqual({ line: "shared with Dana / Mira", initials: "D" });
});

test("locate a frame by its title and refuse searching its page", () => {
    // draw two frames beside each other
    const container = document.createElement("div");
    container.innerHTML = `<iframe title="Notes"></iframe><iframe title="Tasks"></iframe>`;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // find one frame, and refuse a search in the page of the frame
    const counted = screen.observe({ count: { frame: "Notes" } });
    const searched = () =>
        screen.observe({ count: { role: "listitem", within: { frame: "Notes" } } });
    expect(searched).toThrow(
        new TypeError(
            `{"role":"listitem","within":{"frame":"Notes"}} is invalid: only a browser driver searches the page in a frame`,
        ),
    );
    container.remove();

    expect(counted).toBe(1);
});

test("report a control under another box", () => {
    // draw a button and a bar
    const container = document.createElement("div");
    container.innerHTML = `<button type="button">Archive</button><div data-slot="toolbar"></div>`;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // lay the bar over the button
    const toolbar = container.querySelector("[data-slot=toolbar]");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 80, height: 24 }),
    );
    vi.spyOn(document, "elementFromPoint").mockReturnValue(toolbar);
    onTestFinished(() => {
        vi.restoreAllMocks();
    });

    // report the button
    const faults = screen.faults();
    container.remove();

    expect(faults).toEqual(["'Archive' sits under toolbar"]);
});

test("allow a control under the icon of a sticky box", () => {
    // draw a button and a heading that stays in view
    const container = document.createElement("div");
    container.innerHTML = `<button type="button">Archive</button><div style="position: sticky"><svg></svg></div>`;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // lay the heading's icon over the button
    const icon = container.querySelector("svg");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 80, height: 24 }),
    );
    vi.spyOn(document, "elementFromPoint").mockReturnValue(icon);
    onTestFinished(() => {
        vi.restoreAllMocks();
    });

    // report nothing
    const faults = screen.faults();
    container.remove();

    expect(faults).toEqual([]);
});

test("report text past its box without an ellipsis", () => {
    // draw a title, one that ends in an ellipsis, and one that fades out
    const container = document.createElement("div");
    container.innerHTML = `
        <span style="overflow-x: hidden">Quarterly planning notes</span>
        <span style="overflow-x: hidden; text-overflow: ellipsis">Quarterly planning notes</span>
        <span style="overflow-x: hidden; mask-image: linear-gradient(to right, black 80%, transparent)">Quarterly planning notes</span>
    `;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // lay the titles past their boxes
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(80);
    onTestFinished(() => {
        vi.restoreAllMocks();
    });

    // report the title without an ellipsis or a fade
    const faults = screen.faults();
    container.remove();

    expect(faults).toEqual(["'Quarterly planning notes' is cut off"]);
});

test("read the value of a select", () => {
    // draw a time zone select with one zone chosen
    const container = document.createElement("div");
    container.innerHTML = `<label>Time zone <select><option value="asia-tokyo">Asia/Tokyo</option><option value="europe-zurich" selected>Europe/Zurich</option></select></label>`;
    document.body.append(container);
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // read the chosen zone as a person reads the field
    const value = screen.observe({ value: { role: "combobox", name: "Time zone" } });
    container.remove();

    expect(value).toBe("Europe/Zurich");
});

test("refuse a target that matches several elements at once", async () => {
    // draw two links of one name, counting each wait
    const container = document.createElement("div");
    container.innerHTML = `<a href="/terms">Dictionary</a><a href="/dictionary">Dictionary</a>`;
    document.body.append(container);
    let waits = 0;
    using screen = new Screen(container, async () => {}, {
        sleep: async () => void (waits += 1),
    });

    // fail once the page settles, since a person cannot tell which link the step means
    const found = screen.find({ role: "link", name: "Dictionary" });
    await expect(found).rejects.toThrow(
        new TypeError(`{"role":"link","name":"Dictionary"} matches '2' elements`),
    );
    container.remove();

    // skip waiting when the page is already settled
    expect(waits).toBe(0);
});

test("place a fanout at the run that raised it", () => {
    // follow one signal from five effects, taking the warnings Solid logs
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());
    using screen = new Screen(document.body, async () => {}, { sleep: async () => {} });
    const [count, setCount] = createSignal(0, { name: "count" });
    const dispose = createRoot((disposeRoot) => {
        for (let index = 0; index < 5; index++) {
            createEffect(
                () => count(),
                () => {},
            );
        }

        return disposeRoot;
    });

    // write it as often as five hot scopes take, then read the faults
    for (let value = 1; value <= 120; value++) {
        setCount(value);
        flush();
    }
    dispose();

    // the fanout names the fifth effect, whose run raised it, and the write behind it
    const codes = warned.mock.calls.map(([text]) => String(text).split(" ")[0]);
    expect({ faults: screen.faults(), codes }).toEqual({
        faults: [
            "HOT_SCOPE_FANOUT ([HOT_SCOPE_FANOUT] 5 scopes have gone hot (600 re-runs) within 1000ms, all driven by count) in () => count(), via count from 119 to 120 by external, at , scopes 120 runs of effect, reading count via count from 119 to 120 by external; 120 runs of effect, reading count via count from 119 to 120 by external; 120 runs of effect, reading count via count from 119 to 120 by external; 120 runs of effect, reading count via count from 119 to 120 by external; 120 runs of effect, reading count via count from 119 to 120 by external",
        ],
        codes: ["[HOT_SCOPE_RERUNS]", "[HOT_SCOPE_FANOUT]"],
    });
});

test("paste files built in the page's window", async () => {
    // listen for a paste on a field
    const container = document.createElement("div");
    container.innerHTML = `<input aria-label="Name" />`;
    document.body.append(container);
    onTestFinished(() => container.remove());
    using screen = new Screen(container, async () => {}, { sleep: async () => {} });
    const pasted: string[] = [];
    container.addEventListener("paste", (event) => {
        pasted.push(
            ...[...(event.clipboardData?.files ?? [])].map(({ name, type }) => `${name} ${type}`),
        );
    });

    // paste one image, which the page reads as its own file
    await screen.paste({ role: "textbox", name: "Name" }, [
        { name: "rocket.png", type: "image/png", base64: "AAAA" },
    ]);

    expect(pasted).toEqual(["rocket.png image/png"]);
});

test("settle a page that still loads only while it is cut from a home", async () => {
    // load a part of a page's header without an end
    const container = document.createElement("div");
    container.innerHTML = `<main data-slot="page"><header data-slot="page-header"><span data-slot="loading">Loading tags</span></header></main>`;
    document.body.append(container);
    onTestFinished(() => container.remove());
    let isCut = false;
    const clock = { sleep: async () => {} };
    using screen = new Screen(
        container,
        async () => {},
        clock,
        () => isCut,
    );

    // tell the place that loads, and leave it to load once cut
    await expect(screen.settle()).rejects.toThrow(
        new TypeError(
            'the page still loads after 5000 ms: [{"place":"page › page-header","text":"Loading tags"}]',
        ),
    );
    isCut = true;
    await screen.settle();
});
