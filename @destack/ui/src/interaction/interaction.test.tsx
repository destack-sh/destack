import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { createRoot, createSignal, flush } from "@destack/view";
import { render } from "@destack/view/test";
import { mergeProperties } from "../render/index.ts";
import {
    Hover,
    LongPress,
    type LongPressOptions,
    Move,
    type MoveEvent,
    type MoveOptions,
    Press,
    type PressOptions,
    SafePolygon,
    Sweep,
    Zoom,
    type ZoomEvent,
    Frame,
    FRAME_SIDES,
    type FrameBounds,
    type FrameSide,
} from "./index.ts";

/** The milliseconds a press holds before it turns long, by default. */
const LONG_PRESS_THRESHOLD = 500;

/** The width and height of every test element, placed at the viewport's origin. */
const EXTENT = 100;

/** A clock the test moves by hand, running its timers as it passes them. */
class ManualClock {
    /** The current time, in milliseconds. */
    #time = 0;
    /** The pending timers by handle. */
    readonly #timers = new Map<number, { readonly at: number; readonly handler: () => void }>();
    /** The next handle. */
    #next = 1;

    /** Run a function once some milliseconds pass. */
    setTimeout = (handler: () => void, delay = 0): number => {
        const handle = this.#next++;
        this.#timers.set(handle, { at: this.#time + delay, handler });

        return handle;
    };

    /** Stop a timer. */
    clearTimeout = (handle?: number): void => {
        if (handle !== undefined) {
            this.#timers.delete(handle);
        }
    };

    /** Move the time forward, running each timer it passes. */
    pass(milliseconds: number): void {
        this.#time += milliseconds;
        for (const [handle, timer] of this.#timers) {
            if (timer.at <= this.#time) {
                this.#timers.delete(handle);
                timer.handler();
            }
        }
        flush();
    }
}

/** Create a value in a root disposed after the test. */
function rooted<Value>(create: () => Value): Value {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return create();
    });
}

/** Render one element with handlers and give it fixed bounds at the origin. */
function drawElement(attributes: () => object): HTMLElement {
    // render the element with the attributes the unit hands out
    const { container } = render(() => <div tabindex={0} {...attributes()} />);
    const element = container.firstElementChild;
    if (!(element instanceof HTMLElement)) {
        throw new TypeError("the test element did not render");
    }

    // place it at the origin
    element.getBoundingClientRect = () => DOMRect.fromRect({ width: EXTENT, height: EXTENT });

    return element;
}

/** Send a pointer event to an element. */
function pointer(
    target: HTMLElement,
    type: string,
    x: number,
    y: number,
    options: PointerEventInit = {},
): void {
    target.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            pointerId: 1,
            pointerType: "mouse",
            width: 1,
            height: 1,
            ...options,
        }),
    );
    flush();
}

/** Send a key event to an element. */
function key(
    target: HTMLElement,
    type: string,
    name: string,
    options: KeyboardEventInit = {},
): void {
    target.dispatchEvent(
        new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name, ...options }),
    );
    flush();
}

/** Render a pressable element that records each handler it calls. */
function drawPress(options: PressOptions = {}): {
    readonly element: HTMLElement;
    readonly press: Press;
    readonly calls: string[];
} {
    // record each handler by name and the pointer that pressed
    const calls: string[] = [];
    const press = rooted(
        () =>
            new Press({
                onPressStart: (event) => calls.push(`start ${event.pointerType}`),
                onPressEnd: (event) => calls.push(`end ${event.pointerType}`),
                onPress: (event) => calls.push(`press ${event.pointerType}`),
                ...options,
            }),
    );
    const element = drawElement(() => press.attributes());

    return { element, press, calls };
}

test("press with a pointer", () => {
    // press, read the state, let go and let the browser click
    const { element, press, calls } = drawPress();
    pointer(element, "pointerdown", 10, 10);
    const pressed = [press.isPressed(), element.dataset["pressed"]];
    pointer(element, "pointerup", 10, 10);
    const released = [press.isPressed(), ...calls];
    pointer(element, "click", 10, 10);

    expect({ pressed, released, calls }).toEqual({
        pressed: [true, ""],
        released: [false, "start mouse", "end mouse"],
        calls: ["start mouse", "end mouse", "press mouse"],
    });
});

test("leave a press on an inner button to the button", () => {
    // press a row's button, then the row itself
    const calls: string[] = [];
    const press = rooted(() => new Press({ onPress: () => calls.push("row") }));
    const { container } = render(() => (
        <div {...press.attributes()}>
            <button type="button" onClick={() => calls.push("button")}>
                Status
            </button>
        </div>
    ));
    const row = container.firstElementChild;
    const button = container.querySelector("button");
    if (!(row instanceof HTMLElement) || button === null) {
        throw new TypeError("the test row did not render");
    }
    pointer(button, "pointerdown", 10, 10);
    pointer(button, "pointerup", 10, 10);
    button.click();
    pointer(row, "pointerdown", 10, 10);
    pointer(row, "pointerup", 10, 10);
    pointer(row, "click", 10, 10);

    expect(calls).toEqual(["button", "row"]);
});

test("leave and reenter a press", () => {
    // press, slide off, back on, off again, and let go off the element
    const { element, calls } = drawPress();
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 150, 10);
    pointer(element, "pointermove", 50, 10);
    pointer(element, "pointermove", 150, 10);
    pointer(element, "pointerup", 150, 10);

    expect(calls).toEqual(["start mouse", "end mouse", "start mouse", "end mouse"]);
});

