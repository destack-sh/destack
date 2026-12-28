import { Path, type Point } from "../../path/path.ts";

/** The colors of every flag, one shade each across the family. */
export const FLAG_COLORS = {
    red: "#CF2637",
    crimson: "#A51C36",
    maroon: "#8A1B42",
    orange: "#FF8B2B",
    yellow: "#FFCE2E",
    gold: "#C79A2E",
    brown: "#8B5A2B",

    green: "#14864B",
    forest: "#005430",
    teal: "#0B7A78",
    cyan: "#06AECF",
    azure: "#1C8FD6",
    sky: "#6DB6E8",
    blue: "#17429C",
    navy: "#1C2F6B",

    black: "#1E1E20",
    silver: "#A7AFBA",
    white: "#FFFFFF",
} as const;

/** The box of a flag on the 24 grid, as wide and high as `mail` with its stroke. */
export const FLAG_BOX = { left: 1.5, top: 4.5, right: 22.5, bottom: 19.5 } as const;

/** The width of the box. */
const WIDTH = FLAG_BOX.right - FLAG_BOX.left;

/** The height of the box. */
const HEIGHT = FLAG_BOX.bottom - FLAG_BOX.top;

/** The center of the grid and of the box. */
const CENTER = 12;

/** How far a shape runs past the box, so the frame cuts it without a gap. */
const BLEED = 1;

/** The inner radius of a five-pointed star, as a share of its outer one. */
const STAR_INNER = 0.41;

/** The place and size of the emblem beside a Union Flag in the canton. */
const ENSIGN = { x: 17.25, y: 12, scale: 0.72 } as const;

/** The outline of a shield on a grid of 10. */
const SHIELD = "M-4 -4.6H4V0C4 2.8 2.2 4.4 0 5.4C-2.2 4.4 -4 2.8 -4 0Z";

/** The rim of a shield, half of it outside the outline. */
const SHIELD_RIM = 1.4;

/** The attributes of a stroke with round ends and joins. */
const ROUND = ' stroke-linecap="round" stroke-linejoin="round"';

/** The name of a flag's color. */
export type FlagColor = keyof typeof FLAG_COLORS;

/** A point of a smooth outline, a corner when it ends in 1. */
export type Anchor = Point | readonly [x: number, y: number, corner: 1];

/** The place and the outer radius of a star. */
export type StarPlace = readonly [x: number, y: number, radius: number];

/** The look of a star, five points with the first one up by default. */
export interface StarStyle {
    /** The turn in degrees, clockwise. */
    readonly turn?: number;
    /** The number of points. */
    readonly points?: number;
    /** The inner radius as a share of the outer one. */
    readonly inner?: number;
}

/** The disc cut out of a crescent, in shares of the crescent's radius. */
export interface CrescentStyle {
    /** The radius of the cut. */
    readonly inner?: number;
    /** The distance of the cut's center toward the fly. */
    readonly shift?: number;
}

/** The run of a wave. */
export interface WaveStyle {
    /** The x it starts at. */
    readonly from?: number;
    /** The number of its half waves. */
    readonly count?: number;
    /** The length of a half wave. */
    readonly length?: number;
}

/** The colored shapes of a flag or an emblem, each over the ones before. */
export class Sketch {
    /** The SVG elements, the lowest first. */
    readonly shapes: readonly string[];

    /** Create a sketch from its elements, empty by default. */
    constructor(shapes: readonly string[] = []) {
        this.shapes = shapes;
    }

    /** Write the elements. */
    toString(): string {
        return this.shapes.join("");
    }

