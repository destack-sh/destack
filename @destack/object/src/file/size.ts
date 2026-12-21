import { present } from "@destack/schema";

/** The units a size is written in, each a thousand of the one before. */
const SIZE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** How many of a unit make the next. */
const SIZE_STEP = 1000;

/** Sizes of files in bytes. */
export const FileSize = {
    /** Write a size in its largest whole unit, like 2.4 MB. */
    write(
        bytes: number,
        write: (value: number, options: Intl.NumberFormatOptions) => string,
    ): string {
        // take the first unit below the next
        const last = SIZE_UNITS.length - 1;
        const at = SIZE_UNITS.findIndex(
            (_, place) => place === last || rounded(bytes / SIZE_STEP ** place, place) < SIZE_STEP,
        );

        return write(rounded(bytes / SIZE_STEP ** at, at), {
            style: "unit",
            unit: present(SIZE_UNITS[at], `the size unit at ${at}`),
            unitDisplay: at === 0 ? "long" : "short",
            maximumFractionDigits: at === 0 ? 0 : 1,
        });
    },
};

/** Round a size whole in bytes, and to a tenth in larger units. */
function rounded(size: number, place: number): number {
    return place === 0 ? Math.round(size) : Math.round(size * 10) / 10;
}