test("count contact radius", () => {
    // touch just outside the edge within the finger's radius, then let the browser scroll
    const { element, calls } = drawPress();
    const finger = { pointerType: "touch", width: 40, height: 40 };
    pointer(element, "pointerdown", 10, 10, finger);
    pointer(element, "pointermove", 115, 10, finger);
    const isStillPressed = calls.length === 1;
    pointer(element, "pointercancel", 115, 10, finger);

    expect({ isStillPressed, calls }).toEqual({
        isStillPressed: true,
        calls: ["start touch", "end touch"],
    });
});

test("press by keyboard once", () => {
    // press Enter with a repeat, then Space
    const { element, calls } = drawPress();
    key(element, "keydown", "Enter");
    key(element, "keydown", "Enter", { repeat: true });
    key(element, "keyup", "Enter");
    key(element, "keydown", " ");
    key(element, "keyup", " ");

    expect(calls).toEqual([
        "start keyboard",
        "end keyboard",
        "press keyboard",
        "start keyboard",
        "end keyboard",
        "press keyboard",
    ]);
});

test("take a pointerless click", () => {
    const { element, calls } = drawPress();
    element.click();

    expect(calls).toEqual(["start virtual", "end virtual", "press virtual"]);
});

test("ignore disabled and other buttons", () => {
    // press with the right button, then disable and press with the left
    let isDisabled = false;
    const { element, calls } = drawPress({ isDisabled: () => isDisabled });
    pointer(element, "pointerdown", 10, 10, { button: 2 });
    pointer(element, "pointerup", 10, 10, { button: 2 });
    isDisabled = true;
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointerup", 10, 10);
    key(element, "keydown", "Enter");

    expect(calls).toEqual([]);
});

test("report pen presses", () => {
    const presses: unknown[] = [];
    const press = rooted(
        () =>
            new Press({
                onPress: (event) =>
                    presses.push([
                        event.pointerType,
                        event.x,
                        event.y,
                        event.shiftKey,
                        event.metaKey,
                    ]),
            }),
    );
    const element = drawElement(() => press.attributes());
    const pen = { pointerType: "pen", shiftKey: true };
    pointer(element, "pointerdown", 12, 34, pen);
    pointer(element, "pointerup", 12, 34, pen);
    pointer(element, "click", 12, 34, pen);

    expect(presses).toEqual([["pen", 12, 34, true, false]]);
});

test("ignore a second pointer", () => {
    // land a second finger during a press, and lift it first
    const { element, calls } = drawPress();
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, { ...finger, pointerId: 1 });
    pointer(element, "pointerdown", 20, 20, { ...finger, pointerId: 2 });
    pointer(element, "pointerup", 20, 20, { ...finger, pointerId: 2 });
    pointer(element, "pointerup", 10, 10, { ...finger, pointerId: 1 });
    pointer(element, "click", 10, 10, { ...finger, pointerId: 1 });

    expect(calls).toEqual(["start touch", "end touch", "press touch"]);
});

test("block text selection on touch", () => {
    // press with a mouse, then with a finger
    const { element } = drawPress();
    const root = document.documentElement.style;
    pointer(element, "pointerdown", 10, 10);
    const underMouse = root.getPropertyValue("user-select");
    pointer(element, "pointerup", 10, 10);
    pointer(element, "pointerdown", 10, 10, { pointerType: "touch" });
    const underFinger = root.getPropertyValue("user-select");
    pointer(element, "pointerup", 10, 10, { pointerType: "touch" });

    expect([underMouse, underFinger, root.getPropertyValue("user-select")]).toEqual([
        "",
        "none",
        "",
    ]);
});

test("follow keyboard links once", () => {
    // press Enter on a link and count the clicks that reach the page
    const calls: string[] = [];
    const press = rooted(
        () => new Press({ onPress: (event) => calls.push(`press ${event.pointerType}`) }),
    );
    const { container } = render(() => (
        <div onClick={() => calls.push("click")}>
            <a href="#top" {...press.attributes()}>
                Top
            </a>
        </div>
    ));
    const link = container.querySelector("a");
    if (link === null) {
        throw new TypeError("the test link did not render");
    }
    link.addEventListener("click", (event) => event.preventDefault());
    key(link, "keydown", "Enter");
    key(link, "keyup", "Enter");

    expect(calls).toEqual(["press keyboard"]);
});

test("hover without touch", () => {
    // move a mouse on and off, then tap
    const calls: string[] = [];
    const hover = rooted(
        () =>
            new Hover({
                onHoverStart: (event) => calls.push(`start ${event.pointerType}`),
                onHoverEnd: (event) => calls.push(`end ${event.pointerType}`),
            }),
    );
    const element = drawElement(() => hover.attributes());
    pointer(element, "pointerenter", 10, 10, { pointerType: "mouse" });
    const states = [hover.isHovered(), element.dataset["hovered"]];
    pointer(element, "pointerleave", 150, 10, { pointerType: "mouse" });
    const left = hover.isHovered();
    pointer(element, "pointerenter", 10, 10, { pointerType: "touch" });

    expect({ states, left, isTapHovered: hover.isHovered(), calls }).toEqual({
        states: [true, ""],
        left: false,
        isTapHovered: false,
        calls: ["start mouse", "end mouse"],
    });
});

