import { t } from "@destack/locale";
import { ObjectPermalink, ImageAdjustment, ImageCrop, Preset } from "@destack/object";
import { Submission } from "@destack/object/client";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { ObjectReference } from "@destack/sync";
import { createRoot, createSignal, flush } from "@destack/view";
import { Outline } from "./outline.ts";
import {
    CanvasChange,
    type CanvasDraft,
    type CanvasEdit,
    type CanvasHandle,
    type CanvasOptions,
    CanvasState,
} from "./state.ts";
import { type CanvasBox, type CanvasEnd, CanvasForm, type CanvasShape } from "./shape.ts";

/** A shell that reads the objects of permalinks. */
const SHELL = {
    object: (address: string) => ObjectPermalink.from(URL.parse(address)?.pathname ?? ""),
};

/** The look every shape of these tests takes. */
const LOOK = {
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
} as const;

/** Build a shape at the top or in a parent. */
function shapeOf(id: string, parent: string | null, form: CanvasForm, x = 0): CanvasShape {
    return { id, parent, x, y: 0, rotation: 0, isLocked: false, style: LOOK, label: id, form };
}

/** Reference a file by the last digit of its identifier. */
function fileOf(digit: string): ObjectReference {
    return ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "file",
        scope: "space-01996ab0-0000-7000-8000-000000000320",
        id: `file-01996ab0-0000-7000-8000-00000000000${digit}`,
    });
}

/** Round a length or angle to thousandths, past the drift of turning by sines. */
function rounded(value: number): number {
    return Math.round(value * 1000) / 1000;
}

/** Round a point to the precision the tests compare. */
function pointOf({ x, y }: { readonly x: number; readonly y: number }): number[] {
    return [rounded(x), rounded(y)];
}

/** The microtask turns in which a settled write reaches the canvas. */
const TURNS = 20;

/** Let the promises at hand settle. */
async function settle(): Promise<void> {
    for (let turn = 0; turn < TURNS; turn += 1) {
        await Promise.resolve();
        flush();
    }
}

/** The box form the tests draw. */
const BOX: CanvasForm = { kind: "box", width: 40, height: 40, outline: "rectangle", radius: 8 };

/** An elbow from the shape "left" to another shape, both bound at their middles. */
function elbowTo(end: string): CanvasForm {
    return {
        kind: "arrow",
        start: { kind: "bound", shape: "left", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: end, anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        route: "elbow",
        startHead: "none",
        endHead: "arrow",
    };
}

/** Flush after each call to a canvas, as the event loop does between a person's events. */
function flushed(canvas: CanvasState): CanvasState {
    return new Proxy(canvas, {
        get(target, key) {
            // call a method on the canvas itself, then flush
            const value: unknown = Reflect.get(target, key, target);
            if (typeof value !== "function") {
                return value;
            }

            return (...parameters: unknown[]) => {
                const result: unknown = Reflect.apply(value, target, parameters);
                flush();

                return result;
            };
        },
    });
}

/** Run a canvas over some shapes, recording each change it tells its owner, and its parts. */
function canvasOf(
    shapes: readonly CanvasShape[],
    options?: Pick<CanvasOptions, "images" | "isFixed" | "tools">,
) {
    const writes: CanvasChange[] = [];
    const orders: [string, string | null][] = [];
    const drafts: CanvasDraft[] = [];
    const changes: CanvasEdit[] = [];
    const deletes: (readonly string[])[] = [];
    const identifiers = [1, 2, 3, 4, 5, 6, 7, 8].map((count) => `copy-${String(count)}`);
    const canvas = createRoot(
        () =>
            new CanvasState({
                ...options,
                shapes,
                name: "Plan",
                newId: () => present(identifiers.shift(), "a new shape identifier"),
                onShapesChange: (change) => {
                    // record the change, and each of its parts
                    writes.push(change);
                    orders.push(
                        ...change.moves.map(({ id, after }): [string, string | null] => [
                            id,
                            after,
                        ]),
                    );
                    drafts.push(...change.added.map(({ id: _id, ...draft }) => draft));
                    changes.push(...change.updated);
                    if (change.removed.length > 0) {
                        deletes.push(change.removed);
                    }

                    return new Submission(Promise.resolve(), Promise.resolve());
                },
            }),
    );

    return { canvas: flushed(canvas), writes, orders, drafts, changes, deletes };
}

/** Lock shapes once selected, answering each change's lock. */
function lockedOf(shapes: readonly CanvasShape[]) {
    // select them all and lock
    const { canvas, changes } = canvasOf(shapes);
    canvas.select(shapes.map(({ id }) => id));
    canvas.lock();

    return changes.map(({ id, isLocked }) => [id, isLocked]);
}

/** Act on shapes once selected, answering each change's left edge. */
function movedOf(shapes: readonly CanvasShape[], act: (canvas: CanvasState) => void) {
    // select them all and act
    const { canvas, changes } = canvasOf(shapes);
    canvas.select(shapes.map(({ id }) => id));
    act(canvas);

    return changes.map(({ id, x }) => [id, x]);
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

test("select a shape only while it is there", () => {
    // select two boxes, then take one away and bring it back
    const told: (readonly string[])[] = [];
    const both = [shapeOf("one", null, BOX), shapeOf("two", null, BOX)];
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>(both, { ownedWrite: true });
    const canvas = createRoot(
        () =>
            new CanvasState({
                get shapes() {
                    return shapes();
                },
                name: "Plan",
                newId: () => "copy",
                onShapeSelect: (selected) => void told.push(selected),
            }),
    );
    flush();
    canvas.select(["one", "two"]);
    flush();
    setShapes(both.slice(0, 1));
    flush();
    setShapes(both);
    flush();

    expect(told).toEqual([["one", "two"], ["one"]]);
});

test("leave the selection to an owner that selects", () => {
    // draw a box under an owner that selects, whose home has yet to answer
    const reported: (readonly string[])[] = [];
    const [selected, setSelected] = createSignal<readonly string[]>([], { ownedWrite: true });
    const canvas = createRoot(
        () =>
            new CanvasState({
                shapes: [],
                name: "Plan",
                newId: () => "new",
                onShapesChange: () => new Submission(new Promise(() => {}), new Promise(() => {})),
                get selected() {
                    return selected();
                },
                onShapeSelect: (next) => {
                    reported.push(next);
                    setSelected(next);
                },
            }),
    );
    flush();
    canvas.create({ ...canvas.draft("box", { x: 0, y: 0 }), id: "new" });
    flush();
    const drawn = canvas.selection();

    // clear the selection from the owner
    setSelected([]);
    flush();

    expect({ drawn, cleared: canvas.selection(), reported }).toEqual({
        drawn: ["new"],
        cleared: [],
        reported: [["new"]],
    });
});

test("show a new shape until the owner has it", async () => {
    // draw a text that the owner stores and its home confirms before the owner's shapes change
    const text: CanvasForm = { kind: "text", width: 200 };
    const drawn = { ...shapeOf("new", null, text), label: "" };
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([], { ownedWrite: true });
    const canvas = createRoot(
        () =>
            new CanvasState({
                get shapes() {
                    return shapes();
                },
                name: "Plan",
                newId: () => "new",
                onShapesChange: () => new Submission(Promise.resolve(), Promise.resolve()),
            }),
    );
    flush();
    canvas.create(drawn);
    await settle();
    const confirmed = canvas.shapes();
    setShapes([drawn]);
    flush();
    await settle();

    // expect the text in both, and still under edit
    expect({ confirmed, stored: canvas.shapes(), editing: canvas.editing() }).toEqual({
        confirmed: [drawn],
        stored: [drawn],
        editing: "new",
    });
});

test("show a new shape while the owner stores an earlier one", async () => {
    // draw two texts that the home confirms before the owner has the first
    const text: CanvasForm = { kind: "text", width: 200 };
    const first = { ...shapeOf("first", null, text), label: "a" };
    const second = { ...shapeOf("second", null, text), label: "b" };
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([], { ownedWrite: true });
    const canvas = createRoot(
        () =>
            new CanvasState({
                get shapes() {
                    return shapes();
                },
                name: "Plan",
                newId: () => "new",
                onShapesChange: () => new Submission(Promise.resolve(), Promise.resolve()),
            }),
    );
    flush();
    canvas.create(first);
    canvas.create(second);
    await settle();

    // store the first, then both
    setShapes([first]);
    await settle();
    const partial = canvas.shapes();
    setShapes([first, second]);
    await settle();

    // expect both throughout, with the second under edit
    expect({ partial, stored: canvas.shapes(), editing: canvas.editing() }).toEqual({
        partial: [first, second],
        stored: [first, second],
        editing: "second",
    });
});

test("draft a dragged box from its first pixels", () => {
    const { canvas } = canvasOf([]);
    const sides = [2, 9, 40].map((side) => {
        const { x, y, form } = canvas.draft("box", { x: 10, y: 20, width: side, height: side });

        return { x, y, side: form.kind === "box" ? [form.width, form.height] : undefined };
    });

    expect(sides).toEqual([
        { x: 10, y: 20, side: [8, 8] },
        { x: 10, y: 20, side: [9, 9] },
        { x: 10, y: 20, side: [40, 40] },
    ]);
});

test("duplicate an embed with the whole reference of its object", () => {
    // embed a task and copy it
    const object = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "task",
        scope: "space-01996ab0-0000-7000-8000-000000000320",
        id: "task-01996ab0-0000-7000-8000-000000000002",
    });
    const embed: CanvasForm = {
        kind: "embed",
        width: 240,
        height: 80,
        object,
        radius: 8,
        crop: ImageCrop.whole,
        isMirrored: false,
        ...ImageAdjustment.none,
    };
    const { canvas, drafts } = canvasOf([shapeOf("card", null, embed)]);
    canvas.select(["card"]);
    canvas.duplicate();

    // the copy embeds the same object
    expect(drafts.map(({ form }) => form)).toEqual([embed]);
});

