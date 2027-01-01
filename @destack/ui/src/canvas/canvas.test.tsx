import { Submission } from "@destack/object/client";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    ActionRegistry,
    createMemo,
    createSignal,
    flush,
    For,
    type JSX,
    type ViewMount,
} from "@destack/view";
import { MountRoot, render, testMount } from "@destack/view/test";
import { duplicateItems, removeItems } from "../action/action.ts";
import {
    arrangeShapes,
    copyImage,
    copyLook,
    copyShapes,
    cutShapes,
    editShape,
    exportShapes,
    flipShapes,
    importShapes,
    lockShapes,
    nudgeShapes,
} from "./action.ts";
import { Canvas, CanvasFit, CanvasSelection, CanvasShapes, CanvasViewport } from "./canvas.tsx";
import { Ink, InkStroke } from "./ink.ts";
import {
    type CanvasChange,
    type CanvasEdit,
    type CanvasOptions,
    CanvasState,
    useCanvas,
} from "./state.ts";
import { CanvasForm, type CanvasShape } from "./shape.ts";

/** The turns an answer takes at most through the promises of a write. */
const TURNS = 10;

/** Let the pending answers arrive, flushing what each changes. */
async function settle(): Promise<void> {
    for (let turn = 0; turn < TURNS; turn += 1) {
        await Promise.resolve();
        flush();
    }
}

/** A box at the top of the canvas, at a left edge. */
function boxAt(x: number): CanvasShape {
    return {
        id: "box",
        parent: null,
        x,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: {
            color: "gray",
            background: "gray",
            fill: "none",
            dash: "solid",
            stroke: "medium",
            text: "medium",
            font: "sans",
            align: "center",
            verticalAlign: "middle",
            opacity: 1,
        },
        label: "box",
        form: { kind: "box", width: 40, height: 40, outline: "rectangle", radius: 8 },
    };
}

/** The milliseconds between two places a 125 Hz device reads. */
const SAMPLE_INTERVAL = 8;

test("wait for the shapes, then edit them", async () => {
    // give a canvas shapes that are still on their way
    const { promise, resolve } = Promise.withResolvers<readonly CanvasShape[]>();
    let canvas: CanvasState | undefined;
    render(() => {
        const shapes = createMemo(() => promise);
        canvas = new CanvasState({
            get shapes() {
                return shapes();
            },
            name: "Plan",
            newId: () => "box",
            onShapesChange: () => new Submission(Promise.resolve(), Promise.resolve()),
        });

        return null;
    });
    const state = present(canvas, "the canvas");
    const read = () => ({
        isLoading: state.isLoading(),
        isEditable: state.isEditable(),
        tools: state.tools().length,
        shapes: state.shapes().map(({ id }) => id),
    });

    // read it, pan far away, then read it again once they arrive
    state.measure({ x: 0, y: 0, width: 400, height: 400 });
    state.pan({ x: 5000, y: 0 });
    flush();
    const before = read();
    resolve([boxAt(0)]);
    await settle();
    state.place();
    flush();

    // expect the same tools throughout, and the box in the middle of the view
    const tools = before.tools;
    expect({ before, after: read(), camera: state.camera() }).toEqual({
        before: { isLoading: true, isEditable: false, tools, shapes: [] },
        after: { isLoading: false, isEditable: true, tools, shapes: ["box"] },
        camera: { x: 180, y: 180, zoom: 1 },
    });
});

/** Read the cameras of a canvas as its group arrives alone, then whole, then with a far box. */
function camerasOf(children: () => JSX.Element): readonly unknown[] {
    // start with the group alone, whose shapes are on their way
    const group: CanvasShape = { ...boxAt(0), id: "group", form: { kind: "group" } };
    const [read, setRead] = createSignal<Pick<CanvasOptions, "shapes" | "status">>({
        shapes: [group],
        status: "pending",
    });
    let canvas: CanvasState | undefined;
    render(() => (
        <Canvas shapes={read().shapes} status={read().status} name="Plan" newId={() => "box"}>
            <CanvasViewport />
            {children()}
            {(() => {
                canvas = useCanvas();

                return null;
            })()}
        </Canvas>
    ));
    const state = present(canvas, "the canvas");
    state.measure({ x: 0, y: 0, width: 400, height: 400 });
    flush();

    // give the rest, then a box far from it
    const alone = state.camera();
    const whole = [group, { ...boxAt(1000), parent: "group" }];
    setRead({ shapes: whole, status: "complete" });
    flush();
    const arrived = state.camera();
    setRead({ shapes: [...whole, { ...boxAt(2000), id: "far" }], status: "complete" });
    flush();

    return [alone, arrived, state.camera()];
}