/** Write a move's step as its name, kind, deltas and offsets. */
function describeStep(name: string, event: MoveEvent): string {
    return `${name} ${event.pointerType} ${event.deltaX},${event.deltaY} ${event.offsetX},${event.offsetY}`;
}

/** Render a movable element that records each step. */
function drawMove(options: Omit<MoveOptions, "onMoveStart" | "onMove" | "onMoveEnd"> = {}): {
    readonly element: HTMLElement;
    readonly move: Move;
    readonly steps: string[];
    readonly ends: MoveEvent[];
    readonly clock: ManualClock;
} {
    // record each step and end
    const steps: string[] = [];
    const ends: MoveEvent[] = [];
    const clock = new ManualClock();
    const move = rooted(
        () =>
            new Move(
                {
                    ...options,
                    onMoveStart: (event) => steps.push(describeStep("start", event)),
                    onMove: (event) => steps.push(describeStep("move", event)),
                    onMoveEnd: (event) => ends.push(event),
                },
                clock,
            ),
    );
    const element = drawElement(() => move.attributes());

    return { element, move, steps, ends, clock };
}

test("start moves past a threshold", () => {
    // press, wiggle within the distance, then travel and let go
    const { element, move, steps, ends } = drawMove({ distance: 5 });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 12, 11);
    const isMovingEarly = move.isMoving();
    pointer(element, "pointermove", 30, 10);
    pointer(element, "pointermove", 50, 10);
    const isMoving = move.isMoving();
    pointer(element, "pointerup", 50, 10);

    // the end repeats the last step, with its speed over the event times
    const [end] = ends;
    expect({
        isMovingEarly,
        isMoving,
        steps,
        end: end === undefined ? undefined : [end.offsetX, end.isCancelled, end.velocityX > 0],
        isMovingAfter: move.isMoving(),
    }).toEqual({
        isMovingEarly: false,
        isMoving: true,
        steps: ["start mouse 20,0 20,0", "move mouse 18,-1 20,0", "move mouse 20,0 40,0"],
        end: [40, false, true],
        isMovingAfter: false,
    });
});

test("swallow the release click", () => {
    // move, let go on an element that stops the release, then click it twice, a task apart
    const { element, ends, clock } = drawMove({ distance: 0 });
    const clicks: string[] = [];
    element.addEventListener("pointerup", (event) => event.stopPropagation());
    element.addEventListener("click", () => clicks.push("click"));
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 30, 10);
    pointer(element, "pointerup", 30, 10);
    pointer(element, "click", 30, 10);
    clock.pass(0);
    pointer(element, "click", 30, 10);

    expect({ ends: ends.length, clicks }).toEqual({ ends: 1, clicks: ["click"] });
});

test("end a lost move", () => {
    const { element, move, ends } = drawMove({ distance: 5 });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 30, 10);
    const isMoving = move.isMoving();
    pointer(element.ownerDocument.body, "pointerdown", 50, 10);

    expect({ isMoving, after: move.isMoving(), ends: ends.map((end) => end.isCancelled) }).toEqual({
        isMoving: true,
        after: false,
        ends: [true],
    });
});

test("keep clicks of unmoved presses", () => {
    // press and let go in place, then move and let the release's task pass without a click
    const { element, clock } = drawMove({ distance: 5 });
    const clicks: string[] = [];
    element.addEventListener("click", () => clicks.push("click"));
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointerup", 10, 10);
    pointer(element, "click", 10, 10);
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 40, 10);
    pointer(element, "pointerup", 40, 10);
    clock.pass(0);
    pointer(element, "click", 40, 10);

    expect(clicks).toEqual(["click", "click"]);
});

test("follow one axis", () => {
    // move diagonally, then let the browser take the pointer
    const { element, steps, ends } = drawMove({ orientation: "horizontal", distance: 0 });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 30, 40);
    pointer(element, "pointercancel", 30, 40);

    expect({
        steps,
        ends: ends.map((end) => [end.pointerType, end.clientX, end.clientY, end.isCancelled]),
    }).toEqual({
        steps: ["start mouse 20,0 20,0", "move mouse 20,0 20,0"],
        ends: [["mouse", 30, 40, true]],
    });
});

test("move by arrow keys", () => {
    // press the arrows across both axes, then with the arrows turned off
    const { element, steps, ends } = drawMove({ orientation: "horizontal" });
    key(element, "keydown", "ArrowDown");
    key(element, "keydown", "ArrowRight");
    key(element, "keydown", "ArrowLeft");
    const silent = drawMove({ keys: [] });
    key(silent.element, "keydown", "ArrowRight");

    expect({
        steps,
        ends: ends.map((end) => [end.pointerType, end.deltaX, end.clientX, end.clientY]),
        silent: silent.steps,
    }).toEqual({
        steps: [
            "start keyboard 1,0 1,0",
            "move keyboard 1,0 1,0",
            "start keyboard -1,0 -1,0",
            "move keyboard -1,0 -1,0",
        ],
        ends: [
            ["keyboard", 1, EXTENT / 2, EXTENT / 2],
            ["keyboard", -1, EXTENT / 2, EXTENT / 2],
        ],
        silent: [],
    });
});

