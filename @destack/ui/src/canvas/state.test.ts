import { expect, test } from "@destack/test";
import { createRoot } from "@destack/view";
import { type CanvasDraft, type CanvasForm, type CanvasShape, CanvasState } from "./state.ts";

/** The look every shape of these tests takes. */
const LOOK = { color: "gray", fill: "none", dash: "solid", stroke: "medium" } as const;

/** Build a shape at the top or in a parent. */
function shapeOf(id: string, parent: string | null, form: CanvasForm, x = 0): CanvasShape {
    return { id, parent, x, y: 0, rotation: 0, isLocked: false, style: LOOK, label: id, form };
}

/** Round a length or angle to thousandths, past the drift of turning by sines. */
function rounded(value: number): number {
    return Math.round(value * 1000) / 1000;
}

/** The box form the tests draw. */
const BOX: CanvasForm = { kind: "box", width: 40, height: 40, outline: "rectangle" };

/** Run a canvas over some shapes, recording what it tells its owner. */
function canvasOf(shapes: readonly CanvasShape[]) {
    const orders: [string, string | null][] = [];
    const drafts: CanvasDraft[] = [];
    const changes: CanvasShape[] = [];
    const canvas = createRoot(
        () =>
            new CanvasState({
                shapes,
                onShapeOrder: (id, after) => orders.push([id, after]),
                onShapeCreate: (draft) => {
                    drafts.push(draft);

                    return `copy-${String(drafts.length)}`;
                },
                onShapeChange: (shape) => changes.push(shape),
            }),
    );

    return { canvas, orders, drafts, changes };
}

test("arrange the selection forward, backward, and to either end among its siblings", () => {
    const shapes = ["a", "b", "c", "d"].map((id) => shapeOf(id, null, BOX));
    const moves = (order: "forward" | "backward" | "front" | "back", selected: string[]) => {
        const { canvas, orders } = canvasOf(shapes);
        canvas.select(selected);
        canvas.arrange(order);

        return orders;
    };

    // each move places a selected shape after its new sibling, first for null
    expect({
        forward: moves("forward", ["b"]),
        backward: moves("backward", ["c"]),
        front: moves("front", ["a", "b"]),
        back: moves("back", ["c", "d"]),
        lastForward: moves("forward", ["d"]),
        firstBack: moves("back", ["a"]),
    }).toEqual({
        forward: [["b", "c"]],
        backward: [["c", "a"]],
        front: [
            ["a", "d"],
            ["b", "a"],
        ],
        back: [
            ["c", null],
            ["d", "c"],
        ],
        lastForward: [],
        firstBack: [],
    });
});

test("duplicate a frame with its shapes, binding a copied arrow to the copies", () => {
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "box", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: "outside", anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        startHead: "none",
        endHead: "arrow",
    };
    const { canvas, drafts } = canvasOf([
        shapeOf("frame", null, { kind: "frame", width: 200, height: 200 }, 100),
        shapeOf("box", "frame", BOX, 10),
        shapeOf("line", "frame", arrow),
        shapeOf("outside", null, BOX, 400),
    ]);
    canvas.select(["frame"]);
    const copies = canvas.duplicate();

    // shift the frame's copy, keep the shapes inside where they stood, and rebind the inner end
    expect({
        copies,
        selection: canvas.selection(),
        drafts: drafts.map(({ label, parent, x, form }) => ({
            label,
            parent,
            x,
            ends: form.kind === "arrow" ? [form.start, form.end] : undefined,
        })),
    }).toEqual({
        copies: ["copy-1"],
        selection: ["copy-1"],
        drafts: [
            { label: "frame", parent: null, x: 108, ends: undefined },
            { label: "box", parent: "copy-1", x: 10, ends: undefined },
            {
                label: "line",
                parent: "copy-1",
                x: 0,
                ends: [
                    { kind: "bound", shape: "copy-2", anchor: { x: 0.5, y: 0.5 } },
                    { kind: "bound", shape: "outside", anchor: { x: 0.5, y: 0.5 } },
                ],
            },
        ],
    });
});

test("nudge the selection by a screen pixel, or ten, at the camera's zoom", () => {
    const { canvas, changes } = canvasOf([
        shapeOf("a", null, BOX),
        { ...shapeOf("locked", null, BOX), isLocked: true },
    ]);
    canvas.select(["a", "locked"]);
    canvas.nudge("right", "small");
    canvas.nudge("down", "large");

    // move the unlocked shape, each nudge settling at once
    expect(changes.map(({ id, x, y }) => ({ id, x, y }))).toEqual([
        { id: "a", x: 1, y: 0 },
        { id: "a", x: 0, y: 10 },
    ]);
});