test("mark the canvas busy until all shapes are here", () => {
    const [status, setStatus] = createSignal<CanvasOptions["status"]>("pending");
    const { container } = render(() => (
        <Canvas shapes={[boxAt(0)]} status={status()} name="Plan" newId={() => "box"} />
    ));
    const read = () => container.querySelector("[data-slot=canvas]")?.getAttribute("aria-busy");
    const partial = read();
    setStatus("complete");
    flush();

    expect({ partial, whole: read() }).toEqual({ partial: "true", whole: null });
});

test("fit the shapes until all are here", () => {
    const arrived = { x: -820, y: 180, zoom: 1 };
    expect(camerasOf(() => null)).toEqual([{ x: 200, y: 200, zoom: 1 }, arrived, arrived]);
});

test("fit the shapes at each change", () => {
    const [alone, arrived, grown] = camerasOf(() => <CanvasFit />);
    expect({ alone, arrived, grown }).toEqual({
        alone: { x: 200, y: 200, zoom: 1 },
        arrived: { x: -820, y: 180, zoom: 1 },
        grown: { x: 200 - 1520 * (320 / 1040), y: 200 - 20 * (320 / 1040), zoom: 320 / 1040 },
    });
});

test("open at the start view", () => {
    // open a canvas that starts at a far area
    let canvas: CanvasState | undefined;
    render(() => {
        canvas = new CanvasState({
            shapes: [boxAt(0)],
            start: { x: 1000, y: 0, width: 200, height: 100 },
            name: "Plan",
            newId: () => "box",
        });

        return null;
    });
    const state = present(canvas, "the canvas");
    const cameras = [400, 800].map((width) => {
        state.measure({ x: 0, y: 0, width, height: 400 });
        flush();
        state.place();
        flush();

        return state.camera();
    });

    // move, then resize again
    state.pan({ x: 10, y: 0 });
    state.measure({ x: 0, y: 0, width: 400, height: 400 });
    flush();
    expect({ cameras, moved: state.camera() }).toEqual({
        cameras: [
            { x: -2000, y: 100, zoom: 2 },
            { x: -4000, y: 0, zoom: 4 },
        ],
        moved: { x: -3990, y: 0, zoom: 4 },
    });
});

test("show a shape written again over its removal while the owner settles both", async () => {
    // answer each write as the test says, the owner's box staying at 0
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([boxAt(0)]);
    const answers: (() => void)[] = [];
    const writes: CanvasChange[] = [];
    let canvas: CanvasState | undefined;
    const { container } = render(() => {
        canvas = new CanvasState({
            get shapes() {
                return shapes();
            },
            name: "Plan",
            newId: () => "box",
            onShapesChange: (change) => {
                const { promise, resolve } = Promise.withResolvers<void>();
                writes.push(change);
                answers.push(resolve);

                return new Submission(promise, promise);
            },
        });

        return (
            <For each={canvas.shapes()}>{(shape) => <i>{`${shape.id} ${String(shape.x)}`}</i>}</For>
        );
    });
    const shown = [container.textContent];
    const state = present(canvas, "the canvas");

    // remove the box, then write it again before either write settles
    state.remove(["box"]);
    flush();
    shown.push(container.textContent);
    state.create(boxAt(10));
    flush();
    shown.push(container.textContent);

    // settle the removal, then the write
    present(answers[0], "the removal's answer")();
    await Promise.resolve();
    flush();
    shown.push(container.textContent);
    present(answers[1], "the write's answer")();
    await settle();
    shown.push(container.textContent);
    setShapes([boxAt(0)]);
    await settle();
    shown.push(container.textContent);

    // hide the box, show the written box until the owner's shapes arrive
    expect([shown, writes.map(({ added, removed }) => [added.map(({ x }) => x), removed])]).toEqual(
        [
            ["box 0", "", "box 10", "box 10", "box 10", "box 0"],
            [
                [[], ["box"]],
                [[10], []],
            ],
        ],
    );
});