    /** Return this sketch with elements over it. */
    #with(...shapes: readonly string[]): Sketch {
        return new Sketch([...this.shapes, ...shapes]);
    }

    // ================================================================================
    // Paths
    // ================================================================================

    /** Fill path data. */
    fill(path: string, color: FlagColor): Sketch {
        return this.#with(`<path d="${path}" fill="${FLAG_COLORS[color]}"/>`);
    }

    /** Fill path data under a rim centered on its outline. */
    outlined(path: string, color: FlagColor, rim: FlagColor, width: number): Sketch {
        return this.#with(
            `<path d="${path}" fill="${FLAG_COLORS[color]}" stroke="${FLAG_COLORS[rim]}" stroke-width="${format(width)}"/>`,
        );
    }

    /** Stroke path data with flat ends, dashed by an SVG dash pattern. */
    stroke(path: string, color: FlagColor, width: number, dashes?: string): Sketch {
        return this.#with(stroked(path, color, width, dashed(dashes)));
    }

    /** Stroke path data with round ends. */
    strokeRound(path: string, color: FlagColor, width: number): Sketch {
        return this.#with(stroked(path, color, width, ROUND));
    }

    /** Stroke path data with round ends, and again mirrored about x 0. */
    strokeBoth(path: string, color: FlagColor, width: number): Sketch {
        const right = stroked(path, color, width, ROUND);

        return this.#with(right, `<g transform="scale(-1 1)">${right}</g>`);
    }

    /** Fill a smooth outline through points. */
    curve(points: readonly Anchor[], color: FlagColor): Sketch {
        return this.fill(smooth(points), color);
    }

    /** Fill a smooth outline from its right half, top to bottom, mirrored about x 0. */
    mirroredCurve(half: readonly Anchor[], color: FlagColor): Sketch {
        // mirror each point off the axis, from the bottom up
        const left = half
            .toReversed()
            .filter(([x]) => x !== 0)
            .map(([x, y, corner]): Anchor => (corner === 1 ? [-x, y, corner] : [-x, y]));

        return this.curve([...half, ...left], color);
    }

    /** Fill a body along a middle line of points, each with its half width there. */
    taper(
        middle: readonly (readonly [x: number, y: number, half: number])[],
        color: FlagColor,
    ): Sketch {
        // step to both sides of each point, square to the line through its neighbors
        const sides = middle.map(([x, y, half], index) => {
            // read the line through its neighbors
            const [fromX, fromY] = middle[index - 1] ?? [x, y];
            const [toX, toY] = middle[index + 1] ?? [x, y];
            const length = Math.hypot(toX - fromX, toY - fromY);
            const aside = (-(toY - fromY) / length) * half;
            const along = ((toX - fromX) / length) * half;

            return { left: [x + aside, y + along], right: [x - aside, y - along] } as const;
        });

        // run along one side and back on the other
        const points = [
            ...sides.map(({ left }) => left),
            ...sides.toReversed().map(({ right }) => right),
        ];

        return this.curve(points, color);
    }

    // ================================================================================
    // Fields and stripes
    // ================================================================================

    /** Fill the whole box. */
    field(color: FlagColor): Sketch {
        return this.rectangle(FLAG_BOX.left, FLAG_BOX.top, WIDTH, HEIGHT, color);
    }

    /** Fill a rectangle, running past the box on each side it shares with it. */
    rectangle(x: number, y: number, width: number, height: number, color: FlagColor): Sketch {
        // move the shared sides out
        const left = isSame(x, FLAG_BOX.left) ? x - BLEED : x;
        const top = isSame(y, FLAG_BOX.top) ? y - BLEED : y;
        const right = isSame(x + width, FLAG_BOX.right) ? FLAG_BOX.right + BLEED : x + width;
        const bottom = isSame(y + height, FLAG_BOX.bottom) ? FLAG_BOX.bottom + BLEED : y + height;

        return this.fill(
            `M${format(left)} ${format(top)}H${format(right)}V${format(bottom)}H${format(left)}Z`,
            color,
        );
    }

    /** Fill stripes of given weights from top to bottom, equal ones by default. */
    rows(colors: readonly FlagColor[], weights: readonly number[] = colors.map(() => 1)): Sketch {
        // run each stripe down to the bottom, under the next
        const starts = startsOf(weights, FLAG_BOX.top, HEIGHT);

        return colors.reduce<Sketch>((sketch, color, index) => {
            const top = starts[index] ?? FLAG_BOX.top;

            return sketch.rectangle(FLAG_BOX.left, top, WIDTH, FLAG_BOX.bottom - top, color);
        }, this);
    }

    /** Fill stripes of given weights from hoist to fly, equal ones by default. */
    columns(
        colors: readonly FlagColor[],
        weights: readonly number[] = colors.map(() => 1),
    ): Sketch {
        // run each stripe to the fly, under the next
        const starts = startsOf(weights, FLAG_BOX.left, WIDTH);

        return colors.reduce<Sketch>((sketch, color, index) => {
            const left = starts[index] ?? FLAG_BOX.left;

            return sketch.rectangle(left, FLAG_BOX.top, FLAG_BOX.right - left, HEIGHT, color);
        }, this);
    }

    /** Fill a triangle based on the hoist. */
    wedge(depth: number, color: FlagColor): Sketch {
        const { left, top, bottom } = FLAG_BOX;

        return this.fill(
            `M${left - BLEED} ${top}H${left}L${format(left + depth)} ${CENTER}L${left} ${bottom}H${left - BLEED}Z`,
            color,
        );
    }

    /** Stroke a band from the lower hoist corner to the upper fly corner. */
    risingBand(color: FlagColor, width: number): Sketch {
        return this.stroke("M-2.7 22.5L26.7 1.5", color, width);
    }

    /** Stroke a band from the upper hoist corner to the lower fly corner. */
    fallingBand(color: FlagColor, width: number): Sketch {
        return this.stroke("M-2.7 1.5L26.7 22.5", color, width);
    }

    /** Stroke a cross with its upright toward the hoist. */
    nordicCross(color: FlagColor, width: number): Sketch {
        return this.stroke("M9 3.5V20.5M0.5 12H23.5", color, width);
    }

    /** Stroke a wave from side to side. */
    wave(
        y: number,
        color: FlagColor,
        width = 1,
        { from = -6, count = 6, length = 2 }: WaveStyle = {},
    ): Sketch {
        // turn each half wave the other way
        const halves = Array.from(
            { length: count },
            (_, index) =>
                `q${format(length / 2)} ${index % 2 === 0 ? "-1" : "1"} ${format(length)} 0`,
        );

        return this.stroke(`M${format(from)} ${format(y)}${halves.join("")}`, color, width);
    }

    // ================================================================================
    // Discs, stars and crescents
    // ================================================================================

    /** Fill a disc. */
    disc(x: number, y: number, radius: number, color: FlagColor): Sketch {
        return this.#with(
            `<circle cx="${format(x)}" cy="${format(y)}" r="${format(radius)}" fill="${FLAG_COLORS[color]}"/>`,
        );
    }

    /** Stroke a circle, dashed by an SVG dash pattern. */
    ring(
        x: number,
        y: number,
        radius: number,
        color: FlagColor,
        width: number,
        dashes?: string,
    ): Sketch {
        return this.#with(
            `<circle cx="${format(x)}" cy="${format(y)}" r="${format(radius)}" stroke="${FLAG_COLORS[color]}" stroke-width="${format(width)}"${dashed(dashes)}/>`,
        );
    }

    /** Fill an ellipse, under a rim when one is given. */
    ellipse(
        x: number,
        y: number,
        across: number,
        down: number,
        color: FlagColor,
        rim?: { readonly color: FlagColor; readonly width: number },
    ): Sketch {
        const stroke =
            rim === undefined
                ? ""
                : ` stroke="${FLAG_COLORS[rim.color]}" stroke-width="${format(rim.width)}"`;

        return this.#with(
            `<ellipse cx="${format(x)}" cy="${format(y)}" rx="${format(across)}" ry="${format(down)}" fill="${FLAG_COLORS[color]}"${stroke}/>`,
        );
    }

    /** Stroke rays around a point, from one radius to another. */
    rays(
        x: number,
        y: number,
        from: number,
        to: number,
        count: number,
        color: FlagColor,
        width: number,
    ): Sketch {
        const rays = Array.from({ length: count }, (_, index) => {
            const angle = (Math.PI * 2 * index) / count;

            return `M${polar(x, y, from, angle)}L${polar(x, y, to, angle)}`;
        });

        return this.stroke(rays.join(""), color, width);
    }

    /** Fill a star. */
    star(x: number, y: number, radius: number, color: FlagColor, style?: StarStyle): Sketch {
        return this.stars([[x, y, radius]], color, style);
    }

    /** Fill stars of one look. */
    stars(places: readonly StarPlace[], color: FlagColor, style?: StarStyle): Sketch {
        return this.fill(places.map((place) => starOf(place, style)).join(""), color);
    }

    /** Fill upright stars in a circle, the first one at its top. */
    starCircle(
        x: number,
        y: number,
        distance: number,
        count: number,
        radius: number,
        color: FlagColor,
        inner = STAR_INNER,
    ): Sketch {
        const places = Array.from({ length: count }, (_, index): StarPlace => {
            const angle = (Math.PI * 2 * index) / count;

            return [x + distance * Math.sin(angle), y - distance * Math.cos(angle), radius];
        });

        return this.stars(places, color, { inner });
    }

    /** Stroke a five-pointed star in one line, crossing itself. */
    pentagram(x: number, y: number, radius: number, color: FlagColor, width: number): Sketch {
        // join every second point
        const points = [0, 2, 4, 1, 3].map((index) =>
            polar(x, y, radius, (index * 2 * Math.PI) / 5 - Math.PI / 2),
        );

        return this.#with(stroked(`M${points.join("L")}Z`, color, width, ' stroke-miterlimit="8"'));
    }

    /** Fill a crescent open to the fly. */
    crescent(
        x: number,
        y: number,
        radius: number,
        color: FlagColor,
        { inner = 0.8, shift = 0.28 }: CrescentStyle = {},
    ): Sketch {
        // find where the cut's circle crosses the outer one
        const cut = radius * inner;
        const distance = radius * shift;
        const across = (radius ** 2 - cut ** 2 + distance ** 2) / (2 * distance);
        const down = Math.sqrt(radius ** 2 - across ** 2);

        // run around the back and return along the cut
        const upper = `${format(x + across)} ${format(y - down)}`;
        const lower = `${format(x + across)} ${format(y + down)}`;
        const [outer, hollow] = [format(radius), format(cut)];

        return this.fill(
            `M${upper}A${outer} ${outer} 0 1 0 ${lower}A${hollow} ${hollow} 0 1 1 ${upper}Z`,
            color,
        );
    }

    // ================================================================================
    // Sketches inside a sketch
    // ================================================================================

    /** Draw a sketch under an SVG transform. */
    group(transform: string, sketch: Sketch): Sketch {
        return this.#with(`<g transform="${transform}">${sketch.toString()}</g>`);
    }

    /** Draw a sketch scaled, the middle of its own grid at a point. */
    place(x: number, y: number, scale: number, sketch: Sketch, middle: Point = [0, 0]): Sketch {
        // move its middle to the origin, unless it is there
        const [middleX, middleY] = middle;
        const centered = middleX === 0 && middleY === 0 ? "" : `translate(${-middleX} ${-middleY})`;

        return this.group(
            `translate(${format(x)} ${format(y)})scale(${String(scale)})${centered}`,
            sketch,
        );
    }

    /** Draw a sketch and its mirror image about a vertical line. */
    mirrored(x: number, sketch: Sketch): Sketch {
        return this.group(`translate(${x} 0)`, sketch).group(
            `translate(${x} 0)scale(-1 1)`,
            sketch,
        );
    }

    /** Draw a scaled sketch a number of times around a point. */
    wheel(x: number, y: number, scale: number, count: number, sketch: Sketch): Sketch {
        return Array.from({ length: count }, (_, index) => (360 / count) * index).reduce<Sketch>(
            (turned, angle) =>
                turned.group(`translate(${x} ${y})rotate(${angle})scale(${scale})`, sketch),
            this,
        );
    }

    /** Draw a sketch cut to an outline, whose id is unique in the flag. */
    clip(id: string, outline: string, sketch: Sketch): Sketch {
        return this.#with(
            `<clipPath id="${id}"><path d="${outline}"/></clipPath><g clip-path="url(#${id})">${sketch.toString()}</g>`,
        );
    }

    // ================================================================================
    // Emblems
    // ================================================================================

    /** Draw the Union Flag over the box. */
    union(): Sketch {
        const saltire = "M-1.3 2.5L25.3 21.5M25.3 2.5L-1.3 21.5";
        const cross = "M12 2.5V21.5M-0.5 12H24.5";

        return this.field("navy")
            .stroke(saltire, "white", 3.2)
            .stroke(
                "M-1.3 3.2L12 12.7M-1.3 22.2L12 12.7M12 11.3L25.3 1.8M12 11.3L25.3 20.8",
                "red",
                1.15,
            )
            .stroke(cross, "white", 5.2)
            .stroke(cross, "red", 3);
    }

    /** Draw the Union Flag in the upper hoist quarter. */
    canton(): Sketch {
        const union = new Sketch().union().toString();

        return this.#with(
            `<svg x="0.5" y="3.5" width="11.5" height="8.5" viewBox="-0.5 2.5 23 17">${union}</svg>`,
        );
    }

    /** Draw a field with the Union Flag in its canton and an emblem in the fly. */
    ensign(color: FlagColor, emblem: Sketch): Sketch {
        return this.field(color).canton().place(ENSIGN.x, ENSIGN.y, ENSIGN.scale, emblem);
    }

    /** Draw a shield on a grid of 10, a sketch cut to its outline, with a rim unless null. */
    shield(id: string, color: FlagColor, sketch: Sketch, rim: FlagColor | null = "white"): Sketch {
        const rimmed = rim === null ? this : this.stroke(SHIELD, rim, SHIELD_RIM);
        const [ground] = new Sketch().fill("M-5 -5H5V6H-5Z", color).shapes;

        return rimmed.clip(id, SHIELD, new Sketch([ground ?? "", ...sketch.shapes]));
    }

    /** Draw two leafy branches around the origin, open at the top by a share of a half turn. */
    wreath(radius: number, color: FlagColor, width = 1.4, open = 0.62): Sketch {
        // lay six leaves along each branch, from the bottom up
        const leaves = [1, -1].flatMap((side) =>
            Array.from({ length: 6 }, (_, index) => {
                // place the leaf and turn it along the branch
                const angle = Math.PI * open * 1.08 * ((index + 0.6) / 6);
                const x = format(side * radius * Math.sin(angle));
                const y = format(radius * Math.cos(angle));
                const turn = format((side * -angle * 180) / Math.PI - side * 22);

                return `<ellipse cx="${x}" cy="${y}" rx="${format(radius * 0.24)}" ry="${format(width / 2)}" fill="${FLAG_COLORS[color]}" transform="rotate(${turn} ${x} ${y})"/>`;
            }),
        );

        return this.#with(...leaves);
    }

    /** Draw a palm on a grid of 10. */
    palm(leaf: FlagColor, trunk: FlagColor): Sketch {
        return this.stroke("M0 5C.7 2.5 .5 0 0 -1.5", trunk, 1).stroke(
            "M0 -1.5C-1.5 -3.6 -3.6 -3.4 -4.4 -1.2M0 -1.5C1.5 -3.6 3.6 -3.4 4.4 -1.2M0 -1.5C-1 -4.6 -2.6 -5.2 -3.8 -4.4M0 -1.5C1 -4.6 2.6 -5.2 3.8 -4.4M0 -1.5C-1.8 -1.6 -2.6 -.4 -2.6 1.2M0 -1.5C1.8 -1.6 2.6 -.4 2.6 1.2",
            leaf,
            1.1,
        );
    }

    /** Draw a crown on a grid of 10. */
    crown(color: FlagColor): Sketch {
        return this.fill("M-4 3L-4.6 -1.6L-2.2 .2L0 -3L2.2 .2L4.6 -1.6L4 3Z", color)
            .disc(0, -3.4, 0.8, color)
            .disc(-4.6, -2, 0.7, color)
            .disc(4.6, -2, 0.7, color);
    }

    /** Draw three black bars of a trigram around a point, each whole or broken. */
    trigram(x: number, y: number, angle: number, bars: readonly boolean[]): Sketch {
        const path = bars.map((isWhole, index) => {
            const height = format((index - 1) * 1.05);

            return isWhole ? `M-1.6 ${height}h3.2` : `M-1.6 ${height}h1.35M.25 ${height}h1.35`;
        });

        return this.group(
            `translate(${x} ${y})rotate(${angle})`,
            new Sketch().stroke(path.join(""), "black", 0.62),
        );
    }

    /** Draw a lion walking to the hoist on a grid of 10. */
    walkingLion(color: FlagColor, eye: FlagColor): Sketch {
        return this.fill(
            "M-2.4 -1.4C-.6 -1.7 1.6 -1.2 3.6 -1.5C4.9 -1.3 4.9 .2 4.6 1.1L3 1C1.6 .5 0 1.3 -1.8 1.4Z",
            color,
        )
            .stroke(
                "M4.1 .4L4.7 2.5L4 4.5H3M3 .6L2.3 2.5L2.6 4.5H1.6M-1.3 .8L-1 4.5H-2.1M-2.2 .6L-4.3 1.1L-5.9 0",
                color,
                1,
            )
            .stroke("M4.2 -1C6.2 -1.1 6.4 -3 5 -3.3C3.9 -3.5 3.7 -4.6 4.8 -4.9", color, 0.75)
            .star(-3, -2, 2.5, color, { points: 12, inner: 0.78 })
            .fill("M-3.4 -3.1L-5.2 -2.4L-5.7 -1.5L-4.7 -1L-3.2 -.9Z", color)
            .disc(-3.7, -2.3, 0.32, eye)
            .stroke("M-5.6 -1.4L-4.2 -1.3", eye, 0.3);
    }

    /** Draw a lion standing upright to the hoist on a grid of 10. */
    standingLion(color: FlagColor): Sketch {
        return this.curve(
            [
                [-3.4, -4.2, 1],
                [-2, -5.6],
                [0.2, -5.4],
                [1, -3.6],
                [1.6, -1.4],
                [1.8, 1],
                [1.4, 2.4],
                [2, 4],
                [1.4, 5.6, 1],
                [-0.4, 5.6, 1],
                [0, 3.8],
                [-0.6, 2.6],
                [-1.8, 3.4],
                [-1.8, 4.8, 1],
                [-3.2, 4.4, 1],
                [-3, 2.6],
                [-1.4, 1],
                [-1.2, -1],
                [-1.6, -2.8],
                [-2.2, -3.6],
            ],
            color,
        ).strokeRound(
            "M-1 -2.2C-2 -2.4 -2.8 -2.2 -3.8 -2.8M-1.2 -.6C-2.2 -.2 -3 -.4 -3.8 -.8M1.6 2C3.6 2 4 -.2 3 -1.4C2.2 -2.6 3 -3.8 4 -4.2",
            color,
            0.9,
        );
    }

    /** Draw an eagle with folded wings and its head to the hoist on a grid of 20. */
    eagle(color: FlagColor, gap: FlagColor): Sketch {
        // draw the body and wings, then the head, then the gaps between the feathers
        return this.mirroredCurve(
            [
                [0, -5.6, 1],
                [1.5, -5.4],
                [3.4, -7],
                [6, -7.6, 1],
                [6.9, -5],
                [7, 1],
                [6.7, 6.6, 1],
                [5.3, 4.6, 1],
                [4.9, 6.8, 1],
                [3.7, 4.4, 1],
                [2.6, 5.4],
                [1.8, 6.2],
                [2.8, 9.4, 1],
                [0, 8.8],
            ],
            color,
        )
            .curve(
                [
                    [1.7, -4.6],
                    [1.6, -7.2],
                    [0.5, -9.2],
                    [-1.2, -9.3],
                    [-3, -7.8, 1],
                    [-1.6, -7.5],
                    [-1.5, -6],
                    [-1.7, -4.6],
                ],
                color,
            )
            .strokeBoth(
                "M3.4 -5C3.2 -1.6 3.3 1.4 3.6 4M5.2 -5.2C5.1 -1.6 5.1 1.4 5.3 4",
                gap,
                0.45,
            );
    }

    /** Draw an eagle with two heads and spread wings on a grid of 20. */
    doubleEagle(color: FlagColor): Sketch {
        // draw the body and heads, then the feathers
        return this.mirroredCurve(
            [
                [0, -5.4, 1],
                [1.1, -6.6],
                [1.2, -8.6],
                [2.6, -9.7],
                [4.9, -8.6, 1],
                [3.4, -8.1],
                [3, -6.6],
                [3.4, -5.4],
                [5.6, -5],
                [5.8, -1.4],
                [4, 1.8],
                [2, 3.4],
                [2.2, 5.4],
                [1.6, 7.8],
                [0, 10, 1],
            ],
            color,
        ).strokeBoth(
            "M5 -4.4C7.2 -4.4 8.7 -5.8 9.1 -8.2M5 -2.8C7.6 -2.5 9.2 -3.4 9.9 -5.4M5 -1.2C7.6 -.6 9.2 -1.2 10 -2.8M4.4 .4C6.6 1.4 8.4 1.2 9.4 0M3.6 1.8C5 3.2 6.6 3.4 7.8 2.6M1.6 3.6C2.6 5 3.8 5.4 5.4 5M1.6 6C2.2 7.2 3 7.4 3.8 7",
            color,
            1.05,
        );
    }
}

