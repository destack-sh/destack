import { schema } from "@destack/schema";

/** A share of an image's side. */
const Share = schema.number().min(0).max(1);

/** The part of an image that shows, in shares of its width and height from its top left. */
const imageCrop = schema
    .object({
        /** Its left edge. */
        x: Share,
        /** Its top edge. */
        y: Share,
        /** Its width. */
        width: Share.positive(),
        /** Its height. */
        height: Share.positive(),
    })
    .readonly();
/** The part of an image that shows, in shares of its width and height from its top left. */
export type ImageCrop = schema.Infer<typeof imageCrop>;
/** The whole of an image. */
const WHOLE: ImageCrop = { x: 0, y: 0, width: 1, height: 1 };

/** The part of an image that shows, in shares of its width and height from its top left. */
export const ImageCrop = Object.assign(imageCrop, {
    /** The whole image. */
    whole: WHOLE,

    /** Report whether a crop shows the whole image. */
    isWhole({ x, y, width, height }: ImageCrop): boolean {
        return x === 0 && y === 0 && width === 1 && height === 1;
    },
});