test("embed a few objects in a row, and more in rows", () => {
    // embed three cards around a point, then four
    const card = { object: fileOf("2"), width: 240, height: 56 };
    const placed = [3, 4].map((count) => {
        const { canvas, drafts } = canvasOf([]);
        canvas.embed(
            Array.from({ length: count }, () => card),
            { x: 0, y: 0 },
        );

        return drafts.map(({ x, y }) => ({ x, y }));
    });

    expect(placed).toEqual([
        [
            { x: -384, y: -28 },
            { x: -120, y: -28 },
            { x: 144, y: -28 },
        ],
        [
            { x: -252, y: -68 },
            { x: 12, y: -68 },
            { x: -252, y: 12 },
            { x: 12, y: 12 },
        ],
    ]);
});

test("size a picture by its ratio and its pixels", () => {
    // embed a picture that shows its right half, at a height rounded to a pixel, beside a card
    const object = fileOf("2");
    const card = CanvasForm.parse({ kind: "embed", width: 200, height: 100, object });
    const crop = { x: 0.5, y: 0, width: 0.5, height: 1 };
    const picture = { ...card, height: 99, crop };
    const shapes = [shapeOf("picture", null, picture), shapeOf("card", null, card)];
    const { canvas, changes } = canvasOf(shapes, {
        images: new Map([["picture", { width: 800, height: 200, source: "/dusk.png" }]]),
    });

    // read whether a drag keeps the ratio, without Shift and with it
    const ratios = shapes.map((shape) =>
        [false, true].map((isShifted) => canvas.isProportional([shape], isShifted)),
    );

    // give both images their size in pixels
    canvas.select(["picture", "card"]);
    flush();
    canvas.resetPictureSize();

    expect({ ratios, changes }).toEqual({
        ratios: [
            [true, false],
            [false, true],
        ],
        changes: [
            { id: "picture", x: -100, y: -50, form: { ...picture, width: 400, height: 200 } },
        ],
    });
});

test("write a crop once it is finished, and drop one that is not", () => {
    // embed a picture at half its size
    const object = fileOf("2");
    const picture = CanvasForm.parse({ kind: "embed", width: 200, height: 100, object });
    const { canvas, writes, changes } = canvasOf([shapeOf("picture", null, picture)], {
        images: new Map([["picture", { width: 400, height: 200, source: "/dusk.png" }]]),
    });
    const cropped = () => present(canvas.editingPicture(), "the picture under edit");
    const start = () => {
        canvas.select(["picture"]);
        flush();
        canvas.edit("picture");
        flush();
    };

    // cut two sides, one after the other, and finish by leaving it
    start();
    canvas.crop(cropped(), "right", { x: 150, y: 0 });
    flush();
    canvas.crop(cropped(), "left", { x: 50, y: 0 });
    flush();
    const before = writes.length;
    canvas.select([]);
    flush();

    // cut a side, and go back
    start();
    canvas.crop(cropped(), "top", { x: 0, y: 50 });
    flush();
    canvas.revert();
    canvas.edit(undefined);
    flush();

    expect({ before, count: writes.length, changes }).toEqual({
        before: 0,
        count: 1,
        changes: [
            {
                id: "picture",
                x: 50,
                form: {
                    ...picture,
                    width: 100,
                    height: 100,
                    crop: { x: 0.25, y: 0, width: 0.5, height: 1 },
                },
            },
        ],
    });
});

test("leave a locked picture whole on a double click", () => {
    // embed a picture that is locked
    const object = fileOf("2");
    const picture = CanvasForm.parse({ kind: "embed", width: 200, height: 100, object });
    const { canvas } = canvasOf([{ ...shapeOf("picture", null, picture), isLocked: true }], {
        images: new Map([["picture", { width: 400, height: 200, source: "/dusk.png" }]]),
    });
    canvas.enter("picture");

    expect(canvas.editing()).toBeUndefined();
});

