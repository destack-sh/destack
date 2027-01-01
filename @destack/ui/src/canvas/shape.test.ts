import { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { CanvasClip, CanvasForm, type CanvasShape, FIRST_STYLE } from "./shape.ts";

/** A picture of a screen. */
const PICTURE = ObjectReference.parse({
    packageId: "package-019f5530-8000-7000-8000-000000000001",
    type: "file",
    scope: "space-01996ab0-0000-7000-8000-000000000320",
    id: "file-01996ab0-0000-7000-8000-000000000001",
});

/** A box that an arrow points at. */
const BOX: CanvasShape = {
    id: "box",
    parent: null,
    x: 40,
    y: 0,
    rotation: 0,
    isLocked: false,
    style: FIRST_STYLE,
    label: "",
    form: { kind: "note", width: 40, height: 40 },
};

/** The arrow. */
const ARROW: CanvasShape = {
    ...BOX,
    id: "arrow",
    form: {
        kind: "arrow",
        start: { kind: "free", point: { x: 0, y: 0 } },
        end: { kind: "bound", shape: "box", anchor: { x: 0.5, y: 0.5 } },
        bend: 0,
        route: "arc",
        startHead: "none",
        endHead: "arrow",
    },
};

test("copy an arrow with its shape", () => {
    // draw the box first, and point the arrow at the copy
    expect(CanvasClip.copy([ARROW, BOX], (id) => `new-${id}`)).toEqual([
        { ...BOX, id: "new-box" },
        {
            ...ARROW,
            id: "new-arrow",
            form: {
                ...ARROW.form,
                end: { kind: "bound", shape: "new-box", anchor: { x: 0.5, y: 0.5 } },
            },
        },
    ]);
});

test("read shapes back from JSON", () => {
    const clip = { shapes: [BOX, ARROW] };
    const given = [JSON.stringify(clip), "{}", "Launch plan"];

    expect(given.map((text) => CanvasClip.read(text))).toEqual([clip, undefined, undefined]);
});

test("lock a picture behind shapes", () => {
    const box = { x: 10, y: 20, width: 300, height: 200 };
    const form = { kind: "embed", width: 300, height: 200, object: PICTURE, radius: 0 };

    expect(CanvasClip.backdrop("screen", PICTURE, box)).toEqual({
        ...BOX,
        id: "screen",
        x: 10,
        y: 20,
        isLocked: true,
        form: CanvasForm.parse(form),
    });
});