test("take the selection's frame away with its shape", async () => {
    // keep the shapes as an owner that applies each change at once
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([boxAt(0)]);
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    const { container } = render(() => (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => "copy"}
            onShapesChange={({ removed }) => {
                setShapes((all) => all.filter(({ id }) => !removed.includes(id)));

                return new Submission(Promise.resolve(), Promise.resolve());
            }}
        >
            <CanvasViewport>
                <CanvasShapes />
                <CanvasSelection />
            </CanvasViewport>
            <Reader />
        </Canvas>
    ));
    const state = present(canvas, "the canvas");
    const handles = () => container.querySelectorAll("[data-handle=top-left]").length;

    // select the box, then remove it
    state.select(["box"]);
    flush();
    const before = handles();
    state.remove(["box"]);
    await settle();

    expect([before, handles(), state.selection()]).toEqual([1, 0, []]);
});

test("write a new note on while its owner's shapes catch up", async () => {
    // keep the shapes as an owner whose list follows a write later
    const changes: CanvasChange[] = [];
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([]);
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    const { container } = render(() => (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => "note"}
            onShapesChange={(change) => {
                changes.push(change);

                return new Submission(Promise.resolve(), new Promise<void>(() => {}));
            }}
        >
            <CanvasViewport>
                <CanvasShapes />
            </CanvasViewport>
            <Reader />
        </Canvas>
    ));
    const state = present(canvas, "the canvas");

    // draw a note and write into it once the write is predicted
    state.create({ ...state.draft("note", { x: 0, y: 0 }), id: "note" });
    flush();
    const editor = container.querySelector("textarea");
    await settle();
    const predicted = container.querySelector("textarea");

    // list the note, then write on and settle the text
    setShapes(present(changes[0], "the note's change").added);
    await settle();
    const listed = container.querySelector("textarea");
    state.change({ ...present(state.byId().get("note"), "the note"), label: "Hello" });
    await settle();

    // expect one editor throughout, and the text over the list's note
    expect([editor === null, predicted === editor, listed === editor]).toEqual([false, true, true]);
    expect(state.byId().get("note")?.label).toBe("Hello");
    expect(changes.map(({ added, updated }) => [added.length, updated.length])).toEqual([
        [1, 0],
        [0, 1],
    ]);
});

test("write on in a new text before the owner has it", async () => {
    // draw a text whose first write is still on the way
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    const pending = new Promise<void>(() => {});
    const { container } = render(() => (
        <Canvas
            shapes={[]}
            name="Plan"
            newId={() => "text"}
            onShapesChange={() => new Submission(pending, pending)}
        >
            <CanvasViewport>
                <CanvasShapes />
            </CanvasViewport>
            <Reader />
        </Canvas>
    ));
    const state = present(canvas, "the canvas");
    state.create({ ...boxAt(0), id: "text", label: "", form: { kind: "text", width: 40 } });
    await settle();

    // type two letters into the same editor
    const editor = present(container.querySelector("textarea"), "the text's editor");
    for (const label of ["a", "ab"]) {
        editor.value = label;
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
        await settle();
    }

    expect([editor.isConnected, state.shapes().map(({ label }) => label)]).toEqual([true, ["ab"]]);
});