test("cancel a press on move", () => {
    // press an element that also moves, travel past the distance and let go over it
    const calls: string[] = [];
    const clock = new ManualClock();
    const gestures = rooted(() => ({
        press: new Press({
            onPressEnd: (event) => calls.push(`end ${String(event.isCancelled)}`),
            onPress: () => calls.push("press"),
        }),
        move: new Move({ onMoveEnd: () => calls.push("moved") }, clock),
    }));
    const element = drawElement(() => ({
        ...gestures.press.attributes(),
        ...gestures.move.attributes(),
        onPointerDown: (event: PointerEvent) => {
            gestures.press.attributes().onPointerDown(event);
            gestures.move.attributes().onPointerDown(event);
        },
    }));
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 30, 10);
    pointer(element, "pointerup", 30, 10);

    expect(calls).toEqual(["end true", "moved"]);
});

test("move the inner element", () => {
    // press the inner element and travel past both distances
    const calls: string[] = [];
    const clock = new ManualClock();
    const moves = rooted(() => ({
        outer: new Move(
            {
                onMoveStart: () => calls.push("outer"),
                onMoveEnd: () => calls.push("outer end"),
            },
            clock,
        ),
        inner: new Move(
            { onMoveStart: () => calls.push("inner"), onMoveEnd: () => calls.push("inner end") },
            clock,
        ),
    }));
    const { container } = render(() => (
        <div {...moves.outer.attributes()}>
            <div {...moves.inner.attributes()} />
        </div>
    ));
    const inner = container.querySelector<HTMLElement>("div > div > div");
    if (inner === null) {
        throw new TypeError("the nested test elements did not render");
    }
    pointer(inner, "pointerdown", 10, 10);
    pointer(inner, "pointermove", 30, 10);
    pointer(inner, "pointerup", 30, 10);

    expect(calls).toEqual(["inner", "inner end"]);
});

test("press an element again after what moves it took the finger", () => {
    // press a cell in a row a finger lifts
    const calls: string[] = [];
    const clock = new ManualClock();
    const gestures = rooted(() => ({
        row: new Move({ delay: 500, onMoveEnd: () => calls.push("moved") }, clock),
        cell: new Press({
            onPressStart: (event) => event.continuePropagation(),
            onPress: () => calls.push("press"),
        }),
    }));
    const { container } = render(() => (
        <div {...gestures.row.attributes()}>
            <button type="button" {...gestures.cell.attributes()} />
        </div>
    ));
    const cell = present(container.querySelector("button"), "the cell");
    cell.getBoundingClientRect = () => DOMRect.fromRect({ width: EXTENT, height: EXTENT });

    // lift the row and let go, then tap the cell
    const finger = { pointerType: "touch" };
    pointer(cell, "pointerdown", 10, 10, finger);
    clock.pass(500);
    pointer(cell, "pointerup", 10, 10, finger);
    clock.pass(1);
    pointer(cell, "pointerdown", 10, 10, { ...finger, pointerId: 2 });
    pointer(cell, "pointerup", 10, 10, { ...finger, pointerId: 2 });
    pointer(cell, "click", 10, 10, finger);

    expect(calls).toEqual(["moved", "press"]);
});

test("cancel the press of a moved element whose pressed child is gone", () => {
    // press a child of an element that a finger also moves, and take the child away
    const calls: string[] = [];
    const clock = new ManualClock();
    const gestures = rooted(() => ({
        move: new Move({ delay: 500 }, clock),
        press: new Press({
            onPressEnd: ({ isCancelled }) => calls.push(`end ${String(isCancelled)}`),
        }),
    }));
    const element = drawElement(() =>
        mergeProperties(gestures.press.attributes(), gestures.move.attributes()),
    );
    const child = document.createElement("span");
    element.append(child);
    pointer(child, "pointerdown", 10, 10, { pointerType: "touch" });
    child.remove();
    clock.pass(500);

    expect(calls).toEqual(["end true"]);
});

test("start touch moves after a hold", () => {
    // drift before the delay, then hold still for it and move
    const { element, steps, ends, clock } = drawMove({ delay: 300 });
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, finger);
    pointer(element, "pointermove", 10, 40, finger);
    clock.pass(300);
    pointer(element, "pointerup", 10, 40, finger);
    pointer(element, "pointerdown", 10, 10, finger);
    pointer(element, "pointermove", 12, 10, finger);
    clock.pass(300);
    pointer(element, "pointermove", 12, 30, finger);
    pointer(element, "pointerup", 12, 30, finger);

    expect({ steps, ends: ends.map((end) => [end.offsetX, end.offsetY]) }).toEqual({
        steps: ["start touch 2,0 2,0", "move touch 0,20 2,20"],
        ends: [[2, 20]],
    });
});

test("zoom by pinch", () => {
    // scroll, pinch the trackpad, then spread two fingers apart
    const zooms: ZoomEvent[] = [];
    const phases: string[] = [];
    const zoom = rooted(
        () =>
            new Zoom({
                onZoomStart: (event) => phases.push(`start ${event.pointerType}`),
                onZoom: (event) => zooms.push(event),
                onZoomEnd: (event) => phases.push(`end ${event.pointerType}`),
            }),
    );
    const element = drawElement(() => zoom.attributes());
    element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 50, clientX: 20 }));
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 });

    // hold control at a point as a pinching trackpad does, which the test DOM's constructor drops
    Object.defineProperty(wheel, "ctrlKey", { value: true });
    Object.defineProperty(wheel, "clientX", { value: 20 });
    Object.defineProperty(wheel, "clientY", { value: 30 });
    element.dispatchEvent(wheel);
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 40, 50, { ...finger, pointerId: 1 });
    pointer(element, "pointerdown", 60, 50, { ...finger, pointerId: 2 });
    pointer(element, "pointermove", 70, 50, { ...finger, pointerId: 2 });
    const isZooming = zoom.isZooming();
    pointer(element, "pointerup", 70, 50, { ...finger, pointerId: 2 });

    // the trackpad zooms in by e, the fingers by their distance from 20 to 30 around their middle
    expect({
        isPagePinchKept: wheel.defaultPrevented,
        isZooming: [isZooming, zoom.isZooming()],
        phases,
        zooms: zooms.map((each) => [
            Number(each.scale.toFixed(3)),
            each.clientX,
            each.clientY,
            each.panX,
            each.panY,
        ]),
    }).toEqual({
        isPagePinchKept: true,
        isZooming: [true, false],
        phases: ["start mouse", "end mouse", "start touch", "end touch"],
        zooms: [
            [Number(Math.E.toFixed(3)), 20, 30, 0, 0],
            [1.5, 55, 50, 5, 0],
        ],
    });
});

