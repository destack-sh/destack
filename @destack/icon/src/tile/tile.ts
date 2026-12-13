import { COLOR_ICON_NAMES } from "../app/catalog/name.ts";
import type { IconName } from "../name/index.ts";

/** The share of its tile's side a colour icon draws at, centred, so the sky shows around it. */
export const TILE_SCALE = 0.8;

/** The prefix of an app's glyph's name, such as `app/notes`. */
const APP_PREFIX = "app/";

/** The prefix of an app's colour icon's name, such as `color/notes`. */
const COLOR_PREFIX = "color/";

/** The share of a sky one tile shows, so each tile reads as one part of it. */
const SLICE = 0.3;

/** The skies tiles draw, after the site's landscapes. */
export type IconSkyName = "day" | "dusk" | "teal" | "night";

/** A sky a tile draws behind a colour icon, from its top to its horizon. */
export class IconSky {
    /** The colours from the top through the middle to the horizon, as hex. */
    readonly stops: readonly [top: string, middle: string, horizon: string];

    /** Create a sky from its colours. */
    constructor(stops: readonly [top: string, middle: string, horizon: string]) {
        this.stops = stops;
    }

    /** The sky as a CSS gradient from its top to its horizon. */
    get gradient(): string {
        const [top, middle, horizon] = this.stops;

        return `linear-gradient(180deg, ${top}, ${middle}, ${horizon})`;
    }

    /** Take the part of the sky around a position, from its top at 0 to its horizon at 1. */
    slice(position: number): IconSky {
        // keep the slice inside the sky
        const start = Math.min(Math.max(position - SLICE / 2, 0), 1 - SLICE);

        return new IconSky([this.at(start), this.at(start + SLICE / 2), this.at(start + SLICE)]);
    }

    /** Read the sky's colour at a position, mixed in sRGB as CSS gradients mix. */
    at(position: number): string {
        // find the two stops around the position
        const [top, middle, horizon] = this.stops;
        const [from, to] = position <= 0.5 ? [top, middle] : [middle, horizon];
        const share = Math.min(Math.max((position <= 0.5 ? position : position - 0.5) * 2, 0), 1);

        // mix each channel
        const channels = [1, 3, 5].map((start) => {
            const low = Number.parseInt(from.slice(start, start + 2), 16);
            const high = Number.parseInt(to.slice(start, start + 2), 16);

            return Math.round(low + (high - low) * share)
                .toString(16)
                .padStart(2, "0");
        });

        return `#${channels.join("")}`;
    }
}

/** The skies of the site's landscapes, from @destack/ui's example pictures. */
export const ICON_SKIES: Readonly<Record<IconSkyName, IconSky>> = {
    day: new IconSky(["#3f7fb8", "#8fc0de", "#e6f1f2"]),
    // keep dusk blue down to its horizon, without the mauve between blue and peach
    dusk: new IconSky(["#274b78", "#5d77a3", "#9fb3cf"]),
    teal: new IconSky(["#1f6f78", "#7fb7a6", "#f2e3b3"]),
    night: new IconSky(["#0b1730", "#1d3a5f", "#4f7f97"]),
};

