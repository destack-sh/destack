import sharp from "sharp";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { IconTier } from "../icon/tier.ts";
import { COLOR_ICON_SKIES, ColorIcon, ICON_SKIES, type IconSky, TILE_SCALE } from "./tile.ts";

/** The pixel side each tile is measured at, fine enough to find an object's edge. */
const SIZE = 192;

/** The least contrast an object's large faces keep against the middle of its sky. */
const CONTRAST = 2;

/** The share of an object's coloured pixels below the face it is measured by. */
const FACE = 0.4;

/** The ink the pencil line and dark details draw in, which the faces leave out. */
const INK = [0x2b, 0x27, 0x42] as const;

/** How far in summed channels a pixel may stray from the ink and still count as ink. */
const INK_REACH = 48;

/** The least and most of its tile a colour icon covers, its pencil line included. */
const COVERAGE = { least: 0.17, most: 0.26 } as const;

/** The largest side an object's box takes of its tile, its pencil line included. */
const SIDE = 0.74;

/** A colour icon drawn in its tile: each pixel's colour and coverage, row by row. */
interface Cell {
    /** The icon's name. */
    readonly name: string;
    /** Read a pixel's red, green, blue and alpha. */
    readonly pixel: (x: number, y: number) => readonly [number, number, number, number];
}

/** Draw every colour icon at its tile's scale, each on its own cell of one sheet. */
async function cells(): Promise<readonly Cell[]> {
    // draw the icons on a square sheet
    const icons = [...(await IconTier.read("app", testHost().files)).colors];
    const columns = Math.ceil(Math.sqrt(icons.length));
    const rows = Math.ceil(icons.length / columns);
    const inset = 12 * (1 - TILE_SCALE);
    const drawn = icons.map(
        ([name, drawing], index) =>
            `<svg x="${String((index % columns) * SIZE)}" y="${String(Math.floor(index / columns) * SIZE)}" width="${String(SIZE)}" height="${String(SIZE)}" viewBox="0 0 24 24"><g transform="translate(${String(inset)} ${String(inset)}) scale(${String(TILE_SCALE)})">${drawing.body.replaceAll(/(id="|url\(#)/gu, `$1${name}-`)}</g></svg>`,
    );
    const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(columns * SIZE)}" height="${String(rows * SIZE)}">${drawn.join("")}</svg>`;
    const { data, info } = await sharp(Buffer.from(sheet))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    // read each cell's pixels
    return icons.map(([name], index) => {
        const left = (index % columns) * SIZE;
        const top = Math.floor(index / columns) * SIZE;

        return {
            name,
            pixel: (x, y) => {
                const at = ((top + y) * info.width + left + x) * 4;

                return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0, data[at + 3] ?? 0];
            },
        };
    });
}

/** Read the relative luminance of an sRGB colour after WCAG 2. */
function luminance(red: number, green: number, blue: number): number {
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** Read an sRGB channel's linear light after WCAG 2. */
function linear(value: number): number {
    const share = value / 255;

    return share <= 0.040_45 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
}

/** Read the relative luminance of a hex colour after WCAG 2. */
function hexLuminance(hex: string): number {
    const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) =>
        Number.parseInt(hex.slice(start, start + 2), 16),
    );

    return luminance(red, green, blue);
}

test("keep each colour icon's faces at 2:1 on its own sky", async () => {
    // list each icon whose darker large faces sit too close to its sky's middle
    const skies = new Map<string, IconSky>(Object.entries(COLOR_ICON_SKIES));
    const failing = (await cells()).flatMap((cell) => {
        const values: number[] = [];
        for (let y = 0; y < SIZE; y++) {
            for (let x = 0; x < SIZE; x++) {
                const [red, green, blue, alpha] = cell.pixel(x, y);
                const ink =
                    Math.abs(red - INK[0]) + Math.abs(green - INK[1]) + Math.abs(blue - INK[2]);
                if (alpha >= 250 && ink > INK_REACH) {
                    values.push(luminance(red, green, blue));
                }
            }
        }
        values.sort((low, high) => low - high);
        const face = values[Math.floor(values.length * FACE)] ?? 0;
        const own = skies.get(`color/${cell.name}`);
        if (own === undefined) {
            throw new TypeError(`colour icon '${cell.name}' has no sky`);
        }
        const sky = hexLuminance(own.stops[1]);
        const ratio = (Math.max(face, sky) + 0.05) / (Math.min(face, sky) + 0.05);

        return ratio < CONTRAST ? [[cell.name, Math.round(ratio * 100) / 100] as const] : [];
    });
    expect(failing).toEqual([]);
});

test("draw every colour icon at the same size in its tile", async () => {
    // list each icon whose ink or box falls outside the bands
    const outside = (await cells())
        .map((cell) => {
            let ink = 0;
            let [left, top, right, bottom] = [SIZE, SIZE, 0, 0];
            for (let y = 0; y < SIZE; y++) {
                for (let x = 0; x < SIZE; x++) {
                    const alpha = cell.pixel(x, y)[3] / 255;
                    ink += alpha;
                    if (alpha > 0.5) {
                        [left, top, right, bottom] = [
                            Math.min(left, x),
                            Math.min(top, y),
                            Math.max(right, x),
                            Math.max(bottom, y),
                        ];
                    }
                }
            }
            const share = Math.round((ink / (SIZE * SIZE)) * 1000) / 1000;
            const side = Math.round((Math.max(right - left, bottom - top) / SIZE) * 100) / 100;

            return [cell.name, share, side] as const;
        })
        .filter(
            ([, share, side]) => share < COVERAGE.least || share > COVERAGE.most || side > SIDE,
        );
    expect(outside).toEqual([]);
});

test("slice a part of a sky, kept inside it", () => {
    // take a slice around a position, and one pushed back inside at each end
    expect([
        ICON_SKIES.teal.slice(0.24).stops,
        ICON_SKIES.night.slice(0.95).stops,
        ICON_SKIES.dusk.slice(0.05).stops,
    ]).toEqual([
        ["#307c80", "#4d928e", "#6aa79c"],
        ["#315675", "#406a86", "#4f7f97"],
        ["#274b78", "#375885", "#476592"],
    ]);
});

test("find an app's colour icon by its glyph, none for another icon", () => {
    const found = (["app/notes", "list-checks"] as const).map((glyph) => ColorIcon.of(glyph));

    expect(found).toEqual([
        new ColorIcon("color/notes", COLOR_ICON_SKIES["color/notes"]),
        undefined,
    ]);
});