test("report releases over the element", () => {
    // release without a press, then press and release
    const { element, calls } = drawPress({
        onPressUp: (event) => calls.push(`up ${event.pointerType}`),
    });
    pointer(element, "pointerup", 10, 10);
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointerup", 10, 10);
    pointer(element, "click", 10, 10);

    expect(calls).toEqual(["up mouse", "start mouse", "up mouse", "end mouse", "press mouse"]);
});

test("end a press on leave", () => {
    // leave, come back and release
    const { element, press, calls } = drawPress({ shouldCancelOnPointerExit: true });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 150, 10);
    pointer(element, "pointermove", 10, 10);
    const isPressedBack = press.isPressed();
    pointer(element, "pointerup", 10, 10);

    expect({ isPressedBack, calls }).toEqual({
        isPressedBack: false,
        calls: ["start mouse", "end mouse"],
    });
});

test("end a press on drag distance", () => {
    // press, move a few pixels within the element, and release over it
    const { element, calls } = drawPress({ shouldCancelOnMove: true });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointermove", 16, 10);
    pointer(element, "pointerup", 16, 10);

    expect(calls).toEqual(["start mouse", "end mouse"]);
});

test("stop or continue a press", () => {
    // press a stopping and a continuing element inside one that counts what reaches it
    const reached: string[] = [];
    const presses = rooted(() => ({
        stopping: new Press({}),
        continuing: new Press({
            onPressStart: (event) => event.continuePropagation(),
            onPressEnd: (event) => event.continuePropagation(),
            onPress: (event) => event.continuePropagation(),
        }),
    }));
    const { container } = render(() => (
        <div
            onPointerDown={(event) => reached.push(`down ${event.target.id}`)}
            onPointerUp={(event) => reached.push(`up ${event.target.id}`)}
            onClick={(event) => reached.push(`click ${event.target.id}`)}
        >
            <span id="stopping" {...presses.stopping.attributes()} />
            <span id="continuing" {...presses.continuing.attributes()} />
        </div>
    ));
    for (const element of container.querySelectorAll("span")) {
        element.getBoundingClientRect = () => DOMRect.fromRect({ width: EXTENT, height: EXTENT });
        pointer(element, "pointerdown", 10, 10);
        pointer(element, "pointerup", 10, 10);
        pointer(element, "click", 10, 10);
    }

    expect(reached).toEqual(["down continuing", "up continuing", "click continuing"]);
});

test("report pressed state", () => {
    // press and release, then press from outside
    const changes: boolean[] = [];
    let isOpen = false;
    const { element, press } = drawPress({
        onPressChange: (isPressed) => changes.push(isPressed),
        isPressed: () => isOpen,
    });
    pointer(element, "pointerdown", 10, 10);
    pointer(element, "pointerup", 10, 10);
    const released = press.isPressed();
    isOpen = true;

    expect({ changes, released, outside: press.isPressed() }).toEqual({
        changes: [true, false],
        released: false,
        outside: true,
    });
});

test("report the pressing key", () => {
    // press Space and release it on the element, then press Enter and release it elsewhere
    const keys: (string | undefined)[] = [];
    const { element, calls } = drawPress({ onPress: (event) => keys.push(event.key) });
    key(element, "keydown", " ");
    key(element, "keyup", " ");
    key(element, "keydown", "Enter");
    key(document.body, "keyup", "Enter");

    expect({ keys, calls }).toEqual({
        keys: [" "],
        calls: ["start keyboard", "end keyboard", "start keyboard", "end keyboard"],
    });
});

test("end key presses on command up", () => {
    const { element, press, calls } = drawPress();
    key(element, "keydown", "Enter", { metaKey: true });
    key(element, "keyup", "Meta");

    expect({ isPressed: press.isPressed(), calls }).toEqual({
        isPressed: false,
        calls: ["start keyboard", "end keyboard", "press keyboard"],
    });
});

test("press links checkboxes by key", () => {
    // press Space and Enter on each element
    const calls: string[] = [];
    const press = (name: string) =>
        rooted(() => new Press({ onPress: (event) => calls.push(`${name} ${event.key}`) }));
    const link = press("link");
    const buttonLink = press("button link");
    const checkbox = press("checkbox");
    const field = press("text");
    const { container } = render(() => (
        <>
            <a href="#top" {...link.attributes()} />
            <a href="#top" role="button" {...buttonLink.attributes()} />
            <input type="checkbox" {...checkbox.attributes()} />
            <input type="text" {...field.attributes()} />
        </>
    ));
    for (const element of container.querySelectorAll<HTMLElement>("a, input")) {
        element.addEventListener("click", (event) => event.preventDefault());
        for (const name of [" ", "Enter"]) {
            key(element, "keydown", name);
            key(element, "keyup", name);
        }
    }

    expect(calls).toEqual(["link Enter", "button link  ", "button link Enter", "checkbox  "]);
});

