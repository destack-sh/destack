/** The error correction codewords of each block at level M, by version from 1 (ISO/IEC 18004). */
const CORRECTION = [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28,
    28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
] as const;

/** The number of blocks at level M, by version from 1 (ISO/IEC 18004). */
const BLOCKS = [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25,
    26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
] as const;

/** The first version whose text length takes 16 bits instead of 8. */
const LONG_VERSION = 10;

/** The first version with its number written beside the finders. */
const NUMBERED_VERSION = 7;

/** The indicator of the byte mode, four bits. */
const BYTE_MODE = 0b0100;

/** The codewords that fill the space after the text. */
const PADDING = [0xec, 0x11] as const;

/** The polynomial of the field of 256 elements that the correction calculates in. */
const FIELD_POLYNOMIAL = 0x11d;

/** The polynomial that corrects the format's five bits, and the mask over the format. */
const FORMAT = { polynomial: 0x537, degree: 10, mask: 0x5412 } as const;

/** The polynomial that corrects the version's six bits. */
const VERSION = { polynomial: 0x1f25, degree: 12 } as const;

/** Whether a mask flips a module, by the mask's number. */
const MASKS: readonly ((x: number, y: number) => boolean)[] = [
    (x, y) => (x + y) % 2 === 0,
    (_x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The runs of modules a scanner takes for a finder, with light before or after them. */
const FINDER_RUNS = ["10111010000", "00001011101"] as const;

/** The modules of a QR code at correction level M (ISO/IEC 18004). */
export class QrMatrix {
    /** The number of modules on a side. */
    readonly size: number;
    /** The version, from 1 to 40, which sets the size. */
    readonly #version: number;
    /** Whether each module is dark, by row. */
    readonly #dark: boolean[];
    /** Whether each module belongs to a pattern instead of the text, by row. */
    readonly #reserved: boolean[];

    /** Draw the patterns every code of a version has. */
    private constructor(version: number) {
        // set the size, and start with light modules
        this.#version = version;
        this.size = 17 + 4 * version;
        this.#dark = Array.from({ length: this.size ** 2 }, () => false);
        this.#reserved = Array.from({ length: this.size ** 2 }, () => false);
        this.#drawPatterns();
    }

    /** Encode a text in the smallest code it fits, with the mask that scans best. */
    static encode(text: string): QrMatrix {
        // find the smallest version
        const bytes = new TextEncoder().encode(text);
        const version = BLOCKS.findIndex((_, index) => bytes.length <= capacity(index + 1)) + 1;
        if (version === 0) {
            throw new RangeError(`text of ${bytes.length} bytes is too long for a QR code`);
        }

        // draw it under each mask, and take the one with the least penalty
        const codewords = interleave(pack(bytes, version), version);
        const drawn = MASKS.map((_, mask) => {
            // draw the text, then the format over the reserved modules
            const matrix = new QrMatrix(version);
            matrix.#drawText(codewords, mask);
            matrix.#drawFormat(mask);

            return { matrix, penalty: matrix.#penalty() };
        });

        return drawn.reduce((best, each) => (each.penalty < best.penalty ? each : best)).matrix;
    }

    /** Read whether a module is dark. */
    isDark(x: number, y: number): boolean {
        return this.#dark[y * this.size + x] === true;
    }

    /** Set a module of a pattern. */
    #reserve(x: number, y: number, isDark: boolean): void {
        this.#dark[y * this.size + x] = isDark;
        this.#reserved[y * this.size + x] = true;
    }

    /** Draw the timing lines, the finders, the alignment marks and the version. */
    #drawPatterns(): void {
        // draw the timing lines
        const { size } = this;
        for (let index = 0; index < size; index += 1) {
            this.#reserve(6, index, index % 2 === 0);
            this.#reserve(index, 6, index % 2 === 0);
        }

        // draw the finders with the light line around them
        for (const [left, top] of [
            [3, 3],
            [size - 4, 3],
            [3, size - 4],
        ] as const) {
            this.#drawSquares(left, top, 4);
        }

        // draw the alignment marks away from the finders
        const centers = alignments(this.#version);
        const last = centers.length - 1;
        for (const [row, y] of centers.entries()) {
            for (const [column, x] of centers.entries()) {
                const isAtFinder =
                    (row === 0 && column === 0) ||
                    (row === 0 && column === last) ||
                    (row === last && column === 0);
                if (!isAtFinder) {
                    this.#drawSquares(x, y, 2);
                }
            }
        }

        // reserve the format, and write the version of a large code
        this.#drawFormat(0);
        if (this.#version >= NUMBERED_VERSION) {
            const bits = corrected(this.#version, VERSION.polynomial, VERSION.degree);
            for (let index = 0; index < 18; index += 1) {
                const isDark = ((bits >>> index) & 1) === 1;
                const near = Math.floor(index / 3);
                const far = size - 11 + (index % 3);
                this.#reserve(far, near, isDark);
                this.#reserve(near, far, isDark);
            }
        }
    }

    /** Draw nested squares around a center: dark, light, dark, and light out to a finder's edge. */
    #drawSquares(centerX: number, centerY: number, radius: number): void {
        for (let y = centerY - radius; y <= centerY + radius; y += 1) {
            for (let x = centerX - radius; x <= centerX + radius; x += 1) {
                const distance = Math.max(Math.abs(x - centerX), Math.abs(y - centerY));
                const isDark = radius === 2 ? distance !== 1 : distance !== 2 && distance !== 4;
                if (x >= 0 && x < this.size && y >= 0 && y < this.size) {
                    this.#reserve(x, y, isDark);
                }
            }
        }
    }

    /** Write the level and the mask twice, around the finders. */
    #drawFormat(mask: number): void {
        // correct the five bits, level M being zero
        const { size } = this;
        const bits = corrected(mask, FORMAT.polynomial, FORMAT.degree) ^ FORMAT.mask;
        const isDark = (index: number) => ((bits >>> index) & 1) === 1;

        // write them around the first finder, past the timing lines
        for (let index = 0; index < 15; index += 1) {
            if (index < 8) {
                this.#reserve(8, index < 6 ? index : index + 1, isDark(index));
            } else {
                this.#reserve(index === 8 ? 7 : 14 - index, 8, isDark(index));
            }
        }

        // write them again beside the other two
        for (let index = 0; index < 15; index += 1) {
            if (index < 8) {
                this.#reserve(size - 1 - index, 8, isDark(index));
            } else {
                this.#reserve(8, size - 15 + index, isDark(index));
            }
        }
        this.#reserve(8, size - 8, true);
    }

    /** Write codewords up and down in columns of two from the right, under a mask. */
    #drawText(codewords: readonly number[], mask: number): void {
        // start at the last column
        const { size } = this;
        const isFlipped = MASKS[mask];
        let bit = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            // skip the timing line's column
            if (right === 6) {
                right = 5;
            }

            // write each free module of the two columns
            const isUpward = ((right + 1) & 2) === 0;
            for (let step = 0; step < size; step += 1) {
                const y = isUpward ? size - 1 - step : step;
                for (const x of [right, right - 1]) {
                    const index = y * size + x;
                    if (this.#reserved[index] !== true) {
                        const codeword = codewords[bit >>> 3] ?? 0;
                        const isSet = ((codeword >>> (7 - (bit & 7))) & 1) === 1;
                        this.#dark[index] = isSet !== isFlipped?.(x, y);
                        bit += 1;
                    }
                }
            }
        }
    }

    /** Count what makes the code hard to scan: runs, blocks, false finders and an uneven share. */
    #penalty(): number {
        // read the rows and the columns
        const sides = Array.from({ length: this.size }, (_, index) => index);
        const rows = sides.map((y) => sides.map((x) => (this.isDark(x, y) ? "1" : "0")).join(""));
        const columns = sides.map((x) => rows.map((row) => row.charAt(x)).join(""));

        // count long runs and false finders
        let penalty = 0;
        for (const line of [...rows, ...columns]) {
            for (const [run] of line.matchAll(/0{5,}|1{5,}/gu)) {
                penalty += run.length - 2;
            }
            for (const run of FINDER_RUNS) {
                for (let at = line.indexOf(run); at !== -1; at = line.indexOf(run, at + 1)) {
                    penalty += 40;
                }
            }
        }

        // count blocks of one color
        for (let y = 1; y < this.size; y += 1) {
            for (let x = 1; x < this.size; x += 1) {
                const isDark = this.isDark(x, y);
                const isBlock =
                    this.isDark(x - 1, y) === isDark &&
                    this.isDark(x, y - 1) === isDark &&
                    this.isDark(x - 1, y - 1) === isDark;
                penalty += isBlock ? 3 : 0;
            }
        }

        // count each twentieth the dark share is away from half
        const share = this.#dark.filter(Boolean).length / this.#dark.length;

        return penalty + 10 * Math.floor(Math.abs(share - 0.5) * 20);
    }
}