/** Write a number rounded to hundredths. */
function format(value: number): string {
    return Path.format(value);
}

/** Report whether two lengths are the same after rounding errors. */
function isSame(one: number, other: number): boolean {
    return Math.abs(one - other) < 0.01;
}

/** Write a stroked path with further attributes. */
function stroked(path: string, color: FlagColor, width: number, attributes: string): string {
    return `<path d="${path}" stroke="${FLAG_COLORS[color]}" stroke-width="${format(width)}"${attributes}/>`;
}

/** Write the attribute of a dash pattern, or nothing without one. */
function dashed(dashes: string | undefined): string {
    return dashes === undefined ? "" : ` stroke-dasharray="${dashes}"`;
}

/** Read where each stripe starts along a length, by the stripes' weights. */
function startsOf(weights: readonly number[], from: number, length: number): readonly number[] {
    const sum = weights.reduce((one, other) => one + other);

    return weights.map((_, index) => {
        const before = weights.slice(0, index).reduce((one, other) => one + other, 0);

        return from + (length * before) / sum;
    });
}

/** Write the point at a distance and an angle from another. */
function polar(x: number, y: number, distance: number, angle: number): string {
    return `${format(x + distance * Math.cos(angle))} ${format(y + distance * Math.sin(angle))}`;
}

