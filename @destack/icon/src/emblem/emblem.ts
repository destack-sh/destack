/** What fills a body: the light side, the dotted side, the app's color or a dark band. */
export type EmblemFill = "paper" | "shade" | "hue" | "band";

/** A direction and distance on the 100 grid. */
interface Offset {
    /** The distance to the right. */
    readonly x: number;
    /** The distance down. */
    readonly y: number;
}

/** What every part of an emblem has. */
interface Part {
    /** What moves together, such as the lid of a box. */
    readonly name: string;
    /** The outline or the line as an SVG path on the 100 grid. */
    readonly path: string;
    /** Whether it shows only in a look with details. */
    readonly isDetail?: boolean;
}

/** A solid part with an ink edge, which throws a shadow unless it lies on another. */
export interface EmblemBody extends Part {
    /** The kind. */
    readonly kind: "body";
    /** What fills it. */
    readonly fill: EmblemFill;
    /** How far the light side moves off the dotted side, none for one flat side. */
    readonly light?: Offset;
    /** Whether it lies on another part. */
    readonly isFlat?: boolean;
}

/** A shape in solid ink, such as an eye. */
export interface EmblemMark extends Part {
    /** The kind. */
    readonly kind: "mark";
}

/** A line in ink, such as a line of text. */
export interface EmblemLine extends Part {
    /** The kind. */
    readonly kind: "line";
    /** The width. */
    readonly width: number;
    /** Whether it stands before the other parts, with a paper edge and a shadow. */
    readonly isRaised?: boolean;
    /** Whether it lies on the ground beside the object, in the color of the shadow. */
    readonly isLoose?: boolean;
}

/** A round bar with an ink edge, such as a handle. */
export interface EmblemRod extends Part {
    /** The kind. */
    readonly kind: "rod";
    /** The width without its edge. */
    readonly width: number;
}

/** An icon drawn in ink, on the card of an app without an object of its own. */
export interface EmblemIcon {
    /** The kind. */
    readonly kind: "icon";
    /** What moves together. */
    readonly name: string;
    /** The icon's SVG body on the 24 grid. */
    readonly body: string;
    /** Whether it shows only in a look with details. */
    readonly isDetail?: boolean;
}

/** A part of an emblem. */
export type EmblemPart = EmblemBody | EmblemMark | EmblemLine | EmblemRod | EmblemIcon;

/** How a move feels: a firm spring, a loose swing, a full turn, or out of the tile and back in. */
export type EmblemFeel = "spring" | "swing" | "roll" | "pass";

/** How some parts move at the peak of the gesture. */
export interface EmblemMove {
    /** How it feels, a spring by default. */
    readonly feel?: EmblemFeel;
    /** The names of the parts, none for the whole object. */
    readonly parts?: readonly string[];
    /** The angle in degrees. */
    readonly turn?: number;
    /** The point it turns around on the 100 grid. */
    readonly pivot?: Offset;
    /** The distance. */
    readonly shift?: Offset;
}

/** An app's object, from its back part to its front part. */
export interface EmblemDrawing {
    /** The angle it leans at, in degrees. */
    readonly turn: number;
    /** The middle of its weight and its outline, which sits in the middle of the tile. */
    readonly center: Offset;
    /** The parts from back to front. */
    readonly parts: readonly EmblemPart[];
    /** The one gesture it makes. */
    readonly gesture: readonly EmblemMove[];
}

/** A part's place at one sample of a gesture, as a keyframe of the web animations API. */
export interface EmblemFrame {
    /** The CSS transform. */
    readonly transform: string;
    /** The opacity, 0 to 1. */
    readonly opacity: number;
    /** Whether it blends into the next frame, or jumps to it out of sight. */
    readonly easing: "linear" | "step-end";
}

/** The gesture an emblem makes once, such as when its app opens. */
export interface EmblemGesture {
    /** Its length in milliseconds, with the last of its swing. */
    readonly duration: number;
    /** The frames of each part, by its name. */
    readonly frames: ReadonlyMap<string, readonly EmblemFrame[]>;
}

/** The colors of an emblem's object, each a CSS value. */
export interface EmblemColors {
    /** The app's color on the object. */
    readonly hue: string;
    /** The dark bands, which stand off the ground in both schemes. */
    readonly band: string;
    /** The light side. */
    readonly paper: string;
    /** The edges, lines and marks. */
    readonly ink: string;
    /** The shadow on the tile. */
    readonly shadow: string;
}