/** Count the codewords of a version, text and correction together. */
function codewordsOf(version: number): number {
    // subtract the patterns from the modules
    const marks = version === 1 ? 0 : Math.floor(version / 7) + 2;
    const modules = (16 * version + 128) * version + 64;
    const alignment = version === 1 ? 0 : (25 * marks - 10) * marks - 55;
    const numbered = version >= NUMBERED_VERSION ? 36 : 0;

    return Math.floor((modules - alignment - numbered) / 8);
}

/** Read how a version splits its codewords into blocks. */
function layout(version: number): { readonly blocks: number; readonly correction: number } {
    return { blocks: BLOCKS[version - 1] ?? 0, correction: CORRECTION[version - 1] ?? 0 };
}

/** Count the codewords of a version for its text. */
function textCodewords(version: number): number {
    const { blocks, correction } = layout(version);

    return codewordsOf(version) - blocks * correction;
}

/** Count the bytes of text a version fits, besides the mode and the length. */
function capacity(version: number): number {
    return textCodewords(version) - (version >= LONG_VERSION ? 3 : 2);
}

/** Write bytes as a version's codewords: the mode, the length, the bytes and the padding. */
function pack(bytes: Uint8Array, version: number): readonly number[] {
    // write the mode, the length, the bytes and the end in halves of a codeword
    const { length } = bytes;
    const counted = version >= LONG_VERSION ? [length >>> 8, length & 0xff] : [length];
    const written = [...counted, ...bytes].flatMap((each) => [each >>> 4, each & 15]);
    const all = [BYTE_MODE, ...written, 0];

    // join two halves each, and fill the rest
    const codewords = Array.from(
        { length: all.length / 2 },
        (_, index) => ((all[2 * index] ?? 0) << 4) | (all[2 * index + 1] ?? 0),
    );
    const free = textCodewords(version) - codewords.length;

    return [
        ...codewords,
        ...Array.from({ length: free }, (_, index) => PADDING[index % 2 === 0 ? 0 : 1]),
    ];
}

