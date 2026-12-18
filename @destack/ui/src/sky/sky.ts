import * as style from "@destack/style";
import type { ColorScheme } from "@destack/theme";
import { brand } from "@destack/theme/brand.stylex";
import { color, shadow } from "@destack/theme/tokens.stylex";
import { type BackdropSize, fit, type Painter, resolve } from "../backdrop/index.ts";
import { present, schema, type TimeZone } from "@destack/schema";
import places from "./places.json" with { type: "json" };
import chart from "./stars.json" with { type: "json" };

/** A body the sky draws where it stands. */
export type Body = "sun" | "venus" | "mars" | "jupiter";

/** A planet the orbits list, or the Earth and Moon's barycentre they are seen from. */
export type Orbiter = Exclude<Body, "sun"> | "earth";

/**
 * An orbit's Keplerian elements at J2000 and their change a century.
 *
 * The six elements are the semi-major axis in AU, the eccentricity, and in degrees the inclination,
 * the mean longitude, the longitude of perihelion and the longitude of the ascending node.
 */
type Orbit = { elements: readonly number[]; rates: readonly number[] };

/** The orbits from JPL's approximate positions of the major planets, valid 1800 to 2050 AD. */
const ORBITS: Readonly<Record<Orbiter, Orbit>> = {
    venus: {
        elements: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255],
        rates: [0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418],
    },
    earth: {
        elements: [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
        rates: [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0],
    },
    mars: {
        elements: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
        rates: [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
    },
    jupiter: {
        elements: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
        rates: [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
    },
};

/** A place on Earth the sky is seen from, in degrees north and east. */
export type Observer = { readonly latitude: number; readonly longitude: number };

/** Where a body stands: its hour angle in turns west, its polar distance in half turns. */
export type Position = { readonly x: number; readonly y: number };

/** The sky over an observer at one moment. */
export interface SkyState {
    /** The local sidereal time in hours, from 0 to 24. */
    readonly hours: number;
    /** Where each body stands. */
    readonly bodies: Readonly<Record<Body, Position>>;
}

/** A sky's colours at one altitude of the Sun, as CSS colours. */
export interface SkyKey {
    /** The altitude of the Sun it shows, in degrees. */
    readonly altitude: number;
    /** The colour at the top of the sky, the same on every side. */
    readonly zenith: string;
    /** The colours down the Sun's side: high, low, then along the horizon. */
    readonly toward: SkySide;
    /** The colours down the side away from the Sun, its twilight belt above the Earth's shadow. */
    readonly away: SkySide;
    /** How much the stars show, from 0 to 1. */
    readonly stars: number;
}

/** A side's colours from high to the horizon, as CSS colours. */
export type SkySide = readonly [high: string, low: string, horizon: string];

/**
 * The sky's colours by the Sun's altitude, chosen by hand and blended in OKLab.
 *
 * They follow a real twilight: a glow on the Sun's side, a pink belt over a blue shadow opposite.
 */
const KEYS: readonly [SkyKey, ...SkyKey[]] = [
    {
        altitude: -18,
        zenith: brand.space,
        toward: ["#0d1f30", "#16304a", "#22405c"],
        away: ["#0d1f30", "#16304a", "#22405c"],
        stars: 1,
    },
    {
        altitude: -12,
        zenith: "#0b1a2e",
        toward: ["#16264a", "#2a3460", "#3b3f6e"],
        away: ["#121f3c", "#1b2748", "#222c4f"],
        stars: 0.8,
    },
    {
        altitude: -7,
        zenith: "#15224a",
        toward: ["#3a3f78", "#8a6a96", "#d39a8c"],
        away: ["#2c3466", "#5a557f", "#3e4870"],
        stars: 0.35,
    },
    {
        altitude: -3,
        zenith: "#24356a",
        toward: ["#6e6aa0", "#e59c86", "#f7c08a"],
        away: ["#5c5f95", "#c79ab4", "#6f7aa8"],
        stars: 0.05,
    },
    {
        altitude: 1,
        zenith: "#3a5590",
        toward: ["#8f8fbf", "#f4b48e", "#ffd6a0"],
        away: ["#7f8fc0", "#e3b3c4", "#a7b2d6"],
        stars: 0,
    },
    {
        altitude: 7,
        zenith: "#4c78b4",
        toward: ["#9fb9dc", "#f3d2ae", "#fbe4c0"],
        away: ["#93b0d8", "#d6c8dc", "#c5d3ea"],
        stars: 0,
    },
    {
        altitude: 25,
        zenith: "#5b8fc6",
        toward: ["#8db7dd", "#d3e3e8", "#f4e7c9"],
        away: ["#86b0da", "#c4d9e8", "#e2e6dc"],
        stars: 0,
    },
];

/** Where each colour of a side stands down the sky, from the zenith to the horizon, packed low. */
const SIDE_STOPS = [0, 0.55, 0.84, 1] as const;

/** How far below a strip its horizon lies, in strip heights, keeping its text on deeper sky. */
const STRIP_FOOT = 1.8;

/** How strongly the grain blends into the sky in soft light, strongest in its mid tones. */
const GRAIN_OPACITY = 0.25;

/** The side of the grain tile in pixels: 65k pixels, wide enough to hide its repeat. */
const GRAIN_TILE = 256;

/** How far the sky's colours turn toward a fully tinted theme's hue: a third, still a sky. */
const TINT_SHARE = 1 / 3;

/** The OKLab chroma of a theme's tint that turns the sky fully, a clearly coloured grey. */
const TINT_CHROMA = 0.05;

/** How a sky is drawn: its colours by the Sun's altitude, and where they stand. */
export interface SkyLook {
    /** The colours by the Sun's altitude, lowest first. */
    readonly keys: readonly [SkyKey, ...SkyKey[]];
    /** Where each colour of a side stands, from the zenith to the horizon. */
    readonly stops: typeof SIDE_STOPS;
    /** How far below a strip its horizon lies, in strip heights. */
    readonly strip: number;
    /** How far the colours turn toward a fully tinted theme's hue, from 0 to 1. */
    readonly tint: number;
    /** The chroma of a theme's tint that turns the colours fully. */
    readonly tintChroma: number;
    /** How strongly the grain lies over the sky, from 0 to 1. */
    readonly grain: number;
    /** The side of the noise tile the grain repeats, in pixels. */
    readonly grainTile: number;
}

/** The brand's sky: soft twilights over a glowing horizon. */
const LOOK: SkyLook = {
    keys: KEYS,
    stops: SIDE_STOPS,
    strip: STRIP_FOOT,
    tint: TINT_SHARE,
    tintChroma: TINT_CHROMA,
    grain: GRAIN_OPACITY,
    grainTile: GRAIN_TILE,
};

/**
 * The Sun's altitude below which a page that follows the sky turns dark, in degrees.
 *
 * At 7 degrees the zenith key, #4c78b4, has a relative luminance of 0.18.
 * Below that luminance, light text contrasts more with the sky than dark text, as WCAG measures it.
 */
const DARK_ALTITUDE = 7;

/** The milliseconds between a sky's paints, a minute: under a pixel of drift. */
const SKY_INTERVAL = 60_000;

/** How much of the sky a painter paints: the sky over the horizon, or a band along it. */
type SkyView = "plate" | "strip";

/** The stars a sky draws, in degrees. */
export type SkyChart = typeof chart;

/** The styles of content over a sky: the brand's night, and light text with a soft shadow. */
const styles = style.create({
    ground: {
        backgroundColor: brand.space,
        colorScheme: "dark",
        color: color.foreground,
        textShadow: `0 1px 3px ${shadow.cast}`,
    },
});

/**
 * Each time zone's reference city, as degrees north and east.
 *
 * They come from tzdata 2026f's zone.tab, and each legacy name follows its backward link.
 * A bare offset, such as UTC or Etc/GMT+5, stands on its meridian at the equator.
 */
const PLACES = schema
    .record(schema.string(), schema.tuple([schema.number(), schema.number()]))
    .parse(places);

/**
 * The sky over an observer: its stars, Sun and bright planets where they stand, and its light.
 *
 * It draws onto a canvas as an observer facing the equator sees it, in the brand's colours.
 */
export class Sky {
    /** The night and light text of content over a sky, before and while it paints. */
    static readonly ground = styles.ground;

    /** The place it is seen from. */
    readonly observer: Observer;

    /** The painter of the sky over the horizon, as an observer looks up. */
    readonly plate: Painter<"tint">;

    /** The painter of a band along the horizon, its foot below the band. */
    readonly strip: Painter<"tint">;

    /** Open the sky over an observer, with a painter for each view. */
    constructor(observer: Observer) {
        this.observer = observer;
        this.plate = this.#painter("plate");
        this.strip = this.#painter("strip");
    }

    /** Open the sky over a time zone's reference city, such as Zurich for Europe/Zurich. */
    static of(zone: TimeZone): Sky {
        const [latitude, longitude] = present(PLACES[zone], `the place of time zone '${zone}'`);

        return new Sky({ latitude, longitude });
    }

    /** Read the sky at a time in milliseconds since the epoch. */
    at(time: number): SkyState {
        return stateOf(ORBITS, this.observer.longitude, time);
    }

    /** Read the scheme a page following the sky shows at a time: light by day, dark by night. */
    scheme(time: number): ColorScheme {
        return altitudeOf(this.at(time), this.observer.latitude) > DARK_ALTITUDE ? "light" : "dark";
    }

    /** Make the painter of a view of the sky, tinted toward the theme's muted text. */
    #painter(view: SkyView): Painter<"tint"> {
        return {
            name: `sky-${view}`,
            interval: SKY_INTERVAL,
            colors: { tint: color.mutedForeground },
            paint: (context, size, time, colors) => {
                const { latitude } = this.observer;
                const sky = this.at(time);
                paintSky(chart, LOOK, sky, latitude, context, size, view, colors.tint);
            },
        };
    }

    /**
     * Write the script a static page runs to paint the sky over its viewer, then once each minute.
     *
     * It stands at the reference city of the time zone the viewer's browser reports.
     * A page whose root has `data-sky-scheme` turns light by day and dark by night.
     * A page held in the other scheme than the sky's gets `data-sky-against` on its root.
     */
    static script(): string {
        const arguments_ = [
            fit.toString(),
            resolve.toString(),
            stateOf.toString(),
            altitudeOf.toString(),
            DARK_ALTITUDE,
            paintSky.toString(),
            JSON.stringify(chart),
            JSON.stringify(LOOK),
            JSON.stringify(ORBITS),
            JSON.stringify(PLACES),
            JSON.stringify(color.mutedForeground),
            SKY_INTERVAL,
        ];

        return `(${runScript.toString()})(${arguments_.join(", ")}, { now: () => Date.now(), setInterval: (handler, delay) => setInterval(handler, delay) })`;
    }
}

/**
 * Read the Sun's altitude in degrees in a sky over a latitude.
 *
 * A static page inlines it in its head, so it reads nothing but its arguments.
 */
function altitudeOf(sky: SkyState, latitude: number): number {
    // solve the spherical triangle of the pole, the zenith and the Sun
    const radians = Math.PI / 180;
    const hourAngle = sky.bodies.sun.x * 360 * radians;
    const declination = (90 - sky.bodies.sun.y * 180) * radians;
    const sine =
        Math.sin(latitude * radians) * Math.sin(declination) +
        Math.cos(latitude * radians) * Math.cos(declination) * Math.cos(hourAngle);

    return Math.asin(sine) / radians;
}

/**
 * Read the sky over a longitude at a time from the orbits.
 *
 * A static page inlines it in its head, so it reads nothing but its arguments.
 */
function stateOf(
    orbits: Readonly<Record<Orbiter, Orbit>>,
    longitude: number,
    time: number,
): SkyState {
    // convert between degrees and radians
    const radians = Math.PI / 180;
    const degrees = 180 / Math.PI;
    const obliquity = 23.4393 * radians;

    // place an orbiter around the Sun at a time in Julian centuries, in AU on the ecliptic
    const place = (orbit: Orbit, centuries: number) => {
        // move the elements to the time
        const [axis = 0, eccentricity = 0, inclination = 0, mean = 0, perihelion = 0, node = 0] =
            orbit.elements.map((element, index) => element + (orbit.rates[index] ?? 0) * centuries);

        // solve Kepler's equation for the eccentric anomaly
        const anomaly = ((((mean - perihelion) % 360) + 540) % 360) - 180;
        let eccentric = anomaly * radians + eccentricity * Math.sin(anomaly * radians);
        for (let step = 0; step < 6; step++) {
            eccentric -=
                (eccentric - eccentricity * Math.sin(eccentric) - anomaly * radians) /
                (1 - eccentricity * Math.cos(eccentric));
        }

        // find the place in the orbit's plane
        const across = axis * (Math.cos(eccentric) - eccentricity);
        const along = axis * Math.sqrt(1 - eccentricity ** 2) * Math.sin(eccentric);

        // turn the orbit's plane onto the ecliptic
        const argument = (perihelion - node) * radians;
        const ascending = node * radians;
        const tilt = inclination * radians;
        const [cosArgument, sinArgument] = [Math.cos(argument), Math.sin(argument)];
        const [cosNode, sinNode] = [Math.cos(ascending), Math.sin(ascending)];
        const [cosTilt, sinTilt] = [Math.cos(tilt), Math.sin(tilt)];

        return {
            x:
                (cosArgument * cosNode - sinArgument * sinNode * cosTilt) * across +
                (-sinArgument * cosNode - cosArgument * sinNode * cosTilt) * along,
            y:
                (cosArgument * sinNode + sinArgument * cosNode * cosTilt) * across +
                (-sinArgument * sinNode + cosArgument * cosNode * cosTilt) * along,
            z: sinArgument * sinTilt * across + cosArgument * sinTilt * along,
        };
    };

    // count the days and centuries since J2000
    const days = time / 86_400_000 - 10_957.5;
    const centuries = days / 36_525;

    // turn the sidereal clock to the longitude
    const hours = (((18.697374558 + 24.06570982441908 * days + longitude / 15) % 24) + 24) % 24;

    // see the Sun from the Earth, opposite it
    const earth = place(orbits.earth, centuries);
    const sun = { x: -earth.x, y: -earth.y, z: -earth.z };

    // see a planet from the Earth
    const seen = (name: Orbiter) => {
        const planet = place(orbits[name], centuries);

        return { x: planet.x - earth.x, y: planet.y - earth.y, z: planet.z - earth.z };
    };

    // turn a point onto the equator, then read its hour angle and polar distance
    const stand = (point: { x: number; y: number; z: number }): Position => {
        // tilt the ecliptic point by the obliquity
        const north = point.y * Math.sin(obliquity) + point.z * Math.cos(obliquity);
        const east = point.y * Math.cos(obliquity) - point.z * Math.sin(obliquity);
        const ascension = Math.atan2(east, point.x) * degrees;
        const declination = Math.atan2(north, Math.hypot(point.x, east)) * degrees;

        // measure the hour angle west of the meridian
        const angle = ((((hours * 15 - ascension) % 360) + 540) % 360) - 180;

        return { x: angle / 360, y: (90 - declination) / 180 };
    };

    return {
        hours,
        bodies: {
            sun: stand(sun),
            venus: stand(seen("venus")),
            mars: stand(seen("mars")),
            jupiter: stand(seen("jupiter")),
        },
    };
}

/**
 * Paint a sky onto a context of a size as an observer sees it, facing the equator.
 *
 * A static page inlines it, so it reads nothing but its arguments.
 */
function paintSky(
    sky: SkyChart,
    look: SkyLook,
    state: SkyState,
    latitude: number,
    context: CanvasRenderingContext2D,
    size: BackdropSize,
    view: SkyView,
    tint: string,
): void {
    // read the size in CSS pixels
    const { width, height } = size;

    // read any CSS colour into OKLab, and write OKLab back as CSS
    let sampleContext: CanvasRenderingContext2D | null | undefined;
    const lab = (colour: string) => {
        // parse oklab() directly
        const oklab =
            /^oklab\(\s*(-?[\d.]+)(%?)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s*\/\s*[\d.%]+)?\s*\)$/u.exec(
                colour,
            );
        if (oklab !== null) {
            const lightness = oklab[2] === "%" ? Number(oklab[1]) / 100 : Number(oklab[1]);

            return [lightness, Number(oklab[3]), Number(oklab[4])] as const;
        }

        // convert oklch() directly to OKLab
        const oklch =
            /^oklch\(\s*(-?[\d.]+)(%?)\s+([\d.]+)\s+(-?[\d.]+|none)(deg|rad|grad|turn)?(?:\s*\/\s*[\d.%]+)?\s*\)$/u.exec(
                colour,
            );
        if (oklch !== null) {
            const lightness = oklch[2] === "%" ? Number(oklch[1]) / 100 : Number(oklch[1]);
            const chroma = Number(oklch[3]);
            const rawHue = oklch[4] === "none" ? 0 : Number(oklch[4]);
            const unit = oklch[5];
            const radians =
                unit === "rad"
                    ? rawHue
                    : unit === "turn"
                      ? rawHue * Math.PI * 2
                      : unit === "grad"
                        ? (rawHue * Math.PI) / 200
                        : (rawHue * Math.PI) / 180;

            return [lightness, chroma * Math.cos(radians), chroma * Math.sin(radians)] as const;
        }

        // match numeric rgb() or rgba() channels
        const channels =
            /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.]+)?\s*\)$/u.exec(
                colour,
            );
        let bytes: readonly number[];
        // parse rgb() and rgba() directly
        if (channels !== null) {
            bytes = [Number(channels[1]), Number(channels[2]), Number(channels[3])];
        }
        // sample any other CSS colour on a 1x1 software canvas
        else {
            const reader =
                sampleContext ??
                (sampleContext =
                    typeof document === "undefined"
                        ? null
                        : Object.assign(document.createElement("canvas"), {
                              width: 1,
                              height: 1,
                          }).getContext("2d", { willReadFrequently: true })) ??
                context;
            reader.clearRect(0, 0, 1, 1);
            reader.fillStyle = colour;
            reader.fillRect(0, 0, 1, 1);
            bytes = [...reader.getImageData(0, 0, 1, 1).data].slice(0, 3);
        }
        const [redLight = 0, greenLight = 0, blueLight = 0] = bytes
            .map((byte) => byte / 255)
            .map((channel) =>
                channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
            );

        // turn it into cone responses, then into lightness and its two opponent axes
        const long = Math.cbrt(
            0.4122214708 * redLight + 0.5363325363 * greenLight + 0.0514459929 * blueLight,
        );
        const medium = Math.cbrt(
            0.2119034982 * redLight + 0.6806995451 * greenLight + 0.1073969566 * blueLight,
        );
        const short = Math.cbrt(
            0.0883024619 * redLight + 0.2817188376 * greenLight + 0.6299787005 * blueLight,
        );

        return [
            0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
            1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
            0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short,
        ] as const;
    };
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- a page inlines paintSky by its source
    const css = (
        [lightness, greenRed, blueYellow]: readonly [number, number, number],
        alpha = 1,
    ) => {
        // turn lightness and its axes back into cone responses, then into sRGB channels
        const long = (lightness + 0.3963377774 * greenRed + 0.2158037573 * blueYellow) ** 3;
        const medium = (lightness - 0.1055613458 * greenRed - 0.0638541728 * blueYellow) ** 3;
        const short = (lightness - 0.0894841775 * greenRed - 1.291485548 * blueYellow) ** 3;
        const channels = [
            4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
            -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
            -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
        ]
            .map((channel) =>
                channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055,
            )
            .map((channel) => Math.round(255 * Math.min(1, Math.max(0, channel))));

        return `rgba(${channels.join(", ")}, ${alpha})`;
    };
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- a page inlines paintSky by its source
    const mix = (
        from: readonly [number, number, number],
        to: readonly [number, number, number],
        share: number,
    ) =>
        [
            from[0] + (to[0] - from[0]) * share,
            from[1] + (to[1] - from[1]) * share,
            from[2] + (to[2] - from[2]) * share,
        ] as const;
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- a page inlines paintSky by its source
    const ease = (from: number, to: number, value: number) => {
        const share = Math.min(1, Math.max(0, (value - from) / (to - from)));

        return share * share * (3 - 2 * share);
    };

    // read each key's colours into OKLab
    const stop = (key: SkyKey) => ({
        altitude: key.altitude,
        zenith: lab(key.zenith),
        toward: key.toward.map(lab),
        away: key.away.map(lab),
        stars: key.stars,
    });
    const night = stop(look.keys[0]);
    const stops = look.keys.map(stop);

    // turn the hour angle and declination of a point into its altitude and azimuth, east of north
    const radians = Math.PI / 180;
    const [sinLatitude, cosLatitude] = [Math.sin(latitude * radians), Math.cos(latitude * radians)];
    const horizontal = (hourAngle: number, declination: number) => {
        // solve the spherical triangle of the pole, the zenith and the point
        const [sinHour, cosHour] = [Math.sin(hourAngle * radians), Math.cos(hourAngle * radians)];
        const [sinDeclination, cosDeclination] = [
            Math.sin(declination * radians),
            Math.cos(declination * radians),
        ];
        const altitude = Math.asin(
            sinLatitude * sinDeclination + cosLatitude * cosDeclination * cosHour,
        );
        const azimuth = Math.atan2(
            -cosDeclination * sinHour,
            sinDeclination * cosLatitude - cosDeclination * cosHour * sinLatitude,
        );

        return { altitude, azimuth };
    };
    const fromEquator = (ascension: number, declination: number) =>
        horizontal(state.hours * 15 - ascension, declination);
    const fromPosition = (position: Position) =>
        horizontal(position.x * 360, 90 - position.y * 180);

    // face the equator, a plate tilted up to its zenith, a strip level with its horizon at its foot
    const isPlate = view === "plate";
    const facing = latitude >= 0 ? Math.PI : 0;
    const field = (isPlate ? 140 : 100) * radians;
    const scale = width / (4 * Math.tan(field / 4));
    const tilt = isPlate ? 35 * radians : height / 2 / scale;
    const forward = [
        Math.cos(tilt) * Math.sin(facing),
        Math.cos(tilt) * Math.cos(facing),
        Math.sin(tilt),
    ];
    const right = [Math.cos(facing), -Math.sin(facing), 0];
    const up = [
        -Math.sin(tilt) * Math.sin(facing),
        -Math.sin(tilt) * Math.cos(facing),
        Math.cos(tilt),
    ];

    // project a direction stereographically onto the canvas, none behind the observer
    const project = (place: { altitude: number; azimuth: number }) => {
        // read the direction along the view's axes, then stretch it from the far pole
        const direction = [
            Math.cos(place.altitude) * Math.sin(place.azimuth),
            Math.cos(place.altitude) * Math.cos(place.azimuth),
            Math.sin(place.altitude),
        ];
        const dot = (axis: number[]) =>
            axis.reduce((sum, value, index) => sum + value * (direction[index] ?? 0), 0);
        const ahead = dot(forward);
        if (ahead < -0.5) {
            return undefined;
        }
        const stretch = 2 / (1 + ahead);

        return {
            x: width / 2 + stretch * dot(right) * scale,
            y: height / 2 - stretch * dot(up) * scale,
        };
    };

    // blend the two keys around the Sun's altitude
    const sun = fromPosition(state.bodies.sun);
    const sunAltitude = sun.altitude / radians;
    const upper = stops.findIndex((key) => key.altitude >= sunAltitude);
    const above = stops[upper === -1 ? stops.length - 1 : Math.max(upper, 1)] ?? night;
    const below = stops[upper === -1 ? stops.length - 1 : Math.max(upper - 1, 0)] ?? night;
    const share = above === below ? 1 : ease(below.altitude, above.altitude, sunAltitude);
    const blended = {
        zenith: mix(below.zenith, above.zenith, share),
        toward: below.toward.map((colour, index) =>
            mix(colour, above.toward[index] ?? colour, share),
        ),
        away: below.away.map((colour, index) => mix(colour, above.away[index] ?? colour, share)),
    };
    const stars = below.stars + (above.stars - below.stars) * share;

    // turn each colour toward the theme's hue, keeping its lightness and chroma, as far as the theme is tinted
    const theme = lab(tint);
    const hue = Math.atan2(theme[2], theme[1]);
    const strength = look.tint * Math.min(1, Math.hypot(theme[1], theme[2]) / look.tintChroma);
    const harmonise = (colour: readonly [number, number, number]) => {
        const chroma = Math.hypot(colour[1], colour[2]);
        const turned = [colour[0], chroma * Math.cos(hue), chroma * Math.sin(hue)] as const;

        return mix(colour, turned, strength);
    };
    const zenith = harmonise(blended.zenith);
    const toward = blended.toward.map(harmonise);
    const away = blended.away.map(harmonise);

    // paint a side down from the zenith to the horizon, at a plate's foot or below a strip
    const foot = isPlate ? height : height * look.strip;
    const side = (target: CanvasRenderingContext2D, colours: typeof toward) => {
        // grade the zenith and the side's colours down to the foot
        const gradient = target.createLinearGradient(0, 0, 0, foot);
        for (const [index, colour] of [zenith, ...colours].entries()) {
            gradient.addColorStop(look.stops[index] ?? 1, css(colour));
        }

        // fill the whole canvas with it
        target.fillStyle = gradient;
        target.fillRect(0, 0, width, height);
    };

    // lay the side away from the Sun, then fade the Sun's side in around where it stands
    side(context, away);
    const turn = (((((sun.azimuth - facing) / radians) % 360) + 540) % 360) - 180;
    const sunX = width / 2 + (turn / (field / radians / 2)) * (width / 2);
    const layer = document.createElement("canvas");
    layer.width = context.canvas.width;
    layer.height = context.canvas.height;
    const sunward = layer.getContext("2d");
    if (sunward !== null) {
        // paint the Sun's side, then keep it only near the Sun, fading out over a canvas's width
        sunward.setTransform(context.getTransform());
        side(sunward, toward);
        const reach = Math.max(width, height * 2);
        const fade = sunward.createLinearGradient(sunX - reach, 0, sunX + reach, 0);
        fade.addColorStop(0, "rgba(0, 0, 0, 0)");
        fade.addColorStop(0.5, "rgba(0, 0, 0, 1)");
        fade.addColorStop(1, "rgba(0, 0, 0, 0)");
        sunward.globalCompositeOperation = "destination-in";
        sunward.fillStyle = fade;
        sunward.fillRect(0, 0, width, height);
        context.drawImage(layer, 0, 0, width, height);
    }

    // warm the horizon softly right around the Sun as it rises and sets
    const glow = Math.max(0, 1 - Math.abs(sunAltitude + 1) / 9);
    const horizon = toward[2] ?? zenith;
    if (glow > 0) {
        context.save();
        context.translate(Math.min(1.2 * width, Math.max(-0.2 * width, sunX)), foot);
        context.scale(1, 0.4);
        const reach = width * 0.45;
        const warmth = context.createRadialGradient(0, 0, 0, 0, 0, reach);
        warmth.addColorStop(0, css(mix(horizon, lab("#ffe2b0"), 0.5), 0.35 * glow));
        warmth.addColorStop(1, css(horizon, 0));
        context.fillStyle = warmth;
        context.fillRect(-reach, -reach, reach * 2, reach * 2);
        context.restore();
    }

    // dot each star above the horizon by its magnitude, the brightest a little larger and tinted
    if (stars > 0) {
        const tints = ["#b4cdff", "#e2e9ff", "#fff8ea", "#ffdcb4", "#ffbf96"];
        for (let index = 0; index < sky.stars.length; index += 4) {
            const place = fromEquator(sky.stars[index] ?? 0, sky.stars[index + 1] ?? 0);
            const at = place.altitude > 0 ? project(place) : undefined;
            if (at !== undefined) {
                const magnitude = sky.stars[index + 2] ?? 0;
                const ink =
                    magnitude < 1.5 ? (tints[sky.stars[index + 3] ?? 2] ?? "#fff8ea") : "#fff8ea";
                context.globalAlpha =
                    stars *
                    Math.min(1, Math.max(0.35, 1.15 - 0.25 * magnitude)) *
                    ease(0, 4 * radians, place.altitude);
                context.fillStyle = ink;
                context.beginPath();
                context.arc(
                    at.x,
                    at.y,
                    Math.min(1.9, Math.max(0.7, 1.9 - 0.35 * magnitude)),
                    0,
                    Math.PI * 2,
                );
                context.fill();
            }
        }
    }

    // dot the bright planets as steady points
    for (const [body, ink, radius] of [
        ["venus", "#fff8ea", 2.2],
        ["jupiter", "#fff8ea", 2],
        ["mars", "#ffc09a", 1.6],
    ] as const) {
        const place = fromPosition(state.bodies[body]);
        const at = place.altitude > 0 ? project(place) : undefined;
        if (at !== undefined) {
            context.globalAlpha =
                Math.max(stars, 0.6 * glow) * ease(0, 3 * radians, place.altitude);
            context.fillStyle = ink;
            context.beginPath();
            context.arc(at.x, at.y, radius, 0, Math.PI * 2);
            context.fill();
        }
    }
    context.globalAlpha = 1;

    // draw the Sun as a flat disc with one tight halo, warmer low over the horizon
    const sunAt = sun.altitude > -1 * radians ? project(sun) : undefined;
    if (sunAt !== undefined) {
        const radius = isPlate ? 12 : 8;
        const colour = mix(lab("#fff6e2"), lab("#ffc27a"), 1 - ease(0, 15, sunAltitude));
        const halo = context.createRadialGradient(
            sunAt.x,
            sunAt.y,
            radius,
            sunAt.x,
            sunAt.y,
            radius * 3.5,
        );
        halo.addColorStop(0, css(colour, 0.35));
        halo.addColorStop(1, css(colour, 0));
        context.fillStyle = halo;
        context.fillRect(sunAt.x - radius * 4, sunAt.y - radius * 4, radius * 8, radius * 8);
        context.fillStyle = css(colour);
        context.beginPath();
        context.arc(sunAt.x, sunAt.y, radius, 0, Math.PI * 2);
        context.fill();
    }

    // draw a tile of grain around mid grey from a fixed seed, so it holds still between paints
    const grainSide = look.grainTile;
    const tile = new OffscreenCanvas(grainSide, grainSide);
    const tileContext = tile.getContext("2d");
    if (tileContext === null) {
        throw new TypeError("the sky's grain needs a 2d canvas");
    }
    const grain = tileContext.createImageData(grainSide, grainSide);
    const pixels = grain.data;
    let seed = 1;
    for (let at = 0; at < pixels.length; at += 4) {
        // sum three draws for a bell curve around mid grey, lighter and darker alike
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const first = seed / 4294967296;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const second = seed / 4294967296;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const third = seed / 4294967296;
        const value = Math.round(((first + second + third) / 3) * 255);
        pixels[at] = value;
        pixels[at + 1] = value;
        pixels[at + 2] = value;
        pixels[at + 3] = 255;
    }
    tileContext.putImageData(grain, 0, 0);

    // blend it in soft light at the device's own pixels, so it deepens mid tones and spares the extremes
    const pattern = context.createPattern(tile, "repeat");
    if (pattern === null) {
        throw new TypeError("the sky's grain needs a pattern");
    }
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = "soft-light";
    context.globalAlpha = look.grain;
    context.fillStyle = pattern;
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    context.restore();
}

