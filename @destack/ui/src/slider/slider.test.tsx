import { expect, test } from "@destack/test";
import { createSignal, Errored, flush } from "@destack/view";
import { Slider, SliderIndicator, SliderThumb, SliderTrack, SliderValue } from "./index.ts";
import { markup, render, wait } from "@destack/view/test";

/** Move a thumb of a container to a value as the person drags it. */
function drag(container: Element, index: number, value: number): void {
    const thumb = container.querySelectorAll("input")[index];
    if (thumb !== undefined) {
        thumb.value = String(value);
        thumb.dispatchEvent(new Event("input", { bubbles: true }));
    }
    flush();
}

/** Release a container's thumb, which commits its value as a browser does after a drag. */
function release(container: Element, index: number): void {
    const thumb = container.querySelectorAll("input")[index];
    thumb?.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
}

/** List the values of a container's thumbs, in order. */
function thumbs(container: Element): string[] {
    return [...container.querySelectorAll("input")].map((input) => input.value);
}

test("render range inputs per thumb", () => {
    const { container } = render(() => (
        <Slider min={0} max={100} step={5} defaultValue={[40]} aria-label="Volume" />
    ));
    expect(markup(container)).toBe(
        '<div data-slot="slider" role="group" data-orientation="horizontal" aria-label="Volume">' +
            '<div data-slot="slider-track" data-orientation="horizontal">' +
            '<div data-slot="slider-indicator" style="--x-insetInlineStart: 0%; --x-insetInlineEnd: calc(var(--destack-icon-base) / 2 + (100% - var(--destack-icon-base)) * 0.6);" data-orientation="horizontal"></div></div>' +
            '<input type="range" data-slot="slider-thumb" data-orientation="horizontal" min="0" max="100" step="5" aria-label="Volume" aria-orientation="horizontal"></div>',
    );
    expect(thumbs(container)).toEqual(["40"]);
});

test("place an empty range's thumb at its start", () => {
    const { container } = render(() => (
        <Slider min={1} max={1} defaultValue={[1]} aria-label="Zoom" />
    ));
    const range = container.querySelector("[data-slot=slider-indicator]")?.getAttribute("style");

    expect(range).toBe(
        "--x-insetInlineStart: 0%; --x-insetInlineEnd: calc(var(--destack-icon-base) / 2 + (100% - var(--destack-icon-base)) * 1);",
    );
});

/** Write how far from a side of the track a thumb's center sits, by its share of the track. */
function at(share: number): string {
    return `calc(var(--destack-icon-base) / 2 + (100% - var(--destack-icon-base)) * ${String(share)})`;
}

test("fill from zero where a range goes below it", () => {
    // render a value below zero, at zero and above it
    const spans = [-50, 0, 50].map((value) => {
        const { container } = render(() => (
            <Slider min={-100} max={100} defaultValue={[value]} aria-label="Contrast" />
        ));

        return container.querySelector("[data-slot=slider-indicator]")?.getAttribute("style");
    });
    expect(spans).toEqual([
        `--x-insetInlineStart: ${at(0.25)}; --x-insetInlineEnd: ${at(0.5)};`,
        `--x-insetInlineStart: ${at(0.5)}; --x-insetInlineEnd: ${at(0.5)};`,
        `--x-insetInlineStart: ${at(0.5)}; --x-insetInlineEnd: ${at(0.25)};`,
    ]);
});

test("compose a range", () => {
    const { container } = render(() => (
        <Slider defaultValue={[20, 70]} aria-label="Hours">
            <SliderTrack>
                <SliderIndicator />
            </SliderTrack>
            <SliderThumb />
            <SliderThumb />
        </Slider>
    ));
    drag(container, 1, 90);
    const range = container.querySelector("[data-slot=slider-indicator]")?.getAttribute("style");

    expect([thumbs(container), range]).toEqual([
        ["20", "90"],
        "--x-insetInlineStart: calc(var(--destack-icon-base) / 2 + (100% - var(--destack-icon-base)) * 0.2); --x-insetInlineEnd: calc(var(--destack-icon-base) / 2 + (100% - var(--destack-icon-base)) * 0.1);",
    ]);
});

test("report moves and settles", () => {
    const moved: (readonly number[])[] = [];
    const committed: (readonly number[])[] = [];
    const { container } = render(() => (
        <Slider
            min={12}
            max={24}
            defaultValue={[18]}
            aria-label="Font size"
            onValueChange={(value) => moved.push(value)}
            onValueCommitted={(value) => committed.push(value)}
        />
    ));
    drag(container, 0, 21);
    container.querySelector("input")?.dispatchEvent(new Event("change", { bubbles: true }));
    expect([moved, committed, thumbs(container)]).toEqual([[[21]], [[21]], ["21"]]);
});

test("stop crossing thumbs", () => {
    const { container } = render(() => (
        <Slider min={0} max={500} defaultValue={[100, 300]} aria-label="Price" />
    ));
    drag(container, 0, 400);
    const names = [...container.querySelectorAll("input")].map((input) =>
        input.getAttribute("aria-label"),
    );
    expect([thumbs(container), names]).toEqual([
        ["300", "300"],
        ["Minimum", "Maximum"],
    ]);
});

test("control a slider", async () => {
    // drag a slider whose owner takes nothing, then release it
    const { container } = render(() => <Slider value={[50]} aria-label="Volume" />);
    drag(container, 0, 80);
    const dragged = thumbs(container);
    release(container, 0);
    await wait(0);
    flush();

    // show the drag, then the owner's value once the gesture ends
    expect({ dragged, released: thumbs(container) }).toEqual({
        dragged: ["80"],
        released: ["50"],
    });
});