/** Split codewords into blocks, correct each, and take one codeword of each block in turn. */
function interleave(codewords: readonly number[], version: number): readonly number[] {
    // split them, the later blocks one longer
    const { blocks: count, correction } = layout(version);
    const short = Math.floor(codewords.length / count);
    const long = codewords.length % count;
    const generator = divisor(correction);
    const starts = Array.from(
        { length: count + 1 },
        (_, index) => index * short + Math.max(0, index - (count - long)),
    );
    const blocks = starts.slice(0, count).map((start, index) => {
        return codewords.slice(start, starts[index + 1]);
    });
    const corrections = blocks.map((block) => remainder(block, generator));

    return [...turns(blocks, short + 1), ...turns(corrections, correction)];
}

/** Take one codeword of each block in turn, skipping a block that ended. */
function turns(blocks: readonly (readonly number[])[], length: number): readonly number[] {
    return Array.from({ length }, (_, index) =>
        blocks.flatMap((block) => block.slice(index, index + 1)),
    ).flat();
}

/** Place the centers of a version's alignment marks on each side. */
function alignments(version: number): readonly number[] {
    // place none in the smallest code
    if (version === 1) {
        return [];
    }

    // place them evenly from the far side, the first at the timing line
    const count = Math.floor(version / 7) + 2;
    const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
    const last = 4 * version + 10;

    return [
        6,
        ...Array.from({ length: count - 1 }, (_, index) => last - index * step).toReversed(),
    ];
}

/** Append the remainder of a value by a polynomial of bits (BCH code). */
function corrected(value: number, polynomial: number, degree: number): number {
    let rest = value;
    for (let index = 0; index < degree; index += 1) {
        rest = (rest << 1) ^ ((rest >>> (degree - 1)) * polynomial);
    }

    return (value << degree) | rest;
}

/** Multiply two elements of the field of 256. */
function multiply(left: number, right: number): number {
    let product = 0;
    for (let bit = 7; bit >= 0; bit -= 1) {
        product = (product << 1) ^ ((product >>> 7) * FIELD_POLYNOMIAL);
        product ^= ((right >>> bit) & 1) * left;
    }

    return product;
}

/** Write the Reed-Solomon divisor of a degree, without its leading one. */
function divisor(degree: number): readonly number[] {
    // multiply the terms of each power of two below the degree
    let result: readonly number[] = [...Array.from({ length: degree - 1 }, () => 0), 1];
    let root = 1;
    for (let index = 0; index < degree; index += 1) {
        result = shifted(result, root);
        root = multiply(root, 2);
    }

    return result;
}

/** Divide codewords by a Reed-Solomon divisor, answering the remainder that corrects them. */
function remainder(codewords: readonly number[], generator: readonly number[]): readonly number[] {
    // divide them one codeword at a time
    let rest: readonly number[] = generator.map(() => 0);
    for (const codeword of codewords) {
        rest = shifted(rest, codeword ^ (rest[0] ?? 0), generator);
    }

    return rest;
}

/** Shift terms by one, and add others multiplied by a factor, the terms themselves by default. */
function shifted(
    terms: readonly number[],
    factor: number,
    added: readonly number[] = terms,
): readonly number[] {
    return added.map((each, at) => multiply(each, factor) ^ (terms[at + 1] ?? 0));
}