test("replace a picture in its place", () => {
    // embed the right half of a picture, moved, turned and rounded
    const crop = { x: 0.5, y: 0, width: 0.5, height: 1 };
    const form = CanvasForm.parse({
        kind: "embed",
        width: 200,
        height: 100,
        radius: 40,
        crop,
        object: fileOf("2"),
    });
    const { canvas, changes } = canvasOf([{ ...shapeOf("picture", null, form), rotation: 1 }]);
    canvas.replace("picture", fileOf("3"));

    expect(changes).toEqual([
        { id: "picture", form: { ...form, crop: ImageCrop.whole, object: fileOf("3") } },
    ]);
});

test("find the handle of a turned box", () => {
    // press the end corner of a box turned a quarter
    const { canvas } = canvasOf([]);
    const box = { x: 0, y: 0, width: 200, height: 100 };
    const offset = canvas.handleOffset(box, "bottom-right", { x: 50, y: 150 }, Math.PI / 2);

    expect([Math.round(offset.x), Math.round(offset.y)]).toEqual([0, 0]);
});

test("flip a picture left to right and top to bottom", () => {
    // flip a turned picture both ways, beside one that was stored without the newer fields
    const object = fileOf("2");
    const picture = CanvasForm.parse({ kind: "embed", width: 240, height: 80, object });
    const { canvas, changes } = canvasOf([{ ...shapeOf("picture", null, picture), rotation: 1 }], {
        images: new Map([["picture", { width: 480, height: 160, source: "/dusk.png" }]]),
    });
    canvas.select(["picture"]);
    canvas.flip("horizontal");
    canvas.flip("vertical");

    expect({ picture, changes }).toEqual({
        picture: {
            kind: "embed",
            width: 240,
            height: 80,
            object,
            radius: 8,
            crop: { x: 0, y: 0, width: 1, height: 1 },
            isMirrored: false,
            ...ImageAdjustment.none,
        },
        changes: [
            { id: "picture", form: { ...picture, isMirrored: true }, rotation: -1 },
            { id: "picture", form: { ...picture, isMirrored: false }, rotation: Math.PI + 1 },
        ],
    });
});

test("duplicate a frame with its shapes, binding a copied arrow to the copies", () => {
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "box", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: "outside", anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        route: "arc",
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

    // move the unlocked shape, each nudge from where the one before shows it
    expect(changes).toEqual([
        { id: "a", x: 1 },
        { id: "a", y: 10 },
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
        radius: 8,
    } as const;
    canvas.create({ ...shapeOf("new", null, drawn, 10.4), y: 20.6 });

    // a box moved by a fractional step
    canvas.change({ ...shapeOf("a", null, BOX, 3.5), y: -1.2 });

    // each reaches the owner rounded, its other fields unchanged
    expect(drafts.map(({ x, y, form }) => ({ x, y, form }))).toEqual([
        {
            x: 10,
            y: 21,
            form: { kind: "box", width: 259, height: 90, outline: "rectangle", radius: 8 },
        },
    ]);
    expect(changes).toEqual([{ id: "a", x: 4, y: -1 }]);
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
        changes: changes.map(({ rotation = 0, ...edit }) => ({
            ...edit,
            rotation: rounded(rotation),
        })),
    }).toEqual({
        bounds: { width: rounded(diagonal), height: rounded(diagonal) },
        changes: [{ id: "a", x: -40, rotation: rounded(Math.PI / 2) }],
    });
});

test("turn a box around a point beside it", () => {
    // turn it a quarter around its corner, which carries it left
    const turned = CanvasState.turn(
        { x: 0, y: 0, width: 40, height: 20 },
        { x: 0, y: 0 },
        Math.PI / 2,
    );

    expect(Object.values(turned).map(rounded)).toEqual([-20, 0, 20, 40]);
});

test("resize from a corner, keeping the ratio with Shift and the turned shape's far corner", () => {
    const wide: CanvasForm = {
        kind: "box",
        width: 40,
        height: 20,
        outline: "rectangle",
        radius: 8,
    };
    const resized = (
        rotation: number,
        point: { x: number; y: number },
        isLocked: boolean,
        side: CanvasHandle = "bottom-right",
    ) => {
        const shape = { ...shapeOf("a", null, wide), rotation };
        const { canvas, changes } = canvasOf([shape]);
        canvas.resize(shape, side, point, {
            isProportional: isLocked,
            isCentered: false,
        });
        canvas.commit();

        return changes;
    };

    // drag the corner of an upright box freely, then keeping its ratio, then of a half turned box
    //  in its own frame
    expect({
        free: resized(0, { x: 100, y: 30 }, false),
        kept: resized(0, { x: 100, y: 30 }, true),
        side: resized(0, { x: 100, y: 30 }, true, "right"),
        turned: resized(Math.PI, { x: 50, y: 30 }, false),
    }).toEqual({
        free: [{ id: "a", form: { ...wide, width: 100, height: 30 } }],
        kept: [{ id: "a", form: { ...wide, width: 100, height: 50 } }],
        side: [{ id: "a", y: -15, form: { ...wide, width: 100, height: 50 } }],
        // the turned box keeps its far corner at (40, 20) and grows up and left
        turned: [{ id: "a", x: -10, y: -10, form: { ...wide, width: 50, height: 30 } }],
    });
});

test("group shapes in their place, and ungroup them where they stood", () => {
    // group two boxes in front of a third
    const back = shapeOf("back", null, BOX, 300);
    const grouped = canvasOf([shapeOf("a", null, BOX, 20), shapeOf("b", null, BOX, 100), back]);
    grouped.canvas.select(["a", "b"]);
    grouped.canvas.group();

    // ungroup a group standing at (10, 20)
    const group = { ...shapeOf("g", null, { kind: "group" }, 10), y: 20 };
    const ungrouped = canvasOf([group, shapeOf("c", "g", BOX, 5)]);
    ungrouped.canvas.select(["g"]);
    ungrouped.canvas.ungroup();

    // the group starts at the boxes' top left, which move inside it, drawn at the back
    expect({
        grouped: {
            drafts: grouped.drafts.map(({ parent, x, y, form }) => ({ parent, x, y, form })),
            changes: grouped.changes.map(({ id, parent, x }) => ({ id, parent, x })),
            orders: grouped.orders,
        },
        ungrouped: {
            changes: ungrouped.changes.map(({ id, parent, x, y }) => ({ id, parent, x, y })),
            deletes: ungrouped.deletes,
        },
    }).toEqual({
        grouped: {
            drafts: [{ parent: null, x: 20, y: 0, form: { kind: "group" } }],
            changes: [
                { id: "a", parent: "copy-1", x: 0 },
                { id: "b", parent: "copy-1", x: 80 },
            ],
            orders: [["copy-1", null]],
        },
        ungrouped: {
            changes: [{ id: "c", parent: null, x: 15, y: 20 }],
            deletes: [["g"]],
        },
    });
});

test("write each gesture as one change", () => {
    const shapes = ["a", "b", "c"].map((id, index) => shapeOf(id, null, BOX, 40 * index));
    const count = (act: (canvas: CanvasState) => void) => {
        // select both boxes and act, counting the changes told
        const { canvas, writes } = canvasOf(shapes);
        canvas.select(["a", "b"]);
        act(canvas);

        return writes.length;
    };

    // group, duplicate, flip, remove and raise two of three shapes, each in one change
    expect([
        count((canvas) => canvas.group()),
        count((canvas) => canvas.duplicate()),
        count((canvas) => canvas.flip("horizontal")),
        count((canvas) => canvas.remove(["a", "b"])),
        count((canvas) => canvas.arrange("front")),
    ]).toEqual([1, 1, 1, 1, 1]);
});