/** Write a star's path data, its outer and inner points in turn. */
function starOf(
    [x, y, radius]: StarPlace,
    { turn = 0, points = 5, inner = STAR_INNER }: StarStyle = {},
): string {
    const corners = Array.from({ length: points * 2 }, (_, index) => {
        const angle = ((turn - 90 + (180 / points) * index) * Math.PI) / 180;

        return polar(x, y, index % 2 === 0 ? radius : radius * inner, angle);
    });

    return `M${corners.join(" ")}Z`;
}

/** Write a closed outline through points: smooth, with a straight start and end at a corner. */
function smooth(points: readonly Anchor[]): string {
    // bend each piece by the neighbors of its ends
    const pieces = points.map((from, index) => {
        // read the end and the neighbors of both ends
        const before = points.at(index - 1) ?? from;
        const to = points[(index + 1) % points.length] ?? from;
        const after = points[(index + 2) % points.length] ?? to;

        return `C${handle(from, before, to)} ${handle(to, after, from)} ${format(to[0])} ${format(to[1])}`;
    });

    // start at the first point
    const [x, y] = points[0] ?? [0, 0];

    return `M${format(x)} ${format(y)}${pieces.join("")}Z`;
}

/** Write the handle of a point toward the next one, along the line past its other neighbor. */
function handle(point: Anchor, before: Anchor, next: Anchor): string {
    // aim at the next point from a corner, else along both neighbors
    const [x, y, corner] = point;
    const [fromX, fromY, share] = corner === 1 ? [x, y, 3] : [before[0], before[1], 6];

    return `${format(x + (next[0] - fromX) / share)} ${format(y + (next[1] - fromY) / share)}`;
}