test("write a label while the person types it", async () => {
    // keep the shapes as an owner that applies each change at once
    const text: CanvasShape = { ...boxAt(100), id: "text", form: { kind: "text", width: 40 } };
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([boxAt(0), text]);
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    const { container } = render(() => (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => "copy"}
            onShapesChange={({ updated, removed }) => {
                const edits = new Map(updated.map((edit) => [edit.id, edit]));
                setShapes((all) =>
                    all
                        .filter(({ id }) => !removed.includes(id))
                        .map((shape) => ({ ...shape, ...edits.get(shape.id) })),
                );

                return new Submission(Promise.resolve(), Promise.resolve());
            }}
        >
            <CanvasViewport>
                <CanvasShapes />
            </CanvasViewport>
            <Reader />
        </Canvas>
    ));
    const state = present(canvas, "the canvas");
    const labels = () => shapes().map(({ id, x, label }) => [id, x, label]);
    const type = async (label: string) => {
        const editor = present(container.querySelector("textarea"), "the label's editor");
        editor.value = label;
        editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
        await settle();

        return editor;
    };

    // type into the box, which another person moves meanwhile
    state.edit("box");
    flush();
    await type("Re");
    const typed = labels();
    setShapes((all) => all.map((shape) => (shape.id === "box" ? { ...shape, x: 50 } : shape)));
    await settle();
    await type("Release");
    const written = labels();

    // empty the text, then leave it
    state.edit("text");
    flush();
    const editor = await type("");
    const emptied = labels();
    editor.dispatchEvent(new FocusEvent("blur"));
    await settle();

    expect({ typed, written, emptied, left: labels() }).toEqual({
        typed: [
            ["box", 0, "Re"],
            ["text", 100, "box"],
        ],
        written: [
            ["box", 50, "Release"],
            ["text", 100, "box"],
        ],
        emptied: [
            ["box", 50, "Release"],
            ["text", 100, "box"],
        ],
        left: [["box", 50, "Release"]],
    });
});

test("change the edited fields of a shape others edit meanwhile", async () => {
    // keep the shapes as an owner that answers each write later
    const updates: (readonly CanvasEdit[])[] = [];
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([boxAt(0)]);
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    render(() => (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => "copy"}
            onShapesChange={({ updated }) => {
                updates.push(updated);

                return new Submission(Promise.resolve(), new Promise<void>(() => {}));
            }}
        >
            <Reader />
        </Canvas>
    ));
    const state = present(canvas, "the canvas");
    const box = () => present(state.byId().get("box"), "the box");
    const place = () => [box().x, box().y, box().label, box().style.color];
    const other = async (edit: Partial<CanvasShape>) => {
        setShapes((all) => all.map((shape) => ({ ...shape, ...edit })));
        await settle();
    };

    // label the box, which another person moves before the owner has the label
    state.change({ ...box(), label: "Release" });
    await other({ x: 50 });
    const labeled = place();

    // drag it down, while another person moves it across and labels it
    const from = box();
    state.begin(() => {});
    await other({ x: 70, label: "Launch" });
    state.move([from], { x: 0, y: 30 }, false);
    flush();
    const dragged = place();
    state.end();
    state.commit();

    // color it, and leave a drag back to its start unwritten
    state.select(["box"]);
    flush();
    state.restyle({ color: "red" });
    state.move([box()], { x: 0.2, y: 0 }, false);
    state.commit();
    await settle();

    expect({ labeled, dragged, left: place(), updates }).toEqual({
        labeled: [50, 0, "Release", "gray"],
        dragged: [70, 30, "Release", "gray"],
        left: [70, 30, "Release", "red"],
        updates: [
            [{ id: "box", label: "Release" }],
            [{ id: "box", y: 30 }],
            [{ id: "box", style: { ...boxAt(0).style, color: "red" } }],
        ],
    });
});

/** A pointer's place on the view, with the points a device read or a browser predicts. */
interface Touch {
    /** The pointer. */
    readonly pointerId: number;
    /** What it is. */
    readonly pointerType: "touch" | "pen";
    /** Its place on the view. */
    readonly at: readonly [number, number];
    /** The places since the last event, with this one. */
    readonly read?: readonly (readonly [number, number])[];
    /** The places the browser expects next. */
    readonly expected?: readonly (readonly [number, number])[];
}