test("swap the width and height of the selected shapes at their corners", () => {
    // select a frame, an arrow and a picture, which keeps its ratio
    const picture = CanvasForm.parse({
        kind: "embed",
        width: 200,
        height: 100,
        object: fileOf("2"),
    });
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "free", point: { x: 0, y: 0 } },
        end: { kind: "free", point: { x: 10, y: 0 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    };
    const { canvas, changes } = canvasOf(
        [
            shapeOf("frame", null, { kind: "frame", width: 390, height: 844 }, 20),
            shapeOf("line", null, arrow),
            shapeOf("picture", null, picture),
        ],
        { images: new Map([["picture", { width: 400, height: 200, source: "/dusk.png" }]]) },
    );
    canvas.select(["frame", "line", "picture"]);
    canvas.swapSides();

    expect(changes).toEqual([{ id: "frame", form: { kind: "frame", width: 844, height: 390 } }]);
});

test("draft a frame in the picked size, and a dragged one as drawn", () => {
    // offer one size
    const frameSizes = new Preset("size", {
        label: t`size`,
        choices: {
            phone: {
                title: t`Phone`,
                values: { form: { kind: "frame", width: 390, height: 844 } },
            },
        },
    });
    const canvas = flushed(
        createRoot(
            () => new CanvasState({ shapes: [], name: "Plan", newId: () => "new", frameSizes }),
        ),
    );
    const at = { x: 0, y: 0 };

    // click before and after a pick, then drag
    const before = canvas.draft("frame", at).form;
    canvas.useFrame("phone");
    const picked = canvas.draft("frame", at).form;
    const dragged = canvas.draft("frame", { ...at, width: 100, height: 60 }).form;

    expect([before, picked, dragged]).toEqual([
        { kind: "frame", width: 480, height: 320 },
        { kind: "frame", width: 390, height: 844 },
        { kind: "frame", width: 100, height: 60 },
    ]);
});

test("scale a selection by the box around it, a group's shapes and a stroke's points with it", () => {
    // select a box, a stroke and a group of one box side by side, 240 wide
    const stroke: CanvasForm = {
        kind: "stroke",
        points: [0, 0, 0.5, 40, 40, 0.5],
        isClosed: false,
        pen: "ink",
    };
    const { canvas, changes } = canvasOf([
        shapeOf("a", null, BOX),
        shapeOf("s", null, stroke, 100),
        shapeOf("g", null, { kind: "group" }, 200),
        shapeOf("c", "g", BOX),
    ]);
    canvas.select(["a", "s", "g"]);
    const from = canvas.movable(canvas.selection());
    const before = { x: 0, y: 0, width: 240, height: 40 };

    // drag the right side twice as far
    canvas.scale(from, before, "right", { x: 480, y: 20 }, false, false);
    canvas.commit();

    // each place and width doubles across, the heights stay
    expect(changes).toEqual([
        { id: "a", form: { ...BOX, width: 80 } },
        { id: "s", x: 200, form: { ...stroke, points: [0, 0, 0.5, 80, 40, 0.5] } },
        { id: "g", x: 400 },
        { id: "c", form: { ...BOX, width: 80 } },
    ]);
});

/** Shapes of every kind: turned, and in a group in a group. */
const NESTED: readonly CanvasShape[] = [
    shapeOf("outer", null, { kind: "group" }, 100),
    { ...shapeOf("turned", "outer", BOX, 20), y: 30, rotation: 0.5 },
    shapeOf("inner", "outer", { kind: "group" }, 100),
    { ...shapeOf("deep", "inner", BOX, 10), y: 50 },
    shapeOf("words", "inner", { kind: "text", width: 80 }, 60),
    shapeOf("ink", "inner", {
        kind: "stroke",
        points: [0, 0, 0.5, 40, 40, 0.5],
        isClosed: false,
        pen: "ink",
    }),
    shapeOf("line", "outer", {
        kind: "arrow",
        start: { kind: "free", point: { x: 0, y: 0 } },
        end: { kind: "free", point: { x: 60, y: 90 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    }),
    shapeOf("beside", null, BOX, 400),
];

/** What a drag does with the selection at a point, given the shapes and box at its start. */
type Drag = (
    canvas: CanvasState,
    from: readonly CanvasShape[],
    before: CanvasBox,
    point: { readonly x: number; readonly y: number },
) => void;

/** Read what a drag of some nested shapes through some points writes. */
function editsOf(
    selection: readonly string[],
    drag: Drag,
    points: readonly { readonly x: number; readonly y: number }[],
): readonly CanvasEdit[] {
    // start as a press does
    const { canvas, changes } = canvasOf(NESTED);
    void canvas.select(selection);
    const from = canvas.movable(canvas.selection());
    const before = present(canvas.selected(canvas.selection()), "the box around the selection");
    canvas.begin(() => undefined);

    // go through each point, then release
    for (const point of points) {
        drag(canvas, from, before, point);
    }
    canvas.end();
    canvas.commit();

    return changes;
}

test.for<[string, readonly string[], Drag]>([
    [
        "scale a group",
        ["outer"],
        (canvas, from, before, point) =>
            canvas.scale(from, before, "bottom-right", point, false, false),
    ],
    [
        "scale a group from its middle, in its ratio",
        ["outer"],
        (canvas, from, before, point) => canvas.scale(from, before, "top-left", point, true, true),
    ],
    [
        "scale a nested group",
        ["inner"],
        (canvas, from, before, point) =>
            canvas.scale(from, before, "bottom-right", point, false, false),
    ],
    [
        "scale a group and a box",
        ["outer", "beside"],
        (canvas, from, before, point) => canvas.scale(from, before, "right", point, false, false),
    ],
    [
        "resize a turned box in a group",
        ["turned"],
        (canvas, [shape], _, point) =>
            canvas.resize(present(shape, "the box"), "right", point, {
                isProportional: false,
                isCentered: false,
            }),
    ],
    [
        "rotate a box in a group",
        ["deep"],
        (canvas, from, before, point) => canvas.rotate(from, before, point.x / 100),
    ],
    [
        "bend an arrow in a group",
        ["line"],
        (canvas, [arrow], _, point) => canvas.bend(present(arrow, "the arrow"), point),
    ],
    [
        "move a group and a box",
        ["outer", "beside"],
        (canvas, from, _, point) => {
            canvas.revert();
            canvas.move(from, point, true);
        },
    ],
])("%s by many moves as by one", ([, selection, drag]) => {
    // go there through points on every side
    const end = { x: 620, y: 310 };
    const path = [{ x: 330, y: 200 }, { x: 90, y: 20 }, { x: 900, y: 700 }, end, end];
    const written = editsOf(selection, drag, path);

    // write what the last point alone writes
    expect(written).toEqual(editsOf(selection, drag, [end]));
    expect(written.length > 0).toBe(true);
});

test("move a group into the frame its shapes land in", () => {
    // draw a group of one box beside a frame
    const { canvas, changes } = canvasOf([
        shapeOf("frame", null, { kind: "frame", width: 200, height: 200 }, 300),
        shapeOf("group", null, { kind: "group" }),
        shapeOf("box", "group", BOX),
    ]);
    void canvas.select(["group"]);

    // move it at once, as aligning does
    canvas.move(canvas.movable(["group"]), { x: 350, y: 20 }, true);
    canvas.commit();
    expect(changes).toEqual([{ id: "group", parent: "frame", x: 50, y: 20 }]);
});

test("erase a shape by its outermost group, past locked ones, and remove them at the end", () => {
    // draw a group of one box in a group, a locked box and a free box
    const { canvas, deletes } = canvasOf([
        shapeOf("outer", null, { kind: "group" }),
        shapeOf("inner", "outer", { kind: "group" }),
        shapeOf("a", "inner", BOX),
        { ...shapeOf("held", null, BOX), isLocked: true },
        shapeOf("b", null, BOX),
    ]);

    // pass over the grouped box twice, the locked box and the free box
    for (const id of ["a", "a", "held", "b"]) {
        canvas.erase(id);
    }
    const erasing = canvas.erasing();
    canvas.remove(erasing);

    // the outer group and the free box go, once each
    expect({ erasing, deletes, after: canvas.erasing() }).toEqual({
        erasing: ["outer", "b"],
        deletes: [["outer", "b"]],
        after: [],
    });
});

test("flip a selection across its middle, mirroring strokes, arrow ends and bends", () => {
    // draw two boxes 140 apart joined by a bent arrow, and a stroke between them
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "a", anchor: { x: 1, y: 0.5 } },
        end: { kind: "bound", shape: "b", anchor: { x: 0, y: 0.5 } },
        bend: 10,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    };
    const stroke: CanvasForm = {
        kind: "stroke",
        points: [0, 0, 0.5, 20, 0, 0.5],
        isClosed: false,
        pen: "ink",
    };
    const { canvas, changes } = canvasOf([
        shapeOf("a", null, BOX),
        shapeOf("b", null, BOX, 100),
        shapeOf("line", null, arrow),
        shapeOf("s", null, stroke, 60),
    ]);
    canvas.select(["a", "b", "line", "s"]);
    canvas.flip("horizontal");

    // the boxes swap sides, the stroke runs back from its mirrored start, the arrow bends the other way
    expect(changes).toEqual([
        { id: "a", x: 100 },
        { id: "b", x: 0 },
        {
            id: "line",
            x: 140,
            form: {
                ...arrow,
                start: { kind: "bound", shape: "a", anchor: { x: 0, y: 0.5 } },
                end: { kind: "bound", shape: "b", anchor: { x: 1, y: 0.5 } },
                bend: -10,
                route: "arc",
            },
        },
        { id: "s", x: 80, form: { ...stroke, points: [0, 0, 0.5, -20, 0, 0.5] } },
    ]);
});

