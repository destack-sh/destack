import { present } from "@destack/schema";
import type { NumberFormat } from "./format.ts";

/** The format of a number of bytes, which a locale writes in its largest whole unit. */
export const BYTES: NumberFormat = { style: "unit", unit: "byte" };

/** The units a size is written in, each a thousand of the one before. */
const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** How many of a unit make the next. */
const STEP = 1000;

/** The writing of sizes in bytes. */
export const ByteSize = {
    /** Scale a number of bytes to its largest whole unit, such as 2.4 MB. */
    scale(
        value: number,
        options: Intl.NumberFormatOptions | undefined,
    ): { readonly amount: number; readonly format: Intl.NumberFormatOptions | undefined } {
        // return a number with another unit as it is
        if (options?.unit !== "byte" || options.unitDisplay !== undefined) {
            return { amount: value, format: options };
        }

        // find the first unit below the next
        const last = UNITS.length - 1;
        const at = UNITS.findIndex(
            (_, place) => place === last || rounded(value / STEP ** place, place) < STEP,
        );
        const unit = present(UNITS[at], `the size unit at ${at}`);

        return {
            amount: rounded(value / STEP ** at, at),
            format: {
                style: "unit",
                unit,
                unitDisplay: at === 0 ? "long" : "short",
                maximumFractionDigits: at === 0 ? 0 : 1,
            },
        };
    },
};

/** Round a size whole in bytes, and to a tenth in larger units. */
function rounded(size: number, place: number): number {
    return place === 0 ? Math.round(size) : Math.round(size * 10) / 10;
}