/** Open a canvas with its writes, one box on it by default, and send it pointer events. */
function openCanvas(
    shapes: readonly CanvasShape[] = [boxAt(0)],
    mount: ViewMount = testMount(null),
) {
    // keep the canvas's state and its changes
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    const writes: CanvasChange[] = [];
    const { container } = render(() => (
        <MountRoot mount={mount}>
            <Canvas
                shapes={shapes}
                name="Plan"
                newId={() => "drawn"}
                onShapesChange={(change) => {
                    writes.push(change);

                    return new Submission(Promise.resolve(), Promise.resolve());
                }}
            >
                <CanvasViewport>
                    <CanvasShapes />
                    <CanvasSelection />
                </CanvasViewport>
                <Reader />
            </Canvas>
        </MountRoot>
    ));
    const view = present(container.querySelector("[data-slot=canvas-viewport]"), "the view");

    // send an event as a device does, with the places between two events, 8 ms apart
    let time = 0;
    const send = (
        type: string,
        { at, read = [], expected = [], ...pointer }: Touch,
        target: Element = view,
    ): void => {
        const eventAt = (
            [clientX, clientY]: readonly [number, number],
            timeStamp: number,
        ): PointerEvent => {
            const event = new PointerEvent(type, {
                ...pointer,
                clientX,
                clientY,
                pressure: 0.5,
                button: 0,
                bubbles: true,
                cancelable: true,
            });

            return Object.defineProperty(event, "timeStamp", { value: timeStamp });
        };
        const start = time;
        time += SAMPLE_INTERVAL * Math.max(1, read.length);
        const coalesced = read.map((each, index) =>
            eventAt(each, start + SAMPLE_INTERVAL * (index + 1)),
        );
        const predicted = expected.map((each, index) =>
            eventAt(each, time + SAMPLE_INTERVAL * (index + 1)),
        );
        const event = Object.assign(eventAt(at, time), {
            getCoalescedEvents: () => coalesced,
            getPredictedEvents: () => predicted,
        });
        target.dispatchEvent(event);
        flush();
    };

    return { container, state: present(canvas, "the canvas"), writes, send };
}

test.each([
    { name: "a drawn box", tool: "box", id: "drawn", target: "[data-slot=canvas-viewport]" },
    { name: "a drawn arrow", tool: "arrow", id: "drawn", target: "[data-slot=canvas-viewport]" },
    { name: "a moved box", tool: "select", id: "box", target: "[data-shape=box]" },
    { name: "a resized box", tool: "select", id: "box", target: "[data-handle=bottom-right]" },
] as const)("release $name where it was last shown", ({ tool, id, target }) => {
    // zoom to 156 %
    const { container, state, send } = openCanvas();
    state.zoomBy(1.56 / state.camera().zoom);
    state.select(["box"]);
    state.use(tool);
    flush();

    // drag by parts of a pixel
    const pressed = present(container.querySelector(target), "the target");
    const pointer = { pointerId: 1, pointerType: "pen" } as const;
    send("pointerdown", { ...pointer, at: [302.003, 252.015] }, pressed);
    send("pointermove", { ...pointer, at: [410.33, 341.77] });
    send("pointermove", { ...pointer, at: [585.987, 470.008] });
    const read = () => ({
        shape: state.byId().get(id),
        element: container.querySelector(`[data-shape=${id}]`),
    });
    const shown = read();
    send("pointerup", { ...pointer, at: [585.987, 470.008] });
    const released = read();

    expect(present(shown.shape, "the shape")).toEqual(released.shape);
    expect(present(shown.element, "the element")).toBe(released.element);
});

test("resize a box beside a photo that never loads", () => {
    // embed a file of a space that never opens
    const object = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "file",
        scope: "space-01996ab0-0000-7000-8000-000000000320",
        id: "file-01996ab0-0000-7000-8000-000000000002",
    });
    const form = CanvasForm.parse({ kind: "embed", width: 200, height: 100, object });
    const photo = { ...boxAt(200), id: "photo", label: "", form };
    const mount = { ...testMount(null), open: async () => await new Promise<never>(() => {}) };
    const { container, state, writes, send } = openCanvas([boxAt(0), photo], mount);

    // select both, then the box, and pull its corner by 20 pixels
    state.select(["box", "photo"]);
    flush();
    state.select(["box"]);
    flush();
    const { zoom } = state.camera();
    const pointer = { pointerId: 1, pointerType: "pen" } as const;
    const corner = present(container.querySelector("[data-handle=bottom-right]"), "the corner");
    send("pointerdown", { ...pointer, at: [100, 100] }, corner);
    send("pointermove", { ...pointer, at: [100 + 20 * zoom, 100 + 20 * zoom] });
    send("pointerup", { ...pointer, at: [100 + 20 * zoom, 100 + 20 * zoom] });

    expect(writes).toEqual([
        {
            added: [],
            updated: [{ id: "box", form: { ...boxAt(0).form, width: 60, height: 60 } }],
            moves: [],
            removed: [],
        },
    ]);
});