test("show a box in the middle of the view, no closer than its own size", () => {
    const { canvas } = canvasOf([]);
    const view = { x: 0, y: 0, width: 1000, height: 800 };

    // show a small box at its size, and a wide one shrunk to the view
    canvas.show({ x: 100, y: 100, width: 40, height: 40 }, view);
    const small = canvas.camera();
    canvas.show({ x: 0, y: 0, width: 4000, height: 100 }, view);
    const wide = canvas.camera();

    // the small box's middle lands in the view's, the wide one fits its width within the margins
    expect({
        small,
        wide: { x: rounded(wide.x), y: rounded(wide.y), zoom: rounded(wide.zoom) },
    }).toEqual({
        small: { x: 380, y: 280, zoom: 1 },
        wide: { x: 64, y: 389.1, zoom: 0.218 },
    });
});

test("follow another view whole, until the person moves the camera", () => {
    // see a wider view's box from a narrower one
    const { canvas } = canvasOf([]);
    canvas.measure({ x: 0, y: 0, width: 500, height: 400 });
    canvas.follow("ada");
    canvas.approach(canvas.cameraOf({ x: 100, y: 200, width: 1000, height: 400 }), 1);
    flush();
    const whole = { following: canvas.following(), seen: canvas.seen() };

    // pan, which stops following
    canvas.pan({ x: 10, y: 0 });
    flush();
    const panned = canvas.following();

    // show a box, as a found text does, which stops it too
    canvas.follow("ada");
    canvas.show({ x: 0, y: 0, width: 40, height: 40 });
    flush();

    expect({ whole, panned, shown: canvas.following() }).toEqual({
        whole: { following: "ada", seen: { x: 100, y: 0, width: 1000, height: 800 } },
        panned: null,
        shown: null,
    });
});

test("lock the selection, and unlock it once all of it is locked", () => {
    const free = shapeOf("free", null, BOX);
    const held = { ...shapeOf("held", null, BOX), isLocked: true };

    // a mixed selection locks, a locked one unlocks
    expect({ mixed: lockedOf([free, held]), all: lockedOf([held]) }).toEqual({
        mixed: [["free", true]],
        all: [["held", false]],
    });
});

test("take the fill of a selection away", () => {
    const filled = { ...shapeOf("filled", null, BOX), style: { ...LOOK, fill: "semi" } } as const;

    const { canvas, changes } = canvasOf([filled]);
    canvas.select(["filled"]);
    canvas.clearFill();

    expect(changes).toEqual([{ id: "filled", style: LOOK }]);
});

test("align the selection to an edge or middle, and spread it with equal gaps", () => {
    const pair = [shapeOf("a", null, BOX), shapeOf("b", null, BOX, 100)];
    const row = [
        shapeOf("a", null, BOX),
        shapeOf("b", null, BOX, 30),
        shapeOf("c", null, BOX, 200),
    ];

    // right edges meet at 140, middles at 70, and the middle box lands 60 after the first
    expect({
        right: movedOf(pair, (canvas) => canvas.align("right")),
        center: movedOf(pair, (canvas) => canvas.align("center")),
        spread: movedOf(row, (canvas) => canvas.distribute("horizontal")),
    }).toEqual({
        right: [["a", 100]],
        center: [
            ["a", 50],
            ["b", 50],
        ],
        spread: [["b", 100]],
    });
});