/** Paint the sky over the viewer on every sky canvas once loaded, then each interval and resize. */
function runScript(
    fitCanvas: typeof fit,
    resolveColors: typeof resolve,
    state: typeof stateOf,
    altitude: typeof altitudeOf,
    dusk: number,
    paint: typeof paintSky,
    sky: SkyChart,
    look: SkyLook,
    orbits: Readonly<Record<Orbiter, Orbit>>,
    cities: Readonly<Record<string, readonly [number, number]>>,
    tint: string,
    interval: number,
    clock: { now: () => number; setInterval: (handler: () => void, delay: number) => unknown },
): void {
    // stand at the reference city of the viewer's time zone
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const place = cities[zone];
    if (place === undefined) {
        throw new TypeError(`the place of time zone '${zone}' is missing`);
    }
    const observer = { latitude: place[0], longitude: place[1] };

    // fit each canvas a sky painter marked, then paint it in the painter's view
    const tick = () => {
        // read the sky now
        const now = state(orbits, observer.longitude, clock.now());

        // turn a page that follows the sky light by day and dark by night, once it changes
        const root = document.documentElement;
        const scheme = altitude(now, observer.latitude) > dusk ? "light" : "dark";
        if (root.dataset["skyScheme"] !== undefined && root.style.colorScheme !== scheme) {
            root.style.colorScheme = scheme;
        }

        // mark a page held light or dark against the sky, so it can fade the sky behind its text
        const isAgainst = root.style.colorScheme !== "" && root.style.colorScheme !== scheme;
        if (root.hasAttribute("data-sky-against") !== isAgainst) {
            root.toggleAttribute("data-sky-against", isAgainst);
        }

        // paint each sky canvas
        const found = 'canvas[data-painter="sky-plate"], canvas[data-painter="sky-strip"]';
        for (const canvas of document.querySelectorAll<HTMLCanvasElement>(found)) {
            const fitted = fitCanvas(canvas);
            const view = canvas.dataset["painter"] === "sky-plate" ? "plate" : "strip";
            if (fitted !== undefined) {
                const colors = resolveColors(canvas, { tint });
                const { context, size } = fitted;
                paint(sky, look, now, observer.latitude, context, size, view, colors.tint);
            }
        }
    };

    // paint once loaded, then once an interval, on each resize and as the theme changes
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", tick);
    } else {
        tick();
    }
    clock.setInterval(tick, interval);
    globalThis.addEventListener("resize", tick);
    new MutationObserver(tick).observe(document.documentElement, { attributes: true });
}