/** How an emblem's object is inked, whatever the object. */
export interface EmblemLook {
    /** The colors. */
    readonly colors: EmblemColors;
    /** The width of an edge on the 100 grid, before the weight. */
    readonly edge: number;
    /** The weight of every line, 1 as drawn. */
    readonly weight: number;
    /** How far the shadow falls to the right and down, 0 for one that shows only as it lifts. */
    readonly reach: number;
    /** The share of its own lean that the object keeps, 0 to stand upright. */
    readonly lean: number;
    /** Whether it has details and fine dots, which need 64 pixels to read. */
    readonly isDetailed: boolean;
}

/** The dots of an emblem's dotted side, which flow while its app is busy. */
export interface EmblemDots {
    /** The id of the pattern that the dotted sides fill with. */
    readonly id: string;
    /** The side of a dot's cell on the 100 grid. */
    readonly cell: number;
    /** The radius of a dot. */
    readonly radius: number;
    /** The turn that keeps the rows at 45 degrees on the tile. */
    readonly transform: string;
}

/** An emblem drawn in one look, in the layers that move apart. */
export interface EmblemLayers {
    /** The dots, which whoever shows the emblem draws as a pattern. */
    readonly dots: EmblemDots;
    /** The markup of the clips the object uses. */
    readonly clips: string;
    /** The place of both layers on the 100 grid of the tile. */
    readonly transform: string;
    /** The way the shadow falls from the object. */
    readonly fall: string;
    /** The markup of the shadow. */
    readonly shadow: string;
    /** The markup of the object. */
    readonly object: string;
}

/** The side of a cell of dots on the 100 grid. */
const CELL = 5.2;

/** The radius of a dot, which inks a quarter of its cell. */
const DOT = 1.42;

/** The share of the tile the object fills. */
const SCALE = 0.8;

/** The width of the paper around a raised line. */
const RIM = 3.3;

/** The dots that flow over a flat shade while its app is busy, larger to stay visible. */
const FLOW = { cell: 9, dot: 2.5 } as const;

/** The length of a gesture in milliseconds, with the last of its swing. */
const DURATION = 1100;

/** The time between two samples of a gesture, which the browser blends at its full frame rate. */
const SAMPLE = 20;

/** The time an object crouches before it moves, long enough to see and too short to wait for. */
const CROUCH = 110;

/** The time each move starts after the one before, so loose parts trail. */
const TRAIL = 45;

/** The time after which a travelling object is out of its tile, its crouch included. */
const LEAVE = 370;

/** The shares of its way at which a travelling object starts to fade and is gone. */
const FADE = { start: 0.25, end: 0.7 } as const;

/** The share of a move an object goes back while it crouches. */
const BACK = 0.14;

/** The share of its height an object loses at the bottom of its crouch. */
const SQUASH = 0.07;

/** The period in milliseconds and the decay in each period of the two springs. */
const SPRINGS = {
    spring: { period: 520, decay: 4.2 },
    swing: { period: 430, decay: 1.7 },
} as const;

/** The card that shows the icon of an app without an object of its own. */
const CARD: { readonly turn: number; readonly center: Offset; readonly part: EmblemBody } = {
    turn: 4,
    center: { x: 50, y: 53 },
    part: {
        name: "card",
        kind: "body",
        fill: "paper",
        path: "M25 18H75Q83 18 83 26V80Q83 88 75 88H25Q17 88 17 80V26Q17 18 25 18Z",
        light: { x: 10, y: 0 },
    },
};

/** An app's object on its tile, as SVG markup. */
export class Emblem {
    /** The angle and the parts. */
    readonly drawing: EmblemDrawing;

    /** Create an emblem from its drawing. */
    constructor(drawing: EmblemDrawing) {
        this.drawing = drawing;
    }

    /** Draw the object and its shadow in a look, its ids starting with an id of its own. */
    draw(look: EmblemLook, id: string): EmblemLayers {
        // leave out details where they are too small to read
        const { center, parts } = this.drawing;
        const { reach, isDetailed } = look;
        const shown = parts.filter((part) => isDetailed || part.isDetail !== true);

        // draw each part, and the shadow of each that stands on the tile
        const pen = new Pen(look, id);
        const object = shown.map((part, index) => group(part, pen.part(part, index))).join("");
        const shadow = shown.map((part) => group(part, pen.shadow(part))).join("");

        // center the object and its shadow, which falls the same way at every angle
        const turn = this.drawing.turn * look.lean;
        const middle = 50 - reach / 2 + 0.5;
        const transform = `translate(${middle} ${middle}) rotate(${turn}) scale(${SCALE}) translate(${center.x * -1} ${center.y * -1})`;
        const fall = `rotate(${turn * -1}) translate(${reach} ${reach}) rotate(${turn})`;

        // keep the dots at 45 degrees at every angle
        const dots = {
            id: pen.dots,
            cell: isDetailed ? CELL : FLOW.cell,
            radius: isDetailed ? DOT : FLOW.dot,
            transform: `rotate(${45 - turn})`,
        };

        return { dots, clips: pen.clips(), transform, fall, shadow, object };
    }