test("bind an arrow's end on a shape and just beside it", () => {
    // aim at a box 40 wide: inside it, a gap away, past the gap, exactly a gap away,
    //  and a gap away from the box its other end is bound to, inexactly and exactly
    const { canvas } = canvasOf([shapeOf("a", null, BOX)]);
    const origin = { parent: null, x: 0, y: 0 };
    const bound: CanvasEnd = { kind: "bound", shape: "a", anchor: { x: 0.5, y: 0.5 } };
    const ends = [
        canvas.endAt(origin, { x: 30, y: 20 }, false),
        canvas.endAt(origin, { x: 46, y: 20 }, false),
        canvas.endAt(origin, { x: 50, y: 20 }, false),
        canvas.endAt(origin, { x: 46, y: 20 }, true),
        canvas.endAt(origin, { x: 46, y: 20 }, false, bound),
        canvas.endAt(origin, { x: 30, y: 20 }, true, bound).kind,
    ];

    expect(ends).toEqual([
        bound,
        bound,
        { kind: "free", point: { x: 50, y: 20 } },
        { kind: "free", point: { x: 46, y: 20 } },
        { kind: "free", point: { x: 46, y: 20 } },
        "bound",
    ]);
});

test("embed dropped objects side by side where they land", () => {
    // drop the links of two pages at a point
    const pages = ["page-1", "page-2"].map((id) =>
        ObjectReference.parse({
            packageId: "package-01900000-0000-7000-8000-000000000001",
            type: "page",
            scope: "space-1",
            id,
        }),
    );
    const addresses = pages.map((page) => `https://ada.space.test${ObjectPermalink.of(page)}`);
    const { canvas, drafts } = canvasOf([]);
    canvas.paste(
        { getData: (type) => (type === "text/plain" ? addresses.join("\n") : "") },
        SHELL,
        { x: 400, y: 100 },
    );

    // center the two cards on the point
    expect(
        drafts.map(({ x, y, form }) => ({ x, y, object: "object" in form && form.object })),
    ).toEqual([
        { x: 148, y: 72, object: pages[0] },
        { x: 412, y: 72, object: pages[1] },
    ]);
});

test("copy shapes to a clipboard and paste them a step on, or text in the middle", () => {
    // copy a box and an arrow from it to a shape left behind
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "a", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: "o", anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    };
    const shapes = [shapeOf("a", null, BOX, 10), shapeOf("o", null, BOX, 200)];
    const { canvas } = canvasOf([...shapes, shapeOf("line", null, arrow)]);
    const clipboard = new Map<string, string>();
    const transfer = {
        setData: (type: string, value: string) => void clipboard.set(type, value),
        getData: (type: string) => clipboard.get(type) ?? "",
    };
    canvas.select(["a", "line"]);
    const isCopied = canvas.copy(transfer);

    // paste them into another canvas, then paste plain text
    const pasted = canvasOf([]);
    pasted.canvas.paste(transfer, SHELL);
    const written = canvasOf([]);
    written.canvas.paste(
        { getData: (type) => (type === "text/plain" ? " Ship it \n" : "") },
        SHELL,
    );

    // the box lands a step on, its arrow bound to the copy and freed where it met the other
    expect({
        isCopied,
        text: clipboard.get("text/plain"),
        pasted: pasted.drafts.map(({ x, y, form }) => ({ x, y, form })),
        written: written.drafts.map(({ x, y, label, form }) => ({ x, y, label, form })),
    }).toEqual({
        isCopied: true,
        text: "a\nline",
        pasted: [
            { x: 18, y: 8, form: BOX },
            {
                x: 8,
                y: 8,
                form: {
                    ...arrow,
                    start: { kind: "bound", shape: "copy-1", anchor: { x: 0.5, y: 0.5 } },
                    end: { kind: "free", point: { x: 192, y: 20 } },
                },
            },
        ],
        written: [{ x: -120, y: -11, label: "Ship it", form: { kind: "text", width: 240 } }],
    });
});

test("paste links to objects as cards, and a link in a sentence as text", () => {
    // copy the links of two tasks, one per line, then one inside a sentence
    const tasks = ["1", "2"].map((id) =>
        ObjectReference.parse({
            packageId: "package-01996ab0-0000-7000-8000-000000000009",
            type: "task",
            scope: "space-01996ab0-0000-7000-8000-000000000001",
            id: `task-01996ab0-0000-7000-8000-00000000000${id}`,
        }),
    );
    const links = tasks.map((task) => `https://ada.space.test${ObjectPermalink.of(task)}`);
    const { canvas, drafts } = canvasOf([]);
    const paste = (text: string) =>
        canvas.paste({ getData: (type) => (type === "text/plain" ? text : "") }, SHELL);
    paste(links.join("\n"));
    paste(`See ${String(links[0])}`);

    // place each task on a card with its whole picture
    const card = {
        kind: "embed",
        width: 240,
        height: 56,
        radius: 8,
        crop: ImageCrop.whole,
        isMirrored: false,
        ...ImageAdjustment.none,
    };

    expect(drafts.map(({ x, label, form }) => ({ x, label, form }))).toEqual([
        { x: -252, label: "", form: { ...card, object: tasks[0] } },
        { x: 12, label: "", form: { ...card, object: tasks[1] } },
        { x: -120, label: `See ${String(links[0])}`, form: { kind: "text", width: 240 } },
    ]);
});

test("paste past the copies already there", () => {
    // copy a box and paste it twice onto the canvas it came from
    const { canvas, drafts } = canvasOf([shapeOf("a", null, BOX)]);
    const clipboard = new Map<string, string>();
    const transfer = {
        setData: (type: string, value: string) => void clipboard.set(type, value),
        getData: (type: string) => clipboard.get(type) ?? "",
    };
    canvas.select(["a"]);
    canvas.copy(transfer);
    canvas.paste(transfer, SHELL);
    canvas.paste(transfer, SHELL);

    expect(drafts.map(({ x, y }) => ({ x, y }))).toEqual([
        { x: 8, y: 8 },
        { x: 16, y: 16 },
    ]);
});

test("embed an object beside the one already there", () => {
    // embed one object after another at one point, each settled before the next
    const { canvas, drafts } = canvasOf([]);
    const at = { x: 200, y: 100 };
    const object = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "task",
        scope: "space-01996ab0-0000-7000-8000-000000000320",
        id: "task-01996ab0-0000-7000-8000-000000000002",
    });
    const embed = { object, width: 240, height: 56 };
    canvas.embed([embed], at);
    canvas.embed([embed], at);

    expect(drafts.map(({ x, y }) => ({ x, y }))).toEqual([
        { x: 80, y: 72 },
        { x: 88, y: 80 },
    ]);
});

test("touch the shapes in a frame with a box, and the frame once the box covers it", () => {
    // place a frame with a box in it
    const frame = shapeOf("frame", null, { kind: "frame", width: 400, height: 400 });
    const { canvas } = canvasOf([frame, shapeOf("a", "frame", BOX, 100)]);
    const select = (box: CanvasBox) => {
        canvas.encircle(box, false, []);
        return canvas.selection();
    };

    // drag a box inside the frame, beside its shape, and around it
    const inside = select({ x: 50, y: -10, width: 100, height: 100 });
    const beside = select({ x: 10, y: 300, width: 50, height: 50 });
    const around = select({ x: -10, y: -10, width: 420, height: 420 });

    expect([inside, beside, around]).toEqual([["a"], [], ["frame"]]);
});

