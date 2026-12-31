/** The order in which the pixels of a square of four by four turn dark. */
const ORDER = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
] as const;

/** How far a pixel reaches over the next, so two dark ones show no hairline between them. */
const OVERLAP = 0.02;

/** An area of pixels, from its top left corner. */
export interface DitherArea {
    /** The left edge. */
    readonly x: number;
    /** The top edge. */
    readonly y: number;
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
    /** The side of a pixel. */
    readonly pixel: number;
}

/** The dithering that every drawing of Destack shades with: equal pixels on one grid. */
export const dither = {
    /** The pixels along a tile, the fine ones half as wide. */
    grid: {
        /** For a tile from 128 pixels. */
        fine: 64,
        /** For a smaller tile, as in an early Mac's icon. */
        medium: 32,
    },
    /** The pixels after which an even shade repeats. */
    period: ORDER.length,

    /** Outline the dark pixels of an area, given how dark it is around a pixel's middle. */
    draw(
        { x, y, width, height, pixel }: DitherArea,
        tone: (x: number, y: number) => number,
    ): string {
        // read which pixels are dark
        const columns = Math.round(width / pixel);
        const rows = Math.round(height / pixel);
        const isDark = (column: number, row: number): boolean => {
            const order = ORDER[row % ORDER.length]?.[column % ORDER.length] ?? 0;
            const middle = { x: x + (column + 0.5) * pixel, y: y + (row + 0.5) * pixel };

            return column < columns && tone(middle.x, middle.y) > (order + 0.5) / ORDER.length ** 2;
        };

        // join the dark pixels of each row
        let path = "";
        for (let row = 0; row < rows; row += 1) {
            let start: number | undefined;
            for (let column = 0; column <= columns; column += 1) {
                // start a run
                if (isDark(column, row)) {
                    start ??= column;
                }
                // end it
                else if (start !== undefined) {
                    const left = round(x + start * pixel);
                    const across = round((column - start) * pixel + OVERLAP);
                    const down = round(pixel + OVERLAP);
                    path += `M${left} ${round(y + row * pixel)}h${across}v${down}h${-across}Z`;
                    start = undefined;
                }
            }
        }

        return path;
    },
} as const;

/** Round a length to the thousandth, which no screen shows. */
function round(length: number): number {
    return Math.round(length * 1000) / 1000;
}