test("activate buttons once", () => {
    // press Enter on a button and count the clicks on it and on its parent
    const clicks: string[] = [];
    const press = rooted(() => new Press({ onPress: () => clicks.push("press") }));
    const { container } = render(() => (
        <div onClick={() => clicks.push("parent")}>
            <button type="button" {...press.attributes()} />
        </div>
    ));
    const button = container.querySelector("button");
    if (button === null) {
        throw new TypeError("the test button did not render");
    }
    button.addEventListener("click", () => clicks.push("button"));
    key(button, "keydown", "Enter");
    key(button, "keyup", "Enter");

    expect(clicks).toEqual(["press", "button"]);
});

test("keep focus when asked", () => {
    // press with a mouse, then disable and click
    let isDisabled = false;
    const { element } = drawPress({ preventFocusOnPress: true, isDisabled: () => isDisabled });
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    element.dispatchEvent(down);
    isDisabled = true;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    element.dispatchEvent(click);

    expect([down.defaultPrevented, click.defaultPrevented]).toEqual([true, true]);
});

test("block mouse text selection", () => {
    // press each element with a mouse and read its own style
    const stopping = drawPress();
    const allowing = drawPress({ allowTextSelectionOnPress: true });
    pointer(stopping.element, "pointerdown", 10, 10);
    pointer(allowing.element, "pointerdown", 10, 10, { pointerId: 2 });
    const pressed = [stopping.element, allowing.element].map((element) =>
        element.style.getPropertyValue("user-select"),
    );
    pointer(stopping.element, "pointerup", 10, 10);

    expect({ pressed, released: stopping.element.style.getPropertyValue("user-select") }).toEqual({
        pressed: ["none", ""],
        released: "",
    });
});

/** Render a long-pressable element that also presses, recording each handler it calls. */
function drawLongPress(options: LongPressOptions = {}): {
    readonly element: HTMLElement;
    readonly calls: string[];
    readonly clock: ManualClock;
} {
    // record the long press and the press on the same element
    const calls: string[] = [];
    const clock = new ManualClock();
    const gestures = rooted(() => ({
        long: new LongPress(
            {
                onLongPressStart: (event) => calls.push(`${event.type} ${event.pointerType}`),
                onLongPressEnd: (event) => calls.push(`${event.type} ${event.pointerType}`),
                onLongPress: (event) => calls.push(`${event.type} ${event.pointerType}`),
                ...options,
            },
            clock,
        ),
        press: new Press({ onPress: () => calls.push("press") }),
    }));
    const element = drawElement(() =>
        mergeProperties(gestures.long.attributes(), gestures.press.attributes()),
    );

    return { element, calls, clock };
}

test("long-press past a threshold", () => {
    // hold a finger past the threshold, then tap quickly
    const { element, calls, clock } = drawLongPress();
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, finger);
    clock.pass(LONG_PRESS_THRESHOLD);
    pointer(element, "pointerup", 10, 10, finger);
    pointer(element, "pointerdown", 10, 10, finger);
    clock.pass(LONG_PRESS_THRESHOLD - 1);
    pointer(element, "pointerup", 10, 10, finger);
    pointer(element, "click", 10, 10, finger);
    clock.pass(LONG_PRESS_THRESHOLD);

    expect(calls).toEqual([
        "longpressstart touch",
        "longpressend touch",
        "longpress touch",
        "longpressstart touch",
        "longpressend touch",
        "press",
    ]);
});

test("suppress long-press leftovers", () => {
    // hold a finger past the threshold, then let the browser send its menu and click
    const { element, clock } = drawLongPress();
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, finger);
    clock.pass(LONG_PRESS_THRESHOLD);
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    element.dispatchEvent(menu);
    pointer(element, "pointerup", 10, 10, finger);
    element.dispatchEvent(click);
    clock.pass(LONG_PRESS_THRESHOLD);
    const later = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    element.dispatchEvent(later);

    expect({
        prevented: [menu.defaultPrevented, click.defaultPrevented, later.defaultPrevented],
        isFocused: document.activeElement === element,
    }).toEqual({ prevented: [true, true, false], isFocused: true });
});

test("leave the menu to a gesture that takes the finger", () => {
    // take a finger that waits, then ask for a menu as it lets go
    const { element } = drawLongPress();
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, finger);
    pointer(element, "pointercancel", 10, 10, finger);
    pointer(element, "pointerup", 10, 10, finger);
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element.dispatchEvent(menu);

    expect(menu.defaultPrevented).toBe(false);
});

test("open the menu of a right click after a finger drifted", () => {
    // let a finger drift into scrolling, then press the right button
    const { element } = drawLongPress();
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, finger);
    pointer(element, "pointermove", 10, 40, finger);
    pointer(element, "pointercancel", 10, 40, finger);
    pointer(element, "pointerdown", 10, 10, { button: 2 });
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element.dispatchEvent(menu);

    expect(menu.defaultPrevented).toBe(false);
});

