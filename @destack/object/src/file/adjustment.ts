import { schema } from "@destack/schema";

/** How far a side of an image's light or color moves, from all the way down to all the way up. */
const Shift = schema.number().min(-1).max(1);

/** How an image is lit and colored, zero as it is. */
const imageAdjustment = schema
    .object({
        /** Its light, half of it at the lowest and twice of it at the highest. */
        exposure: Shift,
        /** Its contrast, half of it at the lowest and twice of it at the highest. */
        contrast: Shift,
        /** Its color, black and white at the lowest and twice of it at the highest. */
        saturation: Shift,
    })
    .readonly();
/** How an image is lit and colored, zero as it is. */
export type ImageAdjustment = schema.Infer<typeof imageAdjustment>;
/** An image as it is. */
const NONE: ImageAdjustment = { exposure: 0, contrast: 0, saturation: 0 };

/** How an image is lit and colored, zero as it is. */
export const ImageAdjustment = Object.assign(imageAdjustment, {
    /** An image as it is. */
    none: NONE,

    /** Report whether an adjustment leaves an image as it is. */
    isNone({ exposure, contrast, saturation }: ImageAdjustment): boolean {
        return exposure === 0 && contrast === 0 && saturation === 0;
    },

    /** Read the factors of an image's light, contrast and color, applied in this order. */
    factors({ exposure, contrast, saturation }: ImageAdjustment) {
        return { brightness: 2 ** exposure, contrast: 2 ** contrast, saturation: 1 + saturation };
    },
});
