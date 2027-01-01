import type { ImageCrop, ImageSize } from "@destack/object";
import type { CanvasHandle } from "./state.ts";
import type { CanvasBox, CanvasForm, CanvasPoint, CanvasShape } from "./shape.ts";

/** The least side of a drawn, resized or cropped shape, in canvas pixels. */
export const LEAST_SIDE = 8;

/** The part of a picture that shows, with the box it shows in. */
export interface CanvasCrop {
    /** The box, upright. */
    readonly box: CanvasBox;
    /** The part. */
    readonly crop: ImageCrop;
}

/** A shape that shows an image, upright: its box, and the whole image around that box. */
export class CanvasPicture implements CanvasCrop {
    /** The shape. */
    readonly shape: CanvasShape;
    /** The shape's form. */
    readonly form: Extract<CanvasForm, { readonly kind: "embed" }>;
    /** The box it shows in. */
    readonly box: CanvasBox;
    /** The part that shows in the box, which the box's ratio may cut further than stored. */
    readonly crop: ImageCrop;
    /** The box of the whole picture at the same scale. */
    readonly whole: CanvasBox;
    /** Its size in pixels. */
    readonly size: ImageSize;

    /** Measure the picture of a shape by its box and its size in pixels. */
    constructor(
        shape: CanvasShape,
        form: Extract<CanvasForm, { readonly kind: "embed" }>,
        box: CanvasBox,
        size: ImageSize,
    ) {
        // cut the longer side of the stored part, as a picture covers its box
        const { crop } = form;
        const part = { width: crop.width * size.width, height: crop.height * size.height };
        const scale = Math.max(box.width / part.width, box.height / part.height);
        const width = crop.width * Math.min(1, box.width / (part.width * scale));
        const height = crop.height * Math.min(1, box.height / (part.height * scale));
        this.crop = {
            x: crop.x + (crop.width - width) / 2,
            y: crop.y + (crop.height - height) / 2,
            width,
            height,
        };

        // place the whole picture around the box
        const [wide, tall] = [size.width * scale, size.height * scale];
        const left = form.isMirrored ? 1 - this.crop.x - width : this.crop.x;
        this.whole = {
            x: box.x - left * wide,
            y: box.y - this.crop.y * tall,
            width: wide,
            height: tall,
        };
        this.shape = shape;
        this.form = form;
        this.box = box;
        this.size = size;
    }

    /** Move a side or corner of the box to a point, within the picture. */
    cut(side: CanvasHandle, point: CanvasPoint): CanvasCrop {
        // move the sides at the handle, and leave the others
        const { box, whole } = this;
        const end = { x: box.x + box.width, y: box.y + box.height };
        const [x, y] = [Math.round(point.x), Math.round(point.y)];
        const left = side.endsWith("left") ? between(x, whole.x, end.x - LEAST_SIDE) : box.x;
        const top = side.startsWith("top") ? between(y, whole.y, end.y - LEAST_SIDE) : box.y;
        const right = side.endsWith("right")
            ? between(x, box.x + LEAST_SIDE, whole.x + whole.width)
            : end.x;
        const bottom = side.startsWith("bottom")
            ? between(y, box.y + LEAST_SIDE, whole.y + whole.height)
            : end.y;

        return this.#within({ x: left, y: top, width: right - left, height: bottom - top }, whole);
    }

    /** Move the whole picture under the box, up to its edges. */
    slide(by: CanvasPoint): CanvasCrop {
        // bound each way by the box
        const { box, whole } = this;
        const x = between(whole.x + by.x, box.x + box.width - whole.width, box.x);
        const y = between(whole.y + by.y, box.y + box.height - whole.height, box.y);

        return this.#within(box, { ...whole, x, y });
    }

    /** Read the part of the whole picture a box shows. */
    #within(box: CanvasBox, whole: CanvasBox): CanvasCrop {
        // measure it in shares, from the other side of a mirrored picture
        const left = (box.x - whole.x) / whole.width;
        const width = Math.min(1, box.width / whole.width);
        const height = Math.min(1, box.height / whole.height);
        const x = between(this.form.isMirrored ? 1 - left - width : left, 0, 1 - width);
        const y = between((box.y - whole.y) / whole.height, 0, 1 - height);

        return { box, crop: { x, y, width, height } };
    }
}

/** Bound a value by two others. */
function between(value: number, low: number, high: number): number {
    return Math.min(Math.max(value, low), high);
}