    /** Sample the gesture as a list of frames for each part. */
    gesture(): EmblemGesture {
        // sample the time evenly
        const names = new Set(this.drawing.parts.map((part) => part.name));
        const times = Array.from({ length: DURATION / SAMPLE + 1 }, (_, index) => index * SAMPLE);

        // let the whole object crouch and stretch
        const bodies = times.map((time) => {
            const squash = SQUASH * crouch(time);

            return `translate(50px, 92px) scale(${1 + squash * 0.6}, ${1 - squash}) translate(-50px, -92px)`;
        });

        // move the named parts on top of it, each move after the one before
        const all = new Map<string, readonly EmblemFrame[]>();
        for (const [index, move] of this.drawing.gesture.entries()) {
            const frames = times.map((time, frame): EmblemFrame => {
                // jump from one side to the other while the object is out of sight
                const start = time - index * TRAIL;
                const isJump = move.feel === "pass" && start < LEAVE && start + SAMPLE >= LEAVE;

                return {
                    transform: `${bodies[frame]} ${place(move, start)}`,
                    opacity: opacity(move, start),
                    easing: isJump ? "step-end" : "linear",
                };
            });
            for (const name of move.parts ?? names) {
                all.set(name, frames);
            }
        }

        // let the other parts follow the object
        const still = place({}, 0);
        for (const name of names) {
            if (!all.has(name)) {
                const frames = bodies.map((body): EmblemFrame => ({
                    transform: `${body} ${still}`,
                    opacity: 1,
                    easing: "linear",
                }));
                all.set(name, frames);
            }
        }

        return { duration: DURATION, frames: all };
    }

    /** Draw an icon's body on a card, for an app without an object of its own. */
    static card(body: string): Emblem {
        return new Emblem({
            turn: CARD.turn,
            center: CARD.center,
            parts: [CARD.part, { name: "card", kind: "icon", body }],
            gesture: [{ turn: -9, pivot: { x: 50, y: 88 } }],
        });
    }
}

/** Draws an emblem's parts in one look. */
class Pen {
    /** The look. */
    readonly #look: EmblemLook;
    /** The start of its ids. */
    readonly #id: string;
    /** The id of the pattern of dots. */
    readonly dots: string;
    /** The clips so far. */
    readonly #clips: string[] = [];

    /** Create a pen for a look and the start of its ids. */
    constructor(look: EmblemLook, id: string) {
        // take the look
        this.#look = look;

        // start its ids
        this.#id = id;
        this.dots = `${id}-dots`;
    }

    /** Draw a part. */
    part(part: EmblemPart, index: number): string {
        // draw a mark, a line or a rod in ink and paper
        const { ink, paper, shadow } = this.#look.colors;
        const { edge } = this.#look;
        if (part.kind === "icon") {
            return `<g transform="translate(20.5 28) scale(2.1)" color="${ink}" fill="none" stroke="${ink}" stroke-width="${2.3 * this.#look.weight}" stroke-linecap="round" stroke-linejoin="round">${part.body}</g>`;
        } else if (part.kind === "mark") {
            return fill(part.path, ink);
        } else if (part.kind === "line") {
            const rim =
                part.isRaised === true ? this.#stroke(part.path, paper, part.width + 2 * RIM) : "";

            return rim + this.#stroke(part.path, part.isLoose === true ? shadow : ink, part.width);
        } else if (part.kind === "rod") {
            return (
                this.#stroke(part.path, ink, part.width + edge) +
                this.#stroke(part.path, paper, part.width - edge)
            );
        }
        // draw a body in its light, inside its edge
        else {
            return this.#body(part, index) + this.#stroke(part.path, ink, edge);
        }
    }

    /** Draw the shadow of a part, none for one that lies on another. */
    shadow(part: EmblemPart): string {
        // widen the outline to the outer side of its edge
        const { shadow } = this.#look.colors;
        const { edge } = this.#look;
        if (part.kind === "body" && part.isFlat !== true) {
            return fill(part.path, shadow) + this.#stroke(part.path, shadow, edge);
        } else if (part.kind === "rod") {
            return this.#stroke(part.path, shadow, part.width + edge);
        } else if (part.kind === "line" && part.isRaised === true) {
            return this.#stroke(part.path, shadow, part.width + 2 * RIM);
        } else {
            return "";
        }
    }