test("limit long-press to pointers", () => {
    // hold a key and a mouse on an element that long-presses by finger alone
    const { element, calls, clock } = drawLongPress({
        pointerType: "touch",
        accessibilityDescription: () => "Long press to open the menu",
    });
    key(element, "keydown", "Enter");
    clock.pass(LONG_PRESS_THRESHOLD);
    key(element, "keyup", "Enter");
    pointer(element, "pointerdown", 10, 10);
    clock.pass(LONG_PRESS_THRESHOLD);
    pointer(element, "pointerup", 10, 10);
    pointer(element, "click", 10, 10);
    const description = document.getElementById(element.getAttribute("aria-describedby") ?? "");

    expect({ calls, description: [description?.hidden, description?.textContent] }).toEqual({
        calls: ["press", "press"],
        description: [true, "Long press to open the menu"],
    });
});

test("report hover state", () => {
    // tap, let the emulated mouse enter right after, then enter with a real mouse later
    const changes: boolean[] = [];
    const hover = rooted(
        () => new Hover({ onHoverChange: (isHovered) => changes.push(isHovered) }),
    );
    const element = drawElement(() => hover.attributes());
    const at = (timeStamp: number, pointerType: string) => {
        const event = new PointerEvent("pointerenter", { pointerType });
        Object.defineProperty(event, "timeStamp", { value: timeStamp });
        Object.defineProperty(event, "currentTarget", { value: element });

        return event;
    };
    const handlers = hover.attributes();
    handlers.onPointerEnter(at(1000, "touch"));
    handlers.onPointerEnter(at(1010, "mouse"));
    const afterTap = [...changes];
    handlers.onPointerEnter(at(2000, "mouse"));

    expect({ afterTap, changes }).toEqual({ afterTap: [], changes: [true] });
});

test("end hover on leave or disable", () => {
    // hover, show the pointer elsewhere, hover again and disable
    const calls: string[] = [];
    const [isDisabled, setDisabled] = createSignal(false);
    const hover = rooted(
        () =>
            new Hover({
                onHoverStart: () => calls.push("start"),
                onHoverEnd: () => calls.push("end"),
                isDisabled,
            }),
    );
    const element = drawElement(() => hover.attributes());
    pointer(element, "pointerenter", 10, 10);
    pointer(document.body, "pointerover", 150, 10);
    pointer(element, "pointerenter", 10, 10);
    setDisabled(true);
    flush();

    expect({ calls, isHovered: hover.isHovered() }).toEqual({
        calls: ["start", "end", "start", "end"],
        isHovered: false,
    });
});

test("place a press", () => {
    // press an element away from the origin, then send a pointer without a size and its click
    const places: string[] = [];
    const { element, calls } = drawPress({
        onPress: (event) => places.push(`${event.pointerType} ${event.x},${event.y}`),
    });
    element.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 200, y: 300, width: EXTENT, height: EXTENT });
    pointer(element, "pointerdown", 210, 320);
    pointer(element, "pointerup", 210, 320);
    pointer(element, "click", 210, 320);
    pointer(element, "pointerdown", 0, 0, { width: 0, height: 0 });
    pointer(element, "pointerup", 0, 0, { width: 0, height: 0 });
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    expect({ places, calls, touchAction: element.style.touchAction }).toEqual({
        places: ["mouse 10,20", "virtual 50,50"],
        calls: ["start mouse", "end mouse", "start virtual", "end virtual"],
        touchAction: "pan-x pan-y pinch-zoom",
    });
});

test("sweep a span", () => {
    // sweep right then left by a span that keeps ten at the least, then cancel one with Escape
    const swept: string[] = [];
    const sweep = rooted(
        () =>
            new Sweep(
                {
                    at: (x) => Math.round(x),
                    span: (anchor, at) => ({
                        start: Math.min(anchor, at),
                        end: Math.max(anchor + 10, at),
                    }),
                    onSweep: (span) => swept.push(`${String(span.start)}-${String(span.end)}`),
                },
                new ManualClock(),
            ),
    );
    const element = drawElement(() => sweep.attributes());
    const during: (string | undefined)[] = [];
    for (const to of [70, 20]) {
        pointer(element, "pointerdown", 40, 50);
        pointer(element, "pointermove", to, 50);
        const span = sweep.span();
        during.push(span === undefined ? undefined : `${String(span.start)}-${String(span.end)}`);
        pointer(element, "pointerup", to, 50);
    }
    pointer(element, "pointerdown", 40, 50);
    pointer(element, "pointermove", 90, 50);
    key(element, "keydown", "Escape");
    const cancelled = sweep.span();
    pointer(element, "pointerup", 90, 50);

    // the leftward sweep still runs ten past its anchor, and the cancelled one hands on nothing
    expect({ during, swept, cancelled }).toEqual({
        during: ["40-70", "20-50"],
        swept: ["40-70", "20-50"],
        cancelled: undefined,
    });
});

test("sweep by touch after rest", () => {
    const swept: string[] = [];
    const clock = new ManualClock();
    const sweep = rooted(
        () =>
            new Sweep(
                {
                    at: (x) => Math.round(x),
                    onSweep: (span) => swept.push(`${String(span.start)}-${String(span.end)}`),
                },
                clock,
            ),
    );
    const element = drawElement(() => sweep.attributes());
    const finger = { pointerType: "touch" };

    // a finger that moves at once scrolls, and one that rested sweeps
    for (const rest of [0, 600]) {
        pointer(element, "pointerdown", 40, 50, finger);
        clock.pass(rest);
        pointer(element, "pointermove", 90, 50, finger);
        pointer(element, "pointerup", 90, 50, finger);
    }

    expect(swept).toEqual(["40-90"]);
});

