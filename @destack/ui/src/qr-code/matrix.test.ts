import { expect, test } from "@destack/test";
import { QrMatrix } from "./matrix.ts";

test("encode a text as the modules a scanner reads", () => {
    // draw the smallest code, which a barcode reader read back as the text
    const matrix = QrMatrix.encode("Destack");
    const sides = Array.from({ length: matrix.size }, (_, index) => index);
    const rows = sides.map((y) => sides.map((x) => (matrix.isDark(x, y) ? "#" : ".")).join(""));
    expect(rows).toEqual([
        "#######.#.###.#######",
        "#.....#.###.#.#.....#",
        "#.###.#.#..#..#.###.#",
        "#.###.#..##...#.###.#",
        "#.###.#.#.###.#.###.#",
        "#.....#.......#.....#",
        "#######.#.#.#.#######",
        "..........#..........",
        "#..######.##.#..#.###",
        ".#####.#.#.###..###..",
        "###.#.#.#..##..#..###",
        ".###.#.####.####..#..",
        ".###..##.#######....#",
        "........#.#.###.#.###",
        "#######.####....##...",
        "#.....#.###...##.###.",
        "#.###.#.##...###...##",
        "#.###.#.###.###...#..",
        "#.###.#....###..#####",
        "#.....#....##..#.####",
        "#######.##..##.##....",
    ]);
});

test("grow with the text and refuse one that fits no code", () => {
    // take the first size past each limit of level M (ISO/IEC 18004)
    const sizes = [14, 15, 180, 181, 2331].map(
        (length) => QrMatrix.encode("x".repeat(length)).size,
    );
    expect(sizes).toEqual([21, 25, 53, 57, 177]);
    expect(() => QrMatrix.encode("x".repeat(2332))).toThrow(
        new RangeError("text of 2332 bytes is too long for a QR code"),
    );
});
