import { BunEnvironment } from "@destack/environment/bun";
import { brand } from "@destack/theme/brand.stylex";
import { planet, type PlanetSize } from "@destack/theme/planet";
import { DUNE } from "./banner/dune.ts";

/** The corner radius of a rounded tile on the 32 grid. */
const CORNER = 7;

/** The corner radius of a macOS tile on the 32 grid: 185 of its 824 pixels. */
const MACOS_CORNER = 7.18;

/** The room around a macOS tile on the 32 grid: 100 of 1024 pixels. */
const MACOS_ROOM = 3.88;

/** The tile's color in a dark browser, one step lighter than the browser's own tabs. */
const DUSK = "#24224a";

/** The icon sizes to render, the 1024 one without a size suffix. */
const ICON_SIZES = [180, 256, 512, 1024];

/** The files of a macOS icon set, with their pixels and the drawing that reads at their size. */
const MACOS_FILES: readonly (readonly [file: string, pixels: number, size: PlanetSize])[] = [
    ["icon_16x16", 16, "tiny"],
    ["icon_16x16@2x", 32, "tiny"],
    ["icon_32x32", 32, "small"],
    ["icon_32x32@2x", 64, "medium"],
    ["icon_128x128", 128, "large"],
    ["icon_128x128@2x", 256, "large"],
    ["icon_256x256", 256, "large"],
    ["icon_256x256@2x", 512, "large"],
    ["icon_512x512", 512, "large"],
    ["icon_512x512@2x", 1024, "large"],
];

/** The social layouts at their upload size, each with the corner and width of its frame. */
const BANNERS = [
    { name: "og", width: 1200, height: 630, frame: [150, 100, 1300] },
    { name: "github-social", width: 1280, height: 640, frame: [150, 110, 1300] },
    { name: "x-header", width: 1500, height: 500, frame: [-60, 165, 1640] },
    { name: "linkedin-company", width: 1128, height: 188, frame: [-420, 226, 2560] },
    { name: "linkedin-profile", width: 1584, height: 396, frame: [-200, 200, 1960] },
] as const;

/** A social layout. */
type Banner = (typeof BANNERS)[number];

/** A release channel with an icon of its own. */
type Channel = "" | "-local";

/** The planet of each channel: the orange one, and a violet one for the local universe. */
const PLANETS: Readonly<Record<Channel, { readonly globe: string; readonly night: string }>> = {
    "": { globe: brand.signal, night: brand.shadow },
    "-local": { globe: "#9b7bea", night: "#4d3596" },
};

/** The system's files and processes this script works with. */
const { files, process } = BunEnvironment.system;

/** The brand package's directory, where every source and output lies. */
const directory = import.meta.dirname;

/** The desktop's native directory, which compiles its own copies of the artwork. */
const DESKTOP = `${directory}/../../@destack/desktop/native`;

/** The phone app's asset catalog, which compiles its own copies of the artwork. */
const MOBILE = `${directory}/../../@destack/mobile/apple/App/Assets.xcassets`;

/** The scales phones draw at. */
const MOBILE_SCALES = [1, 2, 3] as const;

/** The widths of the planet and the wordmark on the phone's sign-in, in points. */
const MOBILE_WIDTHS = { planet: 240, wordmark: 200 } as const;

/** The company page's directory, which serves a copy of the icon. */
const COMPANY = `${directory}/../company/public`;

/** The public files of the site, whose icon heads every email. */
const SITE = `${directory}/../site/public`;

/** Run a program, failing with what it printed. */
async function run(words: readonly string[]): Promise<void> {
    const { code, stderr } = await process.run([...words]);
    if (code !== 0) {
        const message = new TextDecoder().decode(stderr).trim();
        throw new Error(`could not run '${words.join(" ")}': ${message}`);
    }
}

/** Render an SVG document to a PNG of a width. */
async function render(svg: string, output: string, width: number): Promise<void> {
    // write the drawing beside its output for as long as it renders
    const source = `${output}.svg`;
    await files.writeTextFile(source, svg);
    await run(["rsvg-convert", "-w", String(width), "-o", output, source]);
    await files.remove(source);
}

/** Draw a channel's tile with the planet on it. */
function tile(channel: Channel, size: PlanetSize, corner: number, room = 0): string {
    // leave the room around the tile clear
    const side = 32 + 2 * room;
    const { globe, night } = PLANETS[channel];
    const isDithered = size === "large" || size === "medium";
    const colors = { ring: brand.cream, globe, night: isDithered ? null : night };
    const mark = planet.draw({ size, place: "tile", state: "whole", ...colors, id: "mark" });

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-room} ${-room} ${side} ${side}">
  <rect width="32" height="32" rx="${corner}" fill="${brand.space}"/>
  ${mark}