test("start a shape in the frame at its point", () => {
    // place a frame away from the origin
    const frame = shapeOf("frame", null, { kind: "frame", width: 400, height: 400 }, 100);
    const { canvas } = canvasOf([frame]);

    expect([canvas.startAt({ x: 150, y: 30 }), canvas.startAt({ x: 20, y: 30 })]).toEqual([
        { parent: "frame", x: 50, y: 30 },
        { parent: null, x: 20, y: 30 },
    ]);
});

test("end a pen path without the second point of a double click", () => {
    // press two corners, the last one twice
    const { canvas, drafts } = canvasOf([]);
    for (const x of [0, 100, 101]) {
        canvas.pen({ x, y: 0 });
        flush();
    }
    canvas.finishPath();

    expect(drafts.map(({ form }) => form)).toEqual([
        {
            kind: "path",
            nodes: [0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0],
            isClosed: false,
        },
    ]);
});

test("resize from the middle", () => {
    // drag the right side of a wide box, then a corner keeping its ratio
    const before = { x: 0, y: 0, width: 100, height: 50 };

    expect([
        CanvasState.sized(before, "right", { x: 120, y: 0 }, false, true),
        CanvasState.sized(before, "top-left", { x: -50, y: 0 }, true, true),
    ]).toEqual([
        { x: -20, y: 0, width: 140, height: 50 },
        { x: -50, y: -25, width: 200, height: 100 },
    ]);
});

test("create copies of shapes moved by a distance, the shapes staying", () => {
    // move copies of a frame with a box in it
    const frame = shapeOf("frame", null, { kind: "frame", width: 400, height: 400 });
    const { canvas, drafts, changes } = canvasOf([frame, shapeOf("a", "frame", BOX, 100)]);
    canvas.moveCopies([frame], { x: 500, y: 20 }, canvas.naming());

    expect({ copies: drafts.map(({ parent, x, y }) => ({ parent, x, y })), changes }).toEqual({
        copies: [
            { parent: null, x: 500, y: 20 },
            { parent: "copy-1", x: 100, y: 0 },
        ],
        changes: [],
    });
});

test("bend an arrow by a drag across its line, straight again near it", () => {
    // draw a level arrow, and drag its middle down, then a little
    const arrow = shapeOf("line", null, {
        kind: "arrow",
        start: { kind: "free", point: { x: 0, y: 0 } },
        end: { kind: "free", point: { x: 100, y: 0 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    });
    const { canvas, changes } = canvasOf([arrow]);
    canvas.bend(arrow, { x: 30, y: 40 });
    flush();
    const { middle } = canvas.arrow(present(canvas.byId().get("line"), "the arrow"));
    canvas.commit();
    canvas.bend(arrow, { x: 0, y: 3 });
    canvas.commit();

    expect({
        middle,
        changes: changes.map(({ form }) => form?.kind === "arrow" && form.bend),
    }).toEqual({
        middle: { x: 50, y: 40 },
        changes: [40, 0],
    });
});

test("pan and zoom at once around a point", () => {
    // double the zoom around a point the view moved to by 10
    const { canvas } = canvasOf([]);
    canvas.zoomBy(2, { x: 160, y: 100 }, { x: 10, y: 0 });

    expect(canvas.camera()).toEqual({ x: -140, y: -100, zoom: 2 });
});

test("scroll toward an edge a drag moves closer to", () => {
    // read the speed in a view of 400 by 300, at its right edge and beside its left one
    const { canvas } = canvasOf([]);
    canvas.measure({ x: 0, y: 0, width: 400, height: 300 });
    flush();

    expect([
        canvas.scrollAt({ x: 200, y: 150 }, { x: 400, y: 150 }),
        canvas.scrollAt({ x: 10, y: 150 }, { x: 20, y: 150 }),
    ]).toEqual([
        { x: 20, y: 0 },
        { x: 0, y: 0 },
    ]);
});

test("export and import shapes as JSON", () => {
    // export a frame with a box and a loose box
    const frame: CanvasForm = { kind: "frame", width: 100, height: 100 };
    const { canvas } = canvasOf([
        shapeOf("f", null, frame, 50),
        shapeOf("in", "f", BOX, 10),
        shapeOf("out", null, BOX, 300),
    ]);
    const json = canvas.exported();

    // import it, paste it as text, and refuse other text
    const imported = canvasOf([]);
    const selected = imported.canvas.import(json);
    const pasted = canvasOf([]);
    const isPasted = pasted.canvas.paste(
        {
            getData: (type) => (type === "text/plain" ? json : ""),
        },
        SHELL,
    );
    const refused = canvasOf([]);

    // expect the shapes at their places
    expect({
        selected,
        imported: imported.drafts.map(({ parent, x, form }) => ({ parent, x, kind: form.kind })),
        isPasted,
        pasted: pasted.drafts.length,
    }).toEqual({
        selected: ["copy-1", "copy-3"],
        imported: [
            { parent: null, x: 50, kind: "frame" },
            { parent: "copy-1", x: 10, kind: "box" },
            { parent: null, x: 300, kind: "box" },
        ],
        isPasted: true,
        pasted: 3,
    });
    expect(() => refused.canvas.import('{"shapes": 1}')).toThrow(
        "file is invalid: not the JSON of a canvas",
    );
});

test("measure each outline's extent from the middle of a box", () => {
    // read the outlines of a box 200 wide and 100 high, level, upright and at 45 degrees
    const box = { x: 0, y: 0, width: 200, height: 100 };
    const diagonal = { x: Math.SQRT1_2, y: Math.SQRT1_2 };
    const extents = (["rectangle", "ellipse", "diamond", "triangle", "cloud"] as const).map(
        (outline) => [
            outline,
            [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }, diagonal].map((direction) =>
                rounded(Outline.extent(box, direction, outline)),
            ),
        ],
    );

    // expect each line to stop at the outline, the diagonal meeting the triangle at its base
    expect(Object.fromEntries(extents)).toEqual({
        rectangle: [100, 50, 50, 70.711],
        ellipse: [100, 50, 50, 63.246],
        diamond: [100, 50, 50, 47.14],
        triangle: [50, 50, 50, 70.711],
        cloud: [100, 50, 50, 63.246],
    });
});

test("cut a bent arrow where its curve leaves each outline, its middle out by the bend", () => {
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "left", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: "right", anchor: { x: 0.5, y: 0.5 } },
        bend: 40,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    };
    const { canvas } = canvasOf([
        shapeOf("left", null, BOX),
        shapeOf("right", null, BOX, 200),
        shapeOf("line", null, arrow),
    ]);
    const { start, middle, end } = canvas.arrow(present(canvas.byId().get("line"), "line"));

    // leave each box a gap past its edge on the curve, mirrored, the middle out by the bend
    expect([pointOf(start), pointOf(middle), pointOf(end)]).toEqual([
        [46.573, 38.434],
        [120, 60],
        [193.427, 38.434],
    ]);
});