test("show a drag until the owner's write settles", async () => {
    // follow an owner that writes the committed value later
    const [value, setValue] = createSignal([50], { ownedWrite: true });
    const written = Promise.withResolvers<void>();
    const { container } = render(() => (
        <Slider
            value={value()}
            aria-label="Volume"
            onValueCommitted={async ([next]) => {
                await written.promise;
                setValue([next ?? 0]);
            }}
        />
    ));

    // drag and release, then let the write land
    drag(container, 0, 80);
    release(container, 0);
    await wait(0);
    flush();
    const pending = thumbs(container);
    written.resolve();
    await wait(0);
    flush();

    expect({ pending, written: thumbs(container) }).toEqual({
        pending: ["80"],
        written: ["80"],
    });
});

test("show a drag while the owner gives its value again", async () => {
    // follow an owner that writes the committed value later
    const [value, setValue] = createSignal([50]);
    const written = Promise.withResolvers<void>();
    const { container } = render(() => (
        <Slider value={value()} aria-label="Volume" onValueCommitted={() => written.promise} />
    ));

    // drag and release, then give the same value before the write lands
    drag(container, 0, 80);
    release(container, 0);
    await wait(0);
    setValue([50]);
    flush();
    const pending = thumbs(container);
    written.resolve();
    await wait(0);
    flush();

    expect({ pending, written: thumbs(container) }).toEqual({
        pending: ["80"],
        written: ["50"],
    });
});

test("refuse unmatched thumbs", () => {
    const { container } = render(() => (
        <Errored fallback={(error) => String(error())}>
            <Slider defaultValue={[20]} aria-label="Volume">
                <SliderThumb />
                <SliderThumb />
            </Slider>
        </Errored>
    ));

    expect(container.textContent).toBe("RangeError: a slider has no value for thumb '1'");
});

test("label a single thumb", () => {
    // one slider named by an attribute and one by its heading
    const { container } = render(() => (
        <>
            <Slider defaultValue={[40]} aria-label="Volume" />
            <h2 id="brightness">Brightness</h2>
            <Slider defaultValue={[60]} aria-labelledby="brightness" />
        </>
    ));

    expect(
        [...container.querySelectorAll("[data-slot=slider-thumb]")].map((thumb) => [
            thumb.getAttribute("aria-label"),
            thumb.getAttribute("aria-labelledby"),
        ]),
    ).toEqual([
        ["Volume", null],
        [null, "brightness"],
    ]);
});

/** Press a key on a container's thumb. */
function press(container: Element, index: number, key: string, shiftKey = false): void {
    const thumb = container.querySelectorAll("input")[index];
    thumb?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
    flush();
}

test("step and format values", () => {
    const committed: (readonly number[])[] = [];
    const { container } = render(() => (
        <Slider
            max={500}
            step={10}
            largeStep={5}
            minStepsBetweenValues={2}
            defaultValue={[100, 300]}
            format={{ style: "currency", currency: "EUR", maximumFractionDigits: 0 }}
            onValueCommitted={(values) => committed.push(values)}
        >
            <SliderValue />
            <SliderThumb />
            <SliderThumb />
        </Slider>
    ));
    press(container, 0, "PageUp");
    press(container, 0, "ArrowUp", true);
    press(container, 1, "PageDown");
    drag(container, 0, 400);

    expect([
        thumbs(container),
        committed,
        container.querySelector("output")?.textContent,
        container.querySelector("input")?.getAttribute("aria-valuetext"),
    ]).toEqual([
        ["230", "250"],
        [
            [150, 300],
            [200, 300],
            [200, 250],
        ],
        "€230 – €250",
        "€230",
    ]);
});

/** Send a pointer over a slider 120 wide, whose thumbs travel 100. */
function point(container: Element, type: string, x: number): void {
    const slider = container.querySelector<HTMLElement>("[data-slot=slider]");
    if (slider !== null) {
        slider.getBoundingClientRect = () => DOMRect.fromRect({ width: 120, height: 20 });
        slider.setPointerCapture = () => {};
        slider.dispatchEvent(
            new PointerEvent(type, { clientX: x, clientY: 10, pointerId: 1, bubbles: true }),
        );
    }
    flush();
}

test("drag the nearest thumb", () => {
    const committed: (readonly number[])[] = [];
    const { container } = render(() => (
        <Slider defaultValue={[20, 80]} onValueCommitted={(values) => committed.push(values)} />
    ));
    const places: string[][] = [];
    const step = (type: string, x: number) => {
        point(container, type, x);
        places.push(thumbs(container));
    };
    step("pointerdown", 40);
    step("pointermove", 60);
    step("pointerup", 60);
    step("pointerdown", 110);
    step("pointermove", 10);
    step("pointercancel", 10);

    expect([places, committed]).toEqual([
        [
            ["30", "80"],
            ["50", "80"],
            ["50", "80"],
            ["50", "100"],
            ["50", "50"],
            ["50", "80"],
        ],
        [[50, 80]],
    ]);
});

test("read a read-only slider", () => {
    const { container } = render(() => <Slider defaultValue={[20]} readOnly />);
    drag(container, 0, 60);
    press(container, 0, "PageUp");
    point(container, "pointerdown", 110);

    expect([
        thumbs(container),
        container.querySelector("input")?.getAttribute("aria-readonly"),
    ]).toEqual([["20"], "true"]);
});

test("step decimals exactly", () => {
    const { container } = render(() => <Slider max={1} step={0.1} defaultValue={[0.2]} />);
    press(container, 0, "PageUp");
    drag(container, 0, 0.3);

    expect(thumbs(container)).toEqual(["0.3"]);
});
