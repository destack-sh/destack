import { fileURLToPath } from "node:url";
import { join } from "node:path";
import sharp from "sharp";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { RULES } from "../core/rule/rule.ts";
import { Figure } from "../path/path.ts";
import { IconDrawing } from "./icon.ts";
import { IconLibrary } from "../library/library.ts";
import { FILES } from "../sheet/files.ts";
import { type IconSourceTierName, IconTier } from "./tier.ts";

/** The package's source directory, holding one directory per icon tier. */
const SOURCE = fileURLToPath(new URL("../", import.meta.url));

/** The pixel size the ink is measured at, the smallest an interface icon draws at. */
const SIZE = 16;

/** The stroke at 16px in screen pixels, where each non-scaling stroke stays. */
const STROKE = 1.25;

/** The padding every shape stays inside, in units of the 24 grid. */
const PADDING = 2;

/** The least and most ink at 16px per tier, as shares of the icon's square. */
const INK = {
    /** A one-arc wifi level at 2.9%, a dense 3x3 grid at 36%. */
    core: { least: 0.025, most: 0.36 },

    /** App marks have one small solid, and no mark is inkier than the inkiest core icon. */
    app: { least: 0.1, most: 0.36 },
} as const;

/** The tiers in a fixed order. */
const TIERS: readonly IconSourceTierName[] = ["core", "app"];

/** Read every source's name and text in a tier, in name order. */
async function sources(
    tier: IconSourceTierName,
): Promise<readonly (readonly [name: string, source: string])[]> {
    const { files } = testHost();
    const drawings = join(SOURCE, tier, "drawing");
    const entries = await files.readDirectory(drawings);
    const names = entries
        .map((entry) => entry.name)
        .filter((file) => file.endsWith(".svg"))
        .map((file) => file.slice(0, -".svg".length))
        .toSorted();

    return Promise.all(
        names.map(
            async (name) =>
                [name, await files.readTextFile(join(drawings, `${name}.svg`))] as const,
        ),
    );
}

/** Draw every icon's outline in a tier, in name order. */
async function outlines(
    tier: IconSourceTierName,
): Promise<readonly (readonly [name: string, drawing: IconDrawing])[]> {
    return [...(await IconTier.read(tier, testHost().files)).outlines];
}

/** Measure each icon of a tier at 16px and list those outside the tier's band. */
async function outsideBand(
    tier: IconSourceTierName,
): Promise<readonly (readonly [tier: IconSourceTierName, name: string, ink: number])[]> {
    // draw every icon at 16px on a square sheet, under the renderer's 32767px side
    const icons = await outlines(tier);
    const columns = Math.ceil(Math.sqrt(icons.length));
    const rows = Math.ceil(icons.length / columns);
    const cells = icons.map(
        ([, drawing], index) =>
            `<svg x="${String((index % columns) * SIZE)}" y="${String(Math.floor(index / columns) * SIZE)}" width="${String(SIZE)}" height="${String(SIZE)}" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="${String(STROKE)}" color="#000">${drawing.body}</svg>`,
    );
    const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(columns * SIZE)}" height="${String(rows * SIZE)}">${cells.join("")}</svg>`;
    const { data, info } = await sharp(Buffer.from(sheet))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    // share each cell's coverage, from its pixels' alpha
    const inks = icons.map(([name], index) => {
        const left = (index % columns) * SIZE;
        const top = Math.floor(index / columns) * SIZE;
        let alpha = 0;
        for (let y = top; y < top + SIZE; y++) {
            for (let x = left; x < left + SIZE; x++) {
                alpha += data[(y * info.width + x) * 4 + 3] ?? 0;
            }
        }

        return [name, alpha / 255 / (SIZE * SIZE)] as const;
    });

    // list the icons outside the band
    const band = INK[tier];

    return inks
        .filter(([, ink]) => ink < band.least || ink > band.most)
        .map(([name, ink]) => [tier, name, ink] as const);
}

test("draw an icon for each source and each rule", async () => {
    for (const tier of TIERS) {
        // draw exactly the sources and the rules, no icon having both
        const drawn = await sources(tier);
        const rules = tier === "core" ? [...RULES.keys()] : [];
        const generated = await outlines(tier);
        expect(drawn.map(([name]) => name).filter((name) => rules.includes(name))).toEqual([]);
        expect(generated.map(([name]) => name)).toEqual(
            [...drawn.map(([name]) => name), ...rules].toSorted(),
        );

        // draw each source as it reads
        const bySource = drawn.map(([name, source]) => [name, IconDrawing.read(source)] as const);
        expect(generated.filter(([name]) => !rules.includes(name))).toEqual(bySource);
    }
});

test("write each sheet's files as its tier draws them", async () => {
    // draw the tiers and read the committed files
    const { files } = testHost();
    const core = await IconTier.read("core", files);
    const app = await IconTier.read("app", files);
    const sheets = IconTier.files(core, app, IconTier.flags());
    const read = async (sheet: string) => files.readTextFile(join(SOURCE, "sheet", `${sheet}.ts`));

    // find each file as the generator writes it
    expect([...sheets.keys()]).toEqual(Object.keys(FILES));
    for (const [sheet, drawings] of sheets) {
        expect(await read(sheet)).toEqual(IconTier.sheet(drawings));
    }
});