test("settle drawn and moved shapes on whole canvas pixels", () => {
    const { canvas, drafts, changes } = canvasOf([shapeOf("a", null, BOX)]);

    // a box drawn at a fractional zoom
    const drawn = {
        kind: "box",
        width: 258.928_571,
        height: 90.625,
        outline: "rectangle",
    } as const;
    canvas.create({ ...shapeOf("new", null, drawn, 10.4), y: 20.6 });

    // a box moved by a fractional step
    canvas.change({ ...shapeOf("a", null, BOX, 3.5), y: -1.2 });

    // each reaches the owner rounded, its other fields unchanged
    expect(drafts.map(({ x, y, form }) => ({ x, y, form }))).toEqual([
        { x: 10, y: 21, form: { kind: "box", width: 259, height: 91, outline: "rectangle" } },
    ]);
    expect(changes.map(({ id, x, y }) => ({ id, x, y }))).toEqual([{ id: "a", x: 4, y: -1 }]);
});

test("snap a moved box to the edges and middles of another, showing the lines it meets", () => {
    const { canvas } = canvasOf([shapeOf("a", null, BOX)]);

    // move a box beside the other, then far from it
    const snap = canvas.snapper(new Set());
    const near = snap({ x: 46, y: 3, width: 40, height: 40 });
    const far = snap({ x: 200, y: 200, width: 40, height: 40 });

    // the near box meets the other's right edge and all its level lines, the far one nothing
    expect({ near, far }).toEqual({
        near: {
            by: { x: -6, y: -3 },
            guides: [
                { axis: "x", at: 40, from: 0, to: 40 },
                { axis: "y", at: 0, from: 0, to: 80 },
                { axis: "y", at: 20, from: 0, to: 80 },
                { axis: "y", at: 40, from: 0, to: 80 },
            ],
        },
        far: { by: { x: 0, y: 0 }, guides: [] },
    });
});

test("turn a shape around a point, its bounds around its turned corners", () => {
    const { canvas, changes } = canvasOf([shapeOf("a", null, BOX)]);

    // read the box turned an eighth, then turn it a quarter around the origin
    const bounds = canvas.bounds({ ...shapeOf("a", null, BOX), rotation: Math.PI / 4 });
    canvas.rotate([shapeOf("a", null, BOX)], { x: 0, y: 0 }, Math.PI / 2);
    canvas.commit();

    // the eighth spans the box's diagonal, and the quarter carries the box left of the origin
    const diagonal = 40 * Math.SQRT2;
    expect({
        bounds: { width: rounded(bounds.width), height: rounded(bounds.height) },
        changes: changes.map(({ x, y, rotation }) => ({ x, y, rotation: rounded(rotation) })),
    }).toEqual({
        bounds: { width: rounded(diagonal), height: rounded(diagonal) },
        changes: [{ x: -40, y: 0, rotation: rounded(Math.PI / 2) }],
    });
});

test("resize from a corner, keeping the ratio with Shift and the turned shape's far corner", () => {
    const wide: CanvasForm = { kind: "box", width: 40, height: 20, outline: "rectangle" };
    const resized = (rotation: number, point: { x: number; y: number }, isKept: boolean) => {
        const shape = { ...shapeOf("a", null, wide), rotation };
        const { canvas, changes } = canvasOf([shape]);
        canvas.resize(shape, canvas.box(shape), "bottom-right", point, isKept);
        canvas.commit();

        return changes.map(({ x, y, form }) => ({ x, y, form }));
    };

    // drag the corner of an upright box freely, then keeping its ratio, then of a box half turned
    expect({
        free: resized(0, { x: 100, y: 30 }, false),
        kept: resized(0, { x: 100, y: 30 }, true),
        turned: resized(Math.PI, { x: -10, y: -10 }, false),
    }).toEqual({
        free: [{ x: 0, y: 0, form: { ...wide, width: 100, height: 30 } }],
        kept: [{ x: 0, y: 0, form: { ...wide, width: 100, height: 50 } }],
        // the turned box keeps its far corner at (40, 20) and grows up and left
        turned: [{ x: -10, y: -10, form: { ...wide, width: 50, height: 30 } }],
    });
});