/** Each colour icon's part of a sky, its faces at 2:1 against it. */
export const COLOR_ICON_SKIES: Readonly<Record<(typeof COLOR_ICON_NAMES)[number], IconSky>> = {
    "color/analytics": ICON_SKIES.dusk.slice(0.18),
    "color/assistant": ICON_SKIES.day.slice(0.27),
    "color/automations": ICON_SKIES.dusk.slice(0.28),
    "color/books": ICON_SKIES.dusk.slice(0.18),
    "color/browser": ICON_SKIES.day.slice(0.27),
    "color/calculator": ICON_SKIES.day.slice(0.2),
    "color/calendar": ICON_SKIES.day.slice(0.27),
    "color/canvas": ICON_SKIES.day.slice(0.31),
    "color/chat": ICON_SKIES.dusk.slice(0.2),
    "color/clock": ICON_SKIES.day.slice(0.27),
    "color/code": ICON_SKIES.night.slice(0.2),
    "color/contacts": ICON_SKIES.dusk.slice(0.71),
    "color/design": ICON_SKIES.dusk.slice(0.5),
    "color/files": ICON_SKIES.dusk.slice(0.41),
    "color/finance": ICON_SKIES.dusk.slice(0.28),
    "color/forms": ICON_SKIES.day.slice(0.25),
    "color/health": ICON_SKIES.dusk.slice(0.15),
    "color/home": ICON_SKIES.dusk.slice(0.76),
    "color/issues": ICON_SKIES.night.slice(0.5),
    "color/mail": ICON_SKIES.dusk.slice(0.1),
    "color/maps": ICON_SKIES.teal.slice(0.25),
    "color/meet": ICON_SKIES.dusk.slice(0.15),
    "color/monitoring": ICON_SKIES.night.slice(0.5),
    "color/music": ICON_SKIES.night.slice(0.62),
    "color/news": ICON_SKIES.dusk.slice(0.36),
    "color/notes": ICON_SKIES.teal.slice(0.34),
    "color/packages": ICON_SKIES.dusk.slice(0.15),
    "color/pages": ICON_SKIES.dusk.slice(0.55),
    "color/passwords": ICON_SKIES.night.slice(0.7),
    "color/photos": ICON_SKIES.teal.slice(0.15),
    "color/piano": ICON_SKIES.night.slice(0.8),
    "color/podcasts": ICON_SKIES.night.slice(0.4),
    "color/projects": ICON_SKIES.dusk.slice(0.58),
    "color/recorder": ICON_SKIES.dusk.slice(0.58),
    "color/settings": ICON_SKIES.dusk.slice(0.25),
    "color/sheets": ICON_SKIES.night.slice(0.85),
    "color/slides": ICON_SKIES.dusk.slice(0.3),
    "color/social": ICON_SKIES.teal.slice(0.3),
    "color/source": ICON_SKIES.night.slice(0.42),
    "color/store": ICON_SKIES.teal.slice(0.2),
    "color/tables": ICON_SKIES.day.slice(0.18),
    "color/tasks": ICON_SKIES.day.slice(0.27),
    "color/terminal": ICON_SKIES.night.slice(0.08),
    "color/translate": ICON_SKIES.day.slice(0.37),
    "color/video": ICON_SKIES.night.slice(0.32),
    "color/wallet": ICON_SKIES.teal.slice(0.1),
    "color/weather": ICON_SKIES.day.slice(0.27),
    "color/whiteboard": ICON_SKIES.teal.slice(0.39),
    "color/wiki": ICON_SKIES.dusk.slice(0.4),
};

/** An app's colour icon and the slice of a sky a tile draws behind it. */
export class ColorIcon {
    /** The colour icon's name, such as `color/notes`. */
    readonly name: (typeof COLOR_ICON_NAMES)[number];
    /** Its slice of a sky. */
    readonly sky: IconSky;

    /** Create a colour icon from its name and its sky. */
    constructor(name: (typeof COLOR_ICON_NAMES)[number], sky: IconSky) {
        this.name = name;
        this.sky = sky;
    }

    /** Read the colour icon of an app's glyph, such as `app/notes`, none for another icon. */
    static of(glyph: IconName): ColorIcon | undefined {
        // read the colour icon of the glyph's app, as both catalogs use the app's name
        const name =
            typeof glyph === "string" && glyph.startsWith(APP_PREFIX)
                ? `${COLOR_PREFIX}${glyph.slice(APP_PREFIX.length)}`
                : "";
        const found = COLOR_ICON_NAMES.find((each) => each === name);

        return found === undefined ? undefined : new ColorIcon(found, COLOR_ICON_SKIES[found]);
    }
}
