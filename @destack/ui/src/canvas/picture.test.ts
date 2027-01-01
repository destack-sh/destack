import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { CanvasPicture, LEAST_SIDE } from "./picture.ts";
import { type CanvasHandle } from "./state.ts";
import { CanvasForm, CanvasStyle } from "./shape.ts";

/** The file of a picture. */
const object = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000001",
    type: "file",
    scope: "space-01996ab0-0000-7000-8000-000000000320",
    id: "file-01996ab0-0000-7000-8000-000000000002",
});

/** A picture of 400 by 200 pixels, shown whole at half its size. */
const SIZE = { width: 400, height: 200 };

/** The rounding of sums of fractions, in canvas pixels. */
const ERROR = 1e-6;

/** Read a picture in a box, whole and upright by default. */
function pictureOf(change: object = {}, box = { x: 10, y: 20, width: 200, height: 100 }) {
    const { width, height } = box;
    const form = CanvasForm.parse({ kind: "embed", width, height, object, ...change });
    if (form.kind !== "embed") {
        throw new TypeError("a picture is an embed");
    }

    // draw it at its box
    const shape = {
        id: "picture",
        parent: null,
        x: box.x,
        y: box.y,
        rotation: 0,
        isLocked: false,
        style: CanvasStyle.parse({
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
        }),
        label: "",
        form,
    };

    return new CanvasPicture(shape, form, box, SIZE);
}

test("cut a side, and mirror the part of a mirrored picture", () => {
    const [plain, mirrored] = [false, true].map((isMirrored) =>
        pictureOf({ isMirrored }).cut("right", { x: 60, y: 0 }),
    );
    const box = { x: 10, y: 20, width: 50, height: 100 };

    expect([plain, mirrored]).toEqual([
        { box, crop: { x: 0, y: 0, width: 0.25, height: 1 } },
        { box, crop: { x: 0.75, y: 0, width: 0.25, height: 1 } },
    ]);
});

test("slide a picture up to its edges", () => {
    // show the right half, and pull the picture right by a quarter and by far too much
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const picture = pictureOf({ crop: { x: 0.5, y: 0, width: 0.5, height: 1 } }, box);

    expect([
        picture.whole,
        picture.slide({ x: 50, y: 9 }),
        picture.slide({ x: 999, y: 0 }),
    ]).toEqual([
        { x: -100, y: 0, width: 200, height: 100 },
        { box, crop: { x: 0.25, y: 0, width: 0.5, height: 1 } },
        { box, crop: { x: 0, y: 0, width: 0.5, height: 1 } },
    ]);
});

test("cut the part a box of another ratio covers", () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const { crop, whole } = pictureOf({}, box);

    expect({ crop, whole }).toEqual({
        crop: { x: 0.25, y: 0, width: 0.5, height: 1 },
        whole: { x: -50, y: 0, width: 200, height: 100 },
    });
});

test("keep the picture in place through many cuts", () => {
    // drag every side and corner in turn, to places in and far outside the picture
    const sides: readonly CanvasHandle[] = [
        "top",
        "right",
        "bottom",
        "left",
        "top-left",
        "top-right",
        "bottom-left",
        "bottom-right",
    ];
    const cuts = Array.from({ length: 200 }, (_, index) => ({
        side: present(sides[index % sides.length], "a side"),
        point: { x: ((index * 137) % 700) - 250, y: ((index * 89) % 500) - 200 },
    }));

    // cut from where the last one ended, and read each that moves the picture or leaves it
    const wrong = [false, true].flatMap((isMirrored) => {
        let picture = pictureOf({ isMirrored });
        const { whole } = picture;

        return cuts.filter(({ side, point }) => {
            const { box, crop } = picture.cut(side, point);
            picture = pictureOf({ isMirrored, crop }, { ...box });
            const moved = Math.hypot(
                picture.whole.x - whole.x,
                picture.whole.y - whole.y,
                picture.whole.width - whole.width,
            );
            const isInside =
                box.x >= whole.x - ERROR &&
                box.y >= whole.y - ERROR &&
                box.x + box.width <= whole.x + whole.width + ERROR &&
                box.y + box.height <= whole.y + whole.height + ERROR;

            return moved > ERROR || !isInside || Math.min(box.width, box.height) < LEAST_SIDE;
        });
    });

    expect(wrong).toEqual([]);
});