    /** Write the clips of the parts drawn so far. */
    clips(): string {
        return this.#clips.join("");
    }

    /** Stroke a path at the look's weight. */
    #stroke(path: string, color: string, width: number): string {
        return stroke(path, color, width * this.#look.weight);
    }

    /** Fill a body, its light side moved off its dotted side. */
    #body(part: EmblemBody, index: number): string {
        // fill one side flat
        const { hue, band, paper } = this.#look.colors;
        const shade = `url(#${this.dots})`;
        const fills = { paper, shade, hue, band };
        if (part.light === undefined) {
            const under = this.#look.isDetailed && part.fill === "shade" ? paper : undefined;

            return (
                (under === undefined ? "" : fill(part.path, under)) +
                fill(part.path, fills[part.fill])
            );
        }

        // clip the light side to the body
        const clip = `${this.#id}-${index}`;
        this.#clips.push(`<clipPath id="${clip}"><path d="${part.path}"/></clipPath>`);
        const base = part.fill === "hue" ? hue : paper;
        const under = this.#look.isDetailed ? fill(part.path, base) : "";
        const moved = `translate(${part.light.x * -1} ${part.light.y * -1})`;

        return `${under}${fill(part.path, shade)}<g clip-path="url(#${clip})"><path d="${part.path}" fill="${fills[part.fill]}" transform="${moved}"/></g>`;
    }
}

/** Read how solid a part is at a time, fading only where it travels out of its place. */
function opacity(move: EmblemMove, time: number): number {
    if (move.feel !== "pass") {
        return 1;
    }

    // fade over the middle of the way, on both sides
    const way = (Math.abs(share(move.feel, time)) - FADE.start) / (FADE.end - FADE.start);

    return 1 - smooth(Math.min(Math.max(way, 0), 1));
}

/** Place a move at a time after its start. */
function place(move: EmblemMove, time: number): string {
    // scale the move to its share at this time
    const { feel = "spring", turn = 0, pivot = { x: 50, y: 50 }, shift = { x: 0, y: 0 } } = move;
    const amount = share(feel, time);
    const x = shift.x * amount;
    const y = shift.y * amount;

    return `translate(${x}px, ${y}px) translate(${pivot.x}px, ${pivot.y}px) rotate(${turn * amount}deg) translate(${pivot.x * -1}px, ${pivot.y * -1}px)`;
}

/** Compute the share of a move at a time after its start. */
function share(feel: EmblemFeel, time: number): number {
    // go back a little first, by the same short distance for the long moves
    const back = feel === "spring" || feel === "swing" ? BACK : 0.03;
    if (time <= 0) {
        return 0;
    } else if (time < CROUCH) {
        return -back * smooth(time / CROUCH);
    }

    // turn all the way round, a little too far, and settle
    const after = time - CROUCH;
    if (feel === "roll") {
        return after < 520
            ? -back + (1 + 2 * back) * smooth(after / 520)
            : 1 + back * settle(after - 520);
    }
    // leave on one side, faster and faster, and come to rest from the other
    else if (feel === "pass") {
        const out = after / (LEAVE - CROUCH);
        const home = Math.min((time - LEAVE) / 420, 1);

        return out < 1 ? -back + (1 + back) * out ** 2 : -((1 - home) ** 3);
    }
    // swing past the peak and lose speed, as a spring does after a push
    else {
        const { period, decay } = SPRINGS[feel];
        const phase = (after / period) * 2 * Math.PI;
        const push = Math.exp(decay / 4);
        const fade = 1 - smooth(Math.min(Math.max((after - 700) / 250, 0), 1));

        return (
            Math.exp((-decay * after) / period) *
            (push * Math.sin(phase) - back * Math.cos(phase)) *
            fade
        );
    }
}

/** Compute how far an object crouches at a time, below zero while it stretches. */
function crouch(time: number): number {
    return time < CROUCH ? smooth(time / CROUCH) : settle(time - CROUCH);
}

/** Fall from one to zero with one small swing past it. */
function settle(time: number): number {
    return Math.exp(time / -90) * Math.cos(time / 55);
}

/** Ease from zero to one with a soft start and end. */
function smooth(progress: number): number {
    return progress * progress * (3 - 2 * progress);
}

/** Group the markup of a part under its name, so it can move. */
function group(part: EmblemPart, markup: string): string {
    return markup === "" ? "" : `<g data-part="${part.name}">${markup}</g>`;
}

/** Fill a path. */
function fill(path: string, color: string): string {
    return `<path d="${path}" fill="${color}"/>`;
}

/** Stroke a path with round ends and corners. */
function stroke(path: string, color: string, width: number): string {
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}