test("turn an elbow once between diagonal shapes, else zigzag or run straight between neighbors", () => {
    const { canvas } = canvasOf([
        shapeOf("left", null, BOX),
        { ...shapeOf("lower", null, BOX, 200), y: 100 },
        { ...shapeOf("offset", null, BOX, 200), y: 30 },
        shapeOf("level", null, BOX, 200),
        shapeOf("diagonal", null, elbowTo("lower")),
        shapeOf("beside", null, elbowTo("offset")),
        shapeOf("straight", null, elbowTo("level")),
    ]);
    const lineOf = (id: string) => {
        const { start, middle, end, corners } = canvas.arrow(present(canvas.byId().get(id), id));

        return { points: [start, end, ...corners].map(pointOf), middle: pointOf(middle) };
    };

    // leave across and enter from above, zigzag halfway between neighbors, or run straight
    expect({
        diagonal: lineOf("diagonal"),
        beside: lineOf("beside"),
        straight: lineOf("straight"),
    }).toEqual({
        diagonal: {
            points: [
                [48, 20],
                [220, 92],
                [220, 20],
            ],
            middle: [134, 20],
        },
        beside: {
            points: [
                [48, 20],
                [192, 50],
                [120, 20],
                [120, 50],
            ],
            middle: [120, 35],
        },
        straight: {
            points: [
                [48, 20],
                [192, 20],
            ],
            middle: [120, 20],
        },
    });
});

test("tidy scattered notes into rows, in the order they lie in", () => {
    // scatter three notes: two about level, one below
    const note = { kind: "note", width: 200, height: 200 } as const;
    const { canvas } = canvasOf([
        { ...shapeOf("right", null, note), x: 310, y: 20 },
        { ...shapeOf("left", null, note), x: 10, y: 60 },
        { ...shapeOf("below", null, note), x: 90, y: 400 },
    ]);
    canvas.select(["right", "left", "below"]);
    flush();
    canvas.tidy();
    flush();

    // expect two rows from the top left, a gap of 24 apart
    expect(canvas.shapes().map(({ id, x, y }) => [id, x, y])).toEqual([
        ["right", 234, 20],
        ["left", 10, 20],
        ["below", 10, 244],
    ]);
});

test("start notes on yellow, and remember the last note's color apart from the shapes'", () => {
    // draw a blue box, then color a note green
    const { canvas } = canvasOf([
        shapeOf("note", null, { kind: "note", width: 200, height: 200 }),
        shapeOf("box", null, BOX),
    ]);
    const first = canvas.draft("note", { x: 0, y: 0 }).style.color;
    canvas.select(["box"]);
    flush();
    canvas.restyle({ color: "blue", background: "blue" });
    canvas.select(["note"]);
    flush();
    canvas.restyle({ color: "green", background: "green" });
    flush();

    expect([
        first,
        canvas.draft("note", { x: 0, y: 0 }).style.color,
        canvas.draft("box", { x: 0, y: 0 }).style.color,
    ]).toEqual(["yellow", "green", "blue"]);
});

test("grow a note or box to its text, never below its own height", () => {
    const note = shapeOf("note", null, { kind: "note", width: 200, height: 200 });
    const box = shapeOf("box", null, BOX);

    // grow the note past its height, and leave a box whose text fits
    expect([
        CanvasState.grow(note, 260.4).form,
        CanvasState.grow(note, 120).form,
        CanvasState.grow(box, 30).form,
    ]).toEqual([{ kind: "note", width: 200, height: 261 }, note.form, BOX]);
});

test("free the ends of arrows bound to a removed shape where they met it", () => {
    // bind an arrow from a box to a diamond, then remove the diamond
    const arrow: CanvasForm = {
        kind: "arrow",
        start: { kind: "bound", shape: "draft", anchor: { x: 0.5, y: 0.5 } },
        end: { kind: "bound", shape: "review", anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    };
    const { canvas, writes } = canvasOf([
        shapeOf(
            "draft",
            null,
            { kind: "box", width: 180, height: 96, outline: "rectangle", radius: 8 },
            48,
        ),
        shapeOf(
            "review",
            null,
            { kind: "box", width: 180, height: 120, outline: "diamond", radius: 8 },
            340,
        ),
        shapeOf("toReview", null, arrow),
    ]);
    canvas.remove(["review"]);

    expect(writes).toEqual([
        {
            added: [],
            updated: [
                {
                    id: "toReview",
                    form: { ...arrow, end: { kind: "free", point: { x: 337, y: 56 } } },
                },
            ],
            removed: ["review"],
            moves: [],
        },
    ]);
});

test("start highlights on yellow, apart from the pen's color", () => {
    // color the pen red, then pick the highlighter
    const { canvas } = canvasOf([]);
    canvas.use("draw");
    canvas.restyle({ color: "red" });
    const pen = canvas.style().color;
    canvas.use("highlighter");

    expect([pen, canvas.style().color]).toEqual(["red", "yellow"]);
});

test("leave presses to the page under a fixed camera's hand", () => {
    // zoom and pick the hand over a page
    const { canvas } = canvasOf([], { isFixed: true, tools: ["hand", "draw"] });
    canvas.zoomBy(2, { x: 160, y: 100 }, { x: 10, y: 0 });
    canvas.use("draw");
    const isDrawPassing = canvas.isPassing();
    canvas.use("hand");

    expect([canvas.camera(), canvas.tools(), isDrawPassing, canvas.isPassing()]).toEqual([
        { x: 0, y: 0, zoom: 1 },
        ["hand", "draw"],
        false,
        true,
    ]);
});

test("apply a change to shapes", () => {
    // add a box at the back, move another, and remove a frame with a group inside
    const shapes = [
        shapeOf("frame", null, { kind: "frame", width: 90, height: 90 }),
        shapeOf("group", "frame", { kind: "group" }),
        shapeOf("inside", "group", BOX),
        shapeOf("box", null, BOX),
    ];
    const change = CanvasChange.of({
        added: [shapeOf("new", null, BOX)],
        updated: [{ id: "box", x: 30 }],
        moves: [{ id: "new", after: null }],
        removed: ["frame"],
    });

    expect(CanvasChange.apply(change, shapes)).toEqual([
        shapeOf("new", null, BOX),
        shapeOf("box", null, BOX, 30),
    ]);
});

test("pull a note out of a shape, its arrow on the place pulled from", () => {
    // pull from a quarter into the box to the right, as one change
    const { canvas, writes } = canvasOf([shapeOf("box", null, BOX)]);
    canvas.createNote({ x: 10, y: 20 }, { x: 310, y: 20 }, { note: "note", arrow: "arrow" });

    expect([
        writes.length,
        writes[0]?.added.map(({ id, x, y, form }) => ({ id, x, y, form })),
        canvas.editing(),
    ]).toEqual([
        1,
        [
            {
                id: "arrow",
                x: 10,
                y: 20,
                form: {
                    kind: "arrow",
                    start: { kind: "bound", shape: "note", anchor: { x: 0.5, y: 0.5 } },
                    end: { kind: "bound", shape: "box", anchor: { x: 0.25, y: 0.5 } },
                    bend: 45,
                    route: "arc",
                    startHead: "none",
                    endHead: "arrow",
                },
            },
            { id: "note", x: 210, y: -16, form: { kind: "note", width: 200, height: 72 } },
        ],
        "note",
    ]);
});