test("locate each icon's symbol in its sheet by its name", async () => {
    // load each sheet and read a core, a filled, an app, a filled app icon's and a flag's symbol from it
    const library = new IconLibrary([]);
    const located = await Promise.all(
        (["nut", "fill/nut", "app/tasks", "fill/app/tasks", "flag/ch"] as const).map(
            async (each) => {
                const { sheet, id } = IconDrawing.locate(each);
                await library.load(each);

                return [sheet, id, library.symbol(each).split(">")[0]];
            },
        ),
    );

    expect(located).toEqual([
        ["core", "nut", '<symbol id="nut" viewBox="0 0 24 24"'],
        ["fill", "nut", '<symbol id="nut" viewBox="0 0 24 24"'],
        ["app", "tasks", '<symbol id="tasks" viewBox="0 0 24 24"'],
        ["fill", "app/tasks", '<symbol id="app/tasks" viewBox="0 0 24 24"'],
        ["flag", "ch", '<symbol id="ch" viewBox="0 0 24 24"'],
    ]);
});

test("keep each icon inside the padding", async () => {
    // list the icons whose shapes reach into the padding, with how far
    const outside = (await Promise.all(TIERS.map(async (tier) => outlines(tier))))
        .flat()
        .map(([name, drawing]) => {
            const bounds = Figure.read(drawing.body).shapes.map((shape) => shape.path.bounds());
            const reach = Math.max(
                ...bounds.map(([left, top, right, bottom]) =>
                    Math.max(
                        PADDING - left,
                        PADDING - top,
                        right - (24 - PADDING),
                        bottom - (24 - PADDING),
                    ),
                ),
            );

            return [name, Math.round(reach * 100) / 100] as const;
        })
        .filter(([, reach]) => reach > 0.05);
    expect(outside).toEqual([]);
});

test("ink each icon within its tier's band", async () => {
    // list the icons outside their band, with their tier and ink
    const outside = (await Promise.all(TIERS.map(async (tier) => outsideBand(tier)))).flat();
    expect(outside).toEqual([]);
});

test("cut only out of a drawn core icon with a body", async () => {
    // list the drawn icons that cut details out of a body they lack
    const broken = (await sources("core"))
        .filter(([, source]) => {
            const { shapes } = Figure.read(IconDrawing.strip(source));

            return (
                shapes.some((shape) => shape.fill === "cut") &&
                !shapes.some((shape) => shape.fill === "body" || shape.fill === "apart")
            );
        })
        .map(([name]) => name);
    expect(broken).toEqual([]);
});

test("fill a body, mask its cuts out and keep its other shapes", () => {
    // fill the house's walls and roof, cut its door out, leave its eaves
    const figure = Figure.read(
        '<path d="M5 9L12 3L19 9V21H5Z" data-fill="body"/><path d="M10 21V16H14V21" data-fill="cut"/><path d="M3 10.5L5 9"/>',
    );
    expect(figure.filled("cut-house")).toEqual(
        '<mask id="cut-house" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path d="M10 21L10 16L14 16L14 21" stroke="#000"/></mask><g mask="url(#cut-house)"><path d="M5 9L12 3L19 9L19 21L5 21L5 9Z" fill="currentColor"/></g><path d="M3 10.5L5 9"/>',
    );

    // fill a wheel apart from its car, with a gap one stroke wide around it
    const car = Figure.read(
        '<path d="M3 17V11H21V17Z" data-fill="body"/><path d="M9 17A2 2 0 1 1 5 17A2 2 0 1 1 9 17Z" data-fill="apart"/>',
    );
    expect(car.filled("cut-car")).toEqual(
        '<mask id="cut-car" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path d="M9 17A2 2 0 1 1 5 17A2 2 0 1 1 9 17Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-car)"><path d="M3 17L3 11L21 11L21 17L3 17Z" fill="currentColor"/></g><path d="M9 17A2 2 0 1 1 5 17A2 2 0 1 1 9 17Z" fill="currentColor"/>',
    );

    // draw no filled version without a body
    expect(Figure.read('<path d="M4 12h16"/>').filled("cut-minus")).toBeUndefined();

    // refuse an unknown fill role
    expect(() => Figure.read('<path d="M4 12h16" data-fill="tint"/>')).toThrow(
        new TypeError("icon shape has unknown fill 'tint'"),
    );
});

test("read a source and refuse a stroke width or root of its own", () => {
    // read a plain source, its shapes keeping their stroke in screen pixels
    const root =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">';
    expect(IconDrawing.read(`${root}\n    <path d="M4 12h16"/>\n</svg>\n`)).toEqual({
        body: '<path vector-effect="non-scaling-stroke" d="M4 12h16"/>',
    });

    // refuse a stroke width, which the icon's size sets
    expect(() =>
        IconDrawing.read(`${root}\n    <path d="M4 12h16" stroke-width="2"/>\n</svg>\n`),
    ).toThrow(new TypeError("icon source must leave the stroke width to the root element"));

    // refuse another root element
    expect(() => IconDrawing.read('<svg viewBox="0 0 24 24"><path d="M4 12h16"/></svg>\n')).toThrow(
        new TypeError(`icon source must open with '${root}' and end with '</svg>'`),
    );
});