test("select an embed without a mounted view", () => {
    // draw the canvas alone, as a website does
    const object = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "file",
        scope: "space-01996ab0-0000-7000-8000-000000000320",
        id: "file-01996ab0-0000-7000-8000-000000000002",
    });
    const form = CanvasForm.parse({ kind: "embed", width: 200, height: 100, object });
    let canvas: CanvasState | undefined;
    const Reader = () => {
        canvas = useCanvas();

        return null;
    };
    render(() => (
        <Canvas
            shapes={[{ ...boxAt(0), id: "photo", label: "", form }]}
            name="Plan"
            newId={() => "drawn"}
        >
            <CanvasViewport>
                <CanvasShapes />
                <CanvasSelection />
            </CanvasViewport>
            <Reader />
        </Canvas>
    ));

    // select the embed
    const state = present(canvas, "the canvas");
    state.select(["photo"]);
    flush();
    expect(state.selection()).toEqual(["photo"]);
});

test("pan and zoom by two fingers, dropping what the first one drew", () => {
    // draw with one finger
    const { state, writes, send: sendTouch } = openCanvas();
    const send = (type: string, pointerId: number, x: number): void =>
        sendTouch(type, { pointerId, pointerType: "touch", at: [x, 100] });
    state.use("box");
    flush();
    send("pointerdown", 1, 100);
    send("pointermove", 1, 150);
    const drawn = state.shapes().length;

    // land a second finger, and spread them to twice their distance
    send("pointerdown", 2, 250);
    const dropped = state.shapes().length;
    const { zoom } = state.camera();
    send("pointermove", 2, 350);
    send("pointerup", 2, 350);
    send("pointerup", 1, 150);

    expect({ drawn, dropped, factor: state.camera().zoom / zoom, writes }).toEqual({
        drawn: 2,
        dropped: 1,
        factor: 2,
        writes: [],
    });
});

test("draw every point of a pen, without its palm or the expected points", () => {
    // rest the palm on the view, which starts to draw
    const { state, writes, send } = openCanvas();
    const pen = { pointerId: 1, pointerType: "pen" } as const;
    const palm = { pointerId: 2, pointerType: "touch" } as const;
    state.use("draw");
    flush();
    send("pointerdown", { ...palm, at: [300, 300] });
    send("pointermove", { ...palm, at: [320, 300] });

    // draw with the pen, the palm moving along
    send("pointerdown", { ...pen, at: [100, 100] });
    send("pointermove", {
        ...pen,
        at: [140, 100],
        read: [
            [120, 140],
            [140, 100],
        ],
        expected: [[160, 60]],
    });
    const shown = state.shapes().map(({ form }) => (form.kind === "stroke" ? form.points : []));
    send("pointermove", { ...palm, at: [340, 300] });
    send("pointerdown", { pointerId: 3, pointerType: "touch", at: [400, 300] });
    send("pointerup", { ...pen, at: [140, 100] });

    // show the line through both read points alone
    const line = new InkStroke(new Ink(2, "ink"), 1, { x: 0, y: 0, time: 8, pressure: 0.5 });
    line.move({ x: 20, y: 40, time: 16, pressure: 0.5 });
    line.move({ x: 40, y: 0, time: 24, pressure: 0.5 });
    const read = line.triples();
    expect(shown).toEqual([[], read]);

    // write the stroke as it showed
    expect(writes.map(({ added }) => added.map(({ form }) => form))).toEqual([
        [
            {
                kind: "stroke",
                points: read,
                isClosed: false,
                pen: "ink",
            },
        ],
    ]);
});

test("draw to where the pen came up", () => {
    // move once more as the pen comes up
    const { state, writes, send } = openCanvas();
    const pen = { pointerId: 1, pointerType: "pen" } as const;
    state.use("draw");
    flush();
    send("pointerdown", { ...pen, at: [100, 100] });
    send("pointermove", { ...pen, at: [140, 100] });
    send("pointerup", { ...pen, at: [160, 110] });

    // end at the release
    const ends = writes.flatMap(({ added }) =>
        added.map(({ form }) => (form.kind === "stroke" ? form.points.slice(-3) : [])),
    );
    expect(ends).toEqual([[60, 10, 0.5]]);
});