/** Send a move of the pointer over an element at a point of the viewport. */
function moveOver(element: Element, x: number, y: number): void {
    element.dispatchEvent(
        new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }),
    );
}

test("hold back crossings to overlays", () => {
    // a trigger 100 wide, and a taller overlay 20 to the right of it
    const trigger = document.createElement("button");
    const overlay = document.createElement("div");
    const sibling = document.createElement("p");
    document.body.append(trigger, overlay, sibling);
    onTestFinished(() => {
        trigger.remove();
        overlay.remove();
        sibling.remove();
    });
    trigger.getBoundingClientRect = () => DOMRect.fromRect({ width: 100, height: 20 });
    overlay.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 120, y: 0, width: 100, height: 200 });
    let polygon: SafePolygon | undefined;
    render(() => {
        polygon = new SafePolygon();

        return null;
    });

    // leave the trigger's bottom at 80, then move through points and report what ran after each
    const walk = (applies: boolean, points: readonly (readonly [Element, number, number])[]) => {
        const ran: string[] = [];
        polygon?.enter(
            {
                type: "hoverend",
                pointerType: "mouse",
                target: trigger,
                x: 80,
                y: 20,
                shiftKey: false,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                isCancelled: false,
            },
            overlay,
        );
        polygon?.defer(
            () => applies,
            () => ran.push("sibling"),
        );

        return points.map(([element, x, y]) => {
            moveOver(element, x, y);

            return ran.length;
        });
    };

    expect({
        arrives: walk(true, [
            [sibling, 95, 60],
            [sibling, 110, 120],
            [overlay, 125, 150],
            [sibling, 60, 150],
        ]),
        turnsAway: walk(true, [
            [sibling, 95, 60],
            [sibling, 80, 80],
        ]),
        leaves: walk(false, [[sibling, 60, 80]]),
    }).toEqual({
        // nothing it crossed ran, even after it left the overlay again
        arrives: [0, 0, 0, 0],
        // what it crossed ran as it turned down, out of the way
        turnsAway: [0, 1],
        // what it left again ran not at all
        leaves: [0],
    });
});

test("leave two fingers to a pinch", () => {
    // land a second finger before the first moves, then a second after it
    const { element, move, steps } = drawMove({});
    const finger = { pointerType: "touch" };
    pointer(element, "pointerdown", 10, 10, { ...finger, pointerId: 1 });
    pointer(element, "pointerdown", 60, 10, { ...finger, pointerId: 2 });
    pointer(element, "pointermove", 40, 10, { ...finger, pointerId: 1 });
    const pinched = [move.isMoving(), steps.length];
    pointer(element, "pointerup", 40, 10, { ...finger, pointerId: 1 });
    pointer(element, "pointerdown", 10, 10, { ...finger, pointerId: 3 });
    pointer(element, "pointermove", 40, 10, { ...finger, pointerId: 3 });
    pointer(element, "pointerdown", 60, 10, { ...finger, pointerId: 4 });

    expect([pinched, move.isMoving()]).toEqual([[false, 0], true]);
});

/** Where the frame of these tests is, in a room five hundred pixels wide and four hundred high. */
const FRAME = { start: 100, top: 80, width: 200, height: 160 };

/** Drag a side of a frame, or its bar, and read where it goes. */
function dragFrame(
    side: FrameSide | "bar",
    x: number,
    y: number,
    direction: "ltr" | "rtl" = "ltr",
): FrameBounds {
    let bounds: FrameBounds = FRAME;
    const move = rooted(() => {
        const frame = new Frame(
            {
                bounds: () => bounds,
                room: () => ({ width: 500, height: 400 }),
                least: () => ({ width: 120, height: 100 }),
                onChange: (next) => (bounds = next),
                direction: () => direction,
            },
            new ManualClock(),
        );

        return side === "bar" ? frame.move() : frame.resize(side);
    });
    const element = drawElement(() => move.attributes());
    pointer(element, "pointerdown", 200, 200);
    pointer(element, "pointermove", 200 + x, 200 + y);
    pointer(element, "pointerup", 200 + x, 200 + y);

    return bounds;
}

test("resize by sides and corners", () => {
    const sized = FRAME_SIDES.map((side) => {
        const { start, top, width, height } = dragFrame(side, 20, 10);

        return [side, start, top, width, height];
    });

    expect(sized).toEqual([
        ["start", 120, 80, 180, 160],
        ["end", 100, 80, 220, 160],
        ["top", 100, 90, 200, 150],
        ["bottom", 100, 80, 200, 170],
        ["top-start", 120, 90, 180, 150],
        ["top-end", 100, 90, 220, 150],
        ["bottom-start", 120, 80, 180, 170],
        ["bottom-end", 100, 80, 220, 170],
    ]);
});

test("constrain resizing", () => {
    expect([
        dragFrame("bar", -400, 900),
        dragFrame("bar", 30, 0, "rtl"),
        dragFrame("end", -900, 0),
        dragFrame("top-start", 900, 900),
        dragFrame("bottom-end", 900, 900),
    ]).toEqual([
        { ...FRAME, start: 0, top: 240 },
        { ...FRAME, start: 70 },
        { ...FRAME, width: 120 },
        { start: 180, top: 140, width: 120, height: 100 },
        { ...FRAME, width: 400, height: 320 },
    ]);
});