</svg>
`;
}

/** Draw a channel's square and rounded icons, and render them at each size. */
async function generateIcon(channel: Channel): Promise<void> {
    // draw the square icon large, and the rounded one for the menus and pages that show it small
    const icon = `${directory}/icon/icon${channel}`;
    await files.writeTextFile(`${icon}.svg`, tile(channel, "large", 0));
    await files.writeTextFile(`${icon}-rounded.svg`, tile(channel, "small", CORNER));

    // render both at each size
    for (const pixels of ICON_SIZES) {
        const suffix = pixels === 1024 ? "" : `-${pixels}`;
        await render(tile(channel, "large", 0), `${icon}${suffix}.png`, pixels);
        await render(tile(channel, "large", CORNER), `${icon}-rounded${suffix}.png`, pixels);
    }
}

/** Render a channel's macOS icon and its container, each size with its own drawing. */
async function generateMacosIcon(channel: Channel): Promise<void> {
    // render every file of the icon set
    const icon = `${directory}/icon/icon${channel}`;
    const iconset = `${icon}.iconset`;
    await files.mkdir(iconset, { recursive: true });
    for (const [file, pixels, size] of MACOS_FILES) {
        const svg = tile(channel, size, MACOS_CORNER, MACOS_ROOM);
        await render(svg, `${iconset}/${file}.png`, pixels);
    }

    // pack the set, and render the icon alone
    await run(["iconutil", "-c", "icns", "-o", `${icon}.icns`, iconset]);
    await files.remove(iconset, { recursive: true });
    await render(tile(channel, "large", MACOS_CORNER, MACOS_ROOM), `${icon}-macos.png`, 1024);
}

/** Copy the desktop's icons, and render its tray's glyph for the system to tint. */
async function generateDesktop(): Promise<void> {
    // copy the icons its executable compiles
    await files.copyFile(`${directory}/icon/icon-rounded-512.png`, `${DESKTOP}/icon.png`);
    await files.copyFile(`${directory}/icon/icon.icns`, `${DESKTOP}/icon.icns`);

    // render the glyph in black alone
    const ink = "#000";
    const glyph = planet.draw({
        size: "tiny",
        place: "tile",
        state: "whole",
        ring: ink,
        globe: ink,
        night: ink,
        id: "mark",
    });
    const tray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${glyph}</svg>`;
    await render(tray, `${DESKTOP}/icons/tray.png`, 44);
}

/** Render an image of the phone app at each scale. */
async function generateMobileImage(name: string, svg: string, points: number): Promise<void> {
    // render each scale
    const set = `${MOBILE}/${name}.imageset`;
    await files.mkdir(set, { recursive: true });
    const images = [];
    for (const scale of MOBILE_SCALES) {
        const filename = `${name.toLowerCase()}-${scale}.png`;
        await render(svg, `${set}/${filename}`, points * scale);
        images.push({ idiom: "universal", scale: `${scale}x`, filename });
    }

    // list them
    const contents = { images, info: { author: "xcode", version: 1 } };
    await files.writeTextFile(`${set}/Contents.json`, `${JSON.stringify(contents, null, 2)}\n`);
}

/** Copy the phone app's icon, render its planet and wordmark, and write the brand's colors. */
async function generateMobile(): Promise<void> {
    // copy the icon, which iOS cuts round
    await files.copyFile(`${directory}/icon/icon.png`, `${MOBILE}/AppIcon.appiconset/icon.png`);

    // render the planet alone and the wordmark
    const inks = { ring: brand.cream, globe: brand.signal, night: brand.space };
    const mark = planet.draw({
        size: "large",
        place: "alone",
        state: "whole",
        ...inks,
        id: "mark",
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${mark}</svg>`;
    const wordmark = await files.readTextFile(`${directory}/wordmark/wordmark-dark.svg`);
    await generateMobileImage("Planet", svg, MOBILE_WIDTHS.planet);
    await generateMobileImage("Wordmark", wordmark, MOBILE_WIDTHS.wordmark);

    // write each color its screens use
    for (const [name, value] of [
        ["Space", brand.space],
        ["Signal", brand.signal],
        ["Cream", brand.cream],
    ] as const) {
        const [red, green, blue] = Uint8Array.fromHex(value.slice(1));
        const components = Object.fromEntries(
            Object.entries({ red, green, blue }).map(([key, level]) => [key, String(level)]),
        );
        const color = { "color-space": "srgb", components: { ...components, alpha: "1.000" } };
        const contents = {
            colors: [{ idiom: "universal", color }],
            info: { author: "xcode", version: 1 },
        };
        await files.mkdir(`${MOBILE}/${name}.colorset`, { recursive: true });
        await files.writeTextFile(
            `${MOBILE}/${name}.colorset/Contents.json`,
            `${JSON.stringify(contents, null, 2)}\n`,
        );
    }
}

/** Draw the favicon, lighter in a dark browser, and render it at the sizes browsers ask for. */
async function generateFavicon(): Promise<void> {
    // draw the vector for a tab
    const favicon = `${directory}/favicon/favicon`;
    const tab = tile("", "tiny", CORNER);
    const dusk = `<style>@media (prefers-color-scheme: dark) { rect { fill: ${DUSK}; } }</style>`;
    await files.writeTextFile(`${favicon}.svg`, tab.replace("<rect", `${dusk}\n  <rect`));

    // render the rasters, the 32 pixel one for a tab at twice the scale
    await render(tab, `${favicon}-16.png`, 16);
    await render(tab, `${favicon}-32.png`, 32);
    await render(tile("", "small", CORNER), `${favicon}-48.png`, 48);
}

/** Frame the dune for a social layout, and render it. */
async function generateBanner({ name, width, height, frame }: Banner): Promise<void> {
    // cut the layout's frame out of the canvas
    const [left, top, across] = frame;
    const box = `${left} ${top} ${across} ${(across * height) / width}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${width}" height="${height}" role="img" aria-label="A traveller on a dune under a planet's ring">
${DUNE}
</svg>
`;

    // write the vector and its raster
    await files.writeTextFile(`${directory}/banner/${name}.svg`, svg);
    await render(svg, `${directory}/banner/${name}.png`, width);
}

// generate the icons before the desktop copies them
for (const channel of ["", "-local"] as const) {
    await generateIcon(channel);
    await generateMacosIcon(channel);
}
await generateDesktop();
await generateMobile();
await files.copyFile(`${directory}/icon/icon-rounded.svg`, `${COMPANY}/destack.svg`);
await files.copyFile(`${directory}/icon/icon-rounded-180.png`, `${SITE}/icon.png`);
await generateFavicon();

// generate each social layout
for (const banner of BANNERS) {
    await generateBanner(banner);
}