test("leave the camera at the first shape a person draws", () => {
    // start on an empty canvas in a view with a size
    const { state, writes, send } = openCanvas([]);
    const pen = { pointerId: 1, pointerType: "pen" } as const;
    state.measure({ x: 0, y: 0, width: 400, height: 400 });
    state.place();
    state.use("draw");
    flush();
    const before = state.camera();

    // draw a line in a corner
    send("pointerdown", { ...pen, at: [10, 10] });
    send("pointermove", { ...pen, at: [60, 30] });
    send("pointerup", { ...pen, at: [60, 30] });

    expect({
        camera: state.camera(),
        shapes: state.shapes().length,
        writes: writes.length,
    }).toEqual({
        camera: before,
        shapes: 1,
        writes: 1,
    });
});

test("pan by a finger once a pen draws", () => {
    // draw a line with a pen
    const { state, writes, send } = openCanvas();
    const pen = { pointerId: 1, pointerType: "pen" } as const;
    const finger = { pointerId: 2, pointerType: "touch" } as const;
    state.use("draw");
    flush();
    send("pointerdown", { ...pen, at: [100, 100] });
    send("pointermove", { ...pen, at: [140, 140] });
    send("pointerup", { ...pen, at: [140, 140] });

    // drag with a finger while the pen's tool is active
    state.use("draw");
    flush();
    const before = state.camera();
    send("pointerdown", { ...finger, at: [200, 200] });
    send("pointermove", { ...finger, at: [230, 210] });
    send("pointerup", { ...finger, at: [230, 210] });
    const { x, y } = state.camera();

    expect({ moved: [x - before.x, y - before.y], writes: writes.length }).toEqual({
        moved: [30, 10],
        writes: 1,
    });
});

test("refuse an import of other JSON", async () => {
    // choose another JSON file
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function choose(
        this: HTMLInputElement,
    ) {
        const files = [new File(['{"shapes": 1}'], "notes.json", { type: "application/json" })];
        Object.defineProperty(this, "files", { configurable: true, value: files });
        this.dispatchEvent(new Event("change"));
    });
    onTestFinished(() => click.mockRestore());

    // import it
    const actions = new ActionRegistry();
    const writes: CanvasChange[] = [];
    const { container } = render(
        () => (
            <Canvas
                shapes={[]}
                name="Plan"
                newId={() => "shape"}
                onShapesChange={(change) => {
                    writes.push(change);

                    return new Submission(Promise.resolve(), Promise.resolve());
                }}
            >
                <CanvasViewport />
            </Canvas>
        ),
        { actions },
    );
    const viewport = container.querySelector("[data-slot=canvas-viewport]");
    const failure = await actions.run(importShapes, viewport).catch(String);

    expect({ failure, writes }).toEqual({
        failure: "TypeError: file is invalid: not the JSON of a canvas",
        writes: [],
    });
});

/** The actions on a selection, with those that change it. */
const SELECTION_ACTIONS = {
    cutShapes,
    copyShapes,
    duplicateItems,
    editShape,
    copyLook,
    nudgeShapes,
    arrangeShapes,
    flipShapes,
    lockShapes,
    exportShapes,
    copyImage,
    removeItems,
};

test.each([
    {
        name: "every action on a shape a person may change",
        change: () => new Submission(Promise.resolve(), Promise.resolve()),
        runs: Object.keys(SELECTION_ACTIONS),
    },
    {
        name: "only what leaves a read only shape as it is",
        change: undefined,
        runs: ["copyShapes", "copyLook", "exportShapes", "copyImage"],
    },
])("run $name", ({ change, runs }) => {
    // select a box
    const actions = new ActionRegistry();
    const { container } = render(
        () => (
            <Canvas
                shapes={[boxAt(0)]}
                name="Plan"
                newId={() => "drawn"}
                selected={["box"]}
                onShapesChange={change}
            >
                <CanvasViewport />
            </Canvas>
        ),
        { actions },
    );
    const viewport = present(container.querySelector("[data-slot=canvas-viewport]"), "the view");

    // list the actions that run on it
    const running = Object.entries(SELECTION_ACTIONS).flatMap(([name, action]) =>
        actions.has(action, viewport) ? [name] : [],
    );
    expect(running).toEqual(runs);
});
