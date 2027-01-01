import { Random } from "@destack/environment";
import type { Display } from "@destack/environment/browser";
import { argument, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { type ArrowEnds, ArrowPath } from "@destack/ui/canvas/arrow";
import { Icon } from "@destack/ui/icon";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    Show,
    untrack,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { isMotionReduced, ListTransition } from "@destack/view/motion";
import { Timeout } from "@destack/view/primitives/timer";
import { type Demo, useDemo } from "./demo";
import { measure } from "../layout/measure.stylex";
import { screen } from "../layout/screen.stylex";
import { BLEED, DRAWINGS, type Ink, Marker, type Stroke } from "./marker";
import { ContactFace, Reactions } from "./part";
import { Rich } from "./rich";
import { type Note, NOTE_LIMIT, notesOf } from "./comment";

/** The canvas line width of an arrow, the canvas's medium stroke. */
const STROKE = 3;

/** The pixels between a card and its element, room for a short arrow. */
const GAP = 28;

/** The pixels an arrow stops before what it points at. */
const CLEARANCE = 4;

/** The pixels a card stays off the window's edge. */
const MARGIN = 12;

/** The pixels of a pin. */
const PIN = 28;

/** The pixels of a note's number on a phone. */
const NUMBER = 20;

/** The pixels a number reaches out of its element, so the text stays clear. */
const NUMBER_REACH = 16;

/** The pixels a number stays off the edge of a phone. */
const NUMBER_MARGIN = 2;

/** The width from which several cards are open at once, a laptop's window. */
const WIDE = 1280;

/** The pixels a card moves along its element's side in search of room. */
const NUDGES = [
    0, -40, 40, -80, 80, -130, 130, -190, 190, -260, 260, -340, 340, -420, 420,
] as const;

/** What a covered pixel costs on what the notes are on, and on the app around. */
const COST = { area: 12, app: 4 } as const;

/** What a pixel of distance costs, as much as covering a line of the app a quarter card wide. */
const DISTANCE_COST = 60;

/** What a pixel off the level of the element costs, so a card stands beside it. */
const LEVEL_COST = 30;

/** What a card on the other side costs, as much as an arrow across most of the app. */
const SIDE_COST = 48_000;

/** What a note without room for its card costs, more than any place it could have. */
const MISSING_COST = 10_000_000;

/** What it costs to move a card that stands, more than standing on the other side. */
const MOVE_COST = 60_000;

/** The milliseconds in which a gliding card or arrow comes about two thirds of its way. */
const GLIDE_MILLISECONDS = 110;

/** The length of an arrow's turn from one route to another, in the glide's steps. */
const TURN = 100;

/** The pixels from its place at which a gliding card or arrow is there. */
const GLIDE_END = 0.25;

/** The contact who writes the notes, you. */
const WRITER = "florian";

/** The milliseconds after the last resize at which the highlights are drawn again. */
const REST_MILLISECONDS = 120;

/** The bend of a straight way's arrow, as a share of its length and at most in pixels. */
const BEND = { share: 0.14, limit: 32 } as const;

/** The pixels inside a box that a straight way aims at. */
const AIM = 24;

/** The pixels under which the arrow of a card moved close to its element is left out. */
const SHORTEST = 14;

/** The milliseconds the pen takes to go over a line again, as long as the fill's second coat. */
const PASS_MILLISECONDS = 500;

/** The milliseconds a drawing stands while a line boils, each another time in between. */
const BOIL_MILLISECONDS = { least: 110, most: 260 } as const;

/** The pixels from an arrow at which a pointer is on it. */
const NEAR = 9;

/** The pixels the middle of an arrow is off in each drawing, the first at rest. */
const SHAKES: readonly Point[] = [
    { x: 0, y: 0 },
    { x: 0.9, y: -1.3 },
    { x: -0.9, y: 0.9 },
    { x: 0.6, y: 1.2 },
    { x: -0.7, y: -0.9 },
    { x: 1.2, y: 0.3 },
    { x: -0.3, y: 1.4 },
];

/** A reader who prefers reduced motion. */
const REDUCED = "@media (prefers-reduced-motion: reduce)";

/** The milliseconds from one card's entrance to the next. */
const STAGGER_MILLISECONDS = 90;

/** The milliseconds the notes of a new place wait, while others leave and the place settles. */
const ARRIVAL_MILLISECONDS = 220;

/** The pixels a card comes from the direction of its element. */
const ENTRANCE_DISTANCE = 14;

/** What the notes keep in sight around their elements: a row, a panel or a dialog. */
const AREAS = '[data-object], [data-notice], [data-connection], [data-note="create"], dl, form';

/** What the notes stand on, an app or a window beside it. */
const APPS =
    '[data-component="Browser"], [data-note="chat"], [data-component="Terminal"], [data-component="Phone"]';

/** What shows only a part of its content at a time: an app, a phone, or a conversation. */
const PAGES = '[data-component="SitePage"], [data-note="messages"]';

/** Where an arrow may leave a card and reach an element, as shares of a side. */
const SHARES = [0.2, 0.5, 0.8] as const;

/** The pixels an arrow heads straight out of a card, and straight at its element. */
const LEAD = 12;

/** The points along an arrow that are checked for what it crosses. */
const SAMPLES = 20;

/** What each such point costs in pixels of length: over text or a control, and over a card. */
const CROSSING_COST = { obstacle: 60, card: 600 } as const;

/** The controls and pictures an arrow should not cross, besides text. */
const OBSTACLES = "button, input, img, [data-app]";

/** An arrow with an open head at its end. */
const ENDS: ArrowEnds = { kind: "arrow", startHead: "none", endHead: "arrow" };

/** The sides of a box, each with the direction out of it. */
const SIDES = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
} as const satisfies Readonly<Record<string, Point>>;

/** A place on a side of a box. */
type Anchor = {
    /** The side. */
    readonly side: keyof typeof SIDES;
    /** How far along the side, from 0 to 1. */
    readonly share: number;
};

/** Where an arrow leaves its card and where it reaches the element. */
type Route = {
    /** Its start on the card. */
    readonly start: Anchor;
    /** Its end on the element. */
    readonly end: Anchor;
};

/** The turn of an arrow from one route to another, null for the straight way. */
type Turn = {
    /** The route it leaves. */
    readonly from: Route | null;
    /** The route it takes. */
    readonly to: Route | null;
    /** Where the turn ends, one length after the last. */
    readonly at: number;
};

/** The places on the sides of a box where an arrow may start or end. */
const ANCHORS: readonly Anchor[] = (["top", "right", "bottom", "left"] as const).flatMap((side) =>
    SHARES.map((share) => ({ side, share })),
);

/** The routes an arrow may take. */
const ROUTES: readonly Route[] = ANCHORS.flatMap((start) => ANCHORS.map((end) => ({ start, end })));

/** The size of a card. */
type Size = {
    readonly width: number;
    readonly height: number;
};

/** A point in the section. */
type Point = {
    readonly x: number;
    readonly y: number;
};

/** A box in the section. */
type Box = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};

/** The window around the section, in the section's pixels. */
type Frame = {
    /** The window's left edge. */
    readonly left: number;
    /** The window's right edge. */
    readonly right: number;
    /** The width of the section. */
    readonly width: number;
    /** The height of the section. */
    readonly height: number;
};

/** The sides of an element, and the edges of the window, where a card stands. */
const STANDS = ["after", "before", "first", "last", "above", "below"] as const;

/** The side of a card the reader moved. */
const MOVED = "moved";

/** Where a card stands by its element, the same at every size of the window. */
type Spot = {
    /** The side of the element or edge of the window, or where the reader moved it. */
    readonly side: (typeof STANDS)[number] | typeof MOVED;
    /** The pixels it is off there. */
    readonly offset: Point;
};

/** A card's place: its box, and the element it is on. */
type Place = {
    /** The box of the card. */
    readonly card: Box;
    /** The box of the element. */
    readonly box: Box;
    /** The spot the card stands on. */
    readonly spot: Spot;
    /** The window it stands in. */
    readonly frame: Frame;
    /** What it covers and strays, the less the better. */
    readonly cost: number;
};

/** A card's place with the route of its arrow. */
type RoutedPlace = Place & {
    /** The route, none for the straight way of a card the reader moved. */
    readonly route: Route | null;
};

/** What the notes are on, as measured. */
type Measure = {
    /** The element of each note. */
    readonly elements: ReadonlyMap<Note, Element>;
    /** The box of each note's element. */
    readonly boxes: ReadonlyMap<Note, Box>;
    /** The line over each note's element, those with one. */
    readonly lines: ReadonlyMap<Note, Line>;
    /** The scroll each note's element moves with, those with one. */
    readonly scrolls: ReadonlyMap<Note, Scroll>;
    /** The window around. */
    readonly frame: Frame;
};

/** The scroll of a list or a page in the app, as measured in pixels on screen. */
type Scroll = {
    /** The element that scrolls. */
    readonly element: Element;
    /** How far it is scrolled down. */
    readonly offset: number;
    /** How far it scrolls at most. */
    readonly length: number;
    /** The box of what it shows. */
    readonly box: Box;
};

/** A line of the marker over an element: a ring around it, or a stroke below its words. */
type Line = {
    /** The box of the element. */
    readonly box: Box;
    /** The drawings, at the element's size before any zoom. */
    readonly ink: Ink;
    /** The zoom of the element. */
    readonly zoom: number;
    /** The edges to cut off, those of an element larger than its app. */
    readonly clip: string;
};

/** The notes on what the demo shows: those whose elements are in view, and their boxes. */
export class NoteState {
    /** The box of each note's element, once measured. */
    readonly boxes: Accessor<ReadonlyMap<Note, Box> | undefined>;
    /** The element of each note, once measured. */
    readonly elements: Accessor<ReadonlyMap<Note, Element> | undefined>;
    /** The line over each note's element, once measured. */
    readonly lines: Accessor<ReadonlyMap<Note, Line> | undefined>;
    /** The scroll each note's element moves with, once measured. */
    readonly scrolls: Accessor<ReadonlyMap<Note, Scroll> | undefined>;
    /** The element that scrolls right now. */
    readonly scroller: Accessor<Element | undefined>;
    /** The window around, once measured. */
    readonly frame: Accessor<Frame | undefined>;
    /** The notes on the place shown, in view or not. */
    readonly all: Accessor<readonly Note[]>;
    /** The notes shown, the most telling first. */
    readonly shown: Accessor<readonly Note[]>;
    /** The section around the demo. */
    readonly section: Accessor<HTMLElement | undefined>;
    /** The note the reader tapped, undefined for none. */
    readonly picked: Accessor<Note | undefined>;
    /** Pick a note, or none. */
    readonly pick: (note: Note | undefined) => void;

    /** The note a pointer is on. */
    readonly selected: Accessor<Note | undefined>;
    /** Select the note a pointer is on, or none. */
    readonly select: (note: Note | undefined) => void;

    /** Follow a demo in a section. */
    constructor(demo: Accessor<Demo>, section: Accessor<HTMLElement | undefined>) {
        // select nothing at first
        const [selected, setSelected] = createSignal<Note | undefined>(undefined, {
            ownedWrite: true,
        });
        this.selected = selected;
        this.select = (note) => void setSelected(() => note);

        // read the notes on the place shown
        const environment = useEnvironment();
        const all = createMemo(() => notesOf(demo()), {
            equals: isSameNotes,
        });

        // find the box of each note's element, and leave alike boxes alone
        const timeouts = { rest: new Timeout(), arrival: new Timeout(), scroll: new Timeout() };
        const [scroller, setScroller] = createSignal<Element | undefined>(undefined, {
            ownedWrite: true,
        });
        const [latest, setMeasure] = createSignal<Measure | undefined>(undefined, {
            equals: isSameMeasure,
            ownedWrite: true,
        });
        const [picked, setPicked] = createSignal<Note | undefined>(undefined);
        this.all = all;
        this.section = section;
        this.picked = () => this.shown().find((note) => note === picked());
        this.pick = (note) => setPicked(() => note);
        this.boxes = () => latest()?.boxes;
        this.elements = () => latest()?.elements;
        this.lines = () => latest()?.lines;
        this.scrolls = () => latest()?.scrolls;
        this.scroller = scroller;
        this.frame = () => latest()?.frame;
        this.shown = createMemo(() => {
            const found = this.boxes();

            return all().filter((note) => found === undefined || found.has(note));
        });

        // follow them, once a new place has settled
        let last: readonly Note[] | undefined;
        const chosen = createMemo(() => this.picked());
        createEffect(
            () => [section(), all(), chosen()] as const,
            ([element, notes, note]) => {
                const wait = notes === last ? 0 : ARRIVAL_MILLISECONDS;
                last = notes;

                return element === undefined
                    ? undefined
                    : followNotes(
                          element,
                          notes,
                          note,
                          environment.display,
                          { ...timeouts, wait },
                          setMeasure,
                          (moving) => void setScroller(() => moving),
                      );
            },
        );
    }
}

/** Follow the boxes of notes' elements, measured with each resize and at most once a frame. */
function followNotes(
    section: HTMLElement,
    notes: readonly Note[],
    picked: Note | undefined,
    display: Display,
    {
        rest,
        arrival,
        scroll,
        wait,
    }: {
        readonly rest: Timeout;
        readonly arrival: Timeout;
        readonly scroll: Timeout;
        readonly wait: number;
    },
    onMeasure: (measure: Measure) => void,
    onScroll: (scroller: Element | undefined) => void,
): () => void {
    // clear the highlights of the notes left
    const kept = new Set(elementsOf(section, notes).values());
    clearHighlights(section, kept);

    // measure in the next frame, once for all that changed until then
    let isArriving = wait > 0;
    let isWaiting = false;
    let isStopped = false;
    let isResizing = false;
    let scrolls: ReadonlyMap<Note, Scroll> = new Map();
    const update = () => {
        // stop once the notes are others, and wait for the place to settle
        if (isStopped || isArriving) {
            return;
        }

        // mark the elements, only the one picked if any, and tell their boxes
        const found = elementsOf(section, notes);
        const boxes = boxesOf(section, found);
        const element = picked && found.get(picked);
        const marked = element ? new Map([[picked, element]]) : found;
        const lines = highlight(section, notes, marked, isResizing);
        scrolls = scrollsOf(section, found);
        onMeasure({ elements: found, boxes, lines, scrolls, frame: frameOf(section) });
    };
    const schedule = () => {
        if (!isWaiting && !isArriving) {
            isWaiting = true;
            display
                .frame()
                .then(() => {
                    isWaiting = false;
                    update();
                })
                .catch(reportError);
        }
    };
    if (isArriving) {
        arrival.set(() => {
            isArriving = false;
            update();
        }, wait);
    } else {
        schedule();
    }

    // measure a resize before it shows, but not beside the list, whose height follows the notes
    let isObserved = false;
    const resize = () => {
        // skip the size at first, which is no resize
        if (!isObserved) {
            isObserved = true;

            return;
        }

        // draw the highlights again once it ends
        isResizing = true;
        if (window.innerWidth < WIDE) {
            schedule();
        } else {
            update();
        }
        rest.set(() => {
            isResizing = false;
            update();
        }, REST_MILLISECONDS);
    };

    // leave what moves with a scroll to the browser, and measure once it rests
    const move = ({ target }: Event) => {
        const moving = [...scrolls.values()].find(({ element }) => element === target);
        if (moving === undefined) {
            schedule();
        } else {
            onScroll(moving.element);
            scroll.set(() => {
                onScroll(undefined);
                update();
            }, REST_MILLISECONDS);
        }
    };

    // follow the demo as it changes, scrolls and resizes
    const sizes = new ResizeObserver(resize);
    const changes = new MutationObserver(schedule);
    sizes.observe(section);
    sizes.observe(document.documentElement);
    changes.observe(section, {
        attributeFilter: ["inert", "data-component"],
        childList: true,
        subtree: true,
    });
    section.addEventListener("scroll", move, { capture: true, passive: true });
    section.addEventListener("transitionend", schedule);

    return () => {
        // stop following
        isStopped = true;
        rest.clear();
        arrival.clear();
        scroll.clear();
        onScroll(undefined);
        sizes.disconnect();
        changes.disconnect();
        section.removeEventListener("scroll", move, { capture: true });
        section.removeEventListener("transitionend", schedule);
    };
}

/** Report whether two lists have the same notes in order. */
function isSameNotes(one: readonly Note[], other: readonly Note[]): boolean {
    return one.length === other.length && one.every((note, index) => note === other[index]);
}

/** Report whether the notes' elements stand where they stood, in a window as large. */
function isSameMeasure(one: Measure | undefined, other: Measure | undefined): boolean {
    return (
        one !== undefined &&
        other !== undefined &&
        isSameFrame(one.frame, other.frame) &&
        one.boxes.size === other.boxes.size &&
        one.lines.size === other.lines.size &&
        [...one.lines].every(([note, line]) => isSameLine(line, other.lines.get(note))) &&
        one.scrolls.size === other.scrolls.size &&
        [...one.scrolls].every(([note, scroll]) => isSameScroll(scroll, other.scrolls.get(note))) &&
        [...one.boxes].every(([note, box]) => {
            const next = other.boxes.get(note);

            return (
                one.elements.get(note) === other.elements.get(note) &&
                next !== undefined &&
                isSameBox(box, next)
            );
        })
    );
}

/** Report whether two lines are the same drawing in the same place. */
function isSameLine(one: Line, other: Line | undefined): boolean {
    return (
        other !== undefined &&
        one.ink === other.ink &&
        one.zoom === other.zoom &&
        one.clip === other.clip &&
        isSameBox(one.box, other.box)
    );
}

/** Report whether two scrolls are the same, as far along. */
function isSameScroll(one: Scroll, other: Scroll | undefined): boolean {
    return (
        other !== undefined &&
        one.element === other.element &&
        one.offset === other.offset &&
        one.length === other.length &&
        isSameBox(one.box, other.box)
    );
}

/** Report whether two boxes are the same. */
function isSameBox(one: Box, other: Box): boolean {
    return (
        one.x === other.x &&
        one.y === other.y &&
        one.width === other.width &&
        one.height === other.height
    );
}

/** Report whether two windows are as large. */
function isSameFrame(one: Frame, other: Frame): boolean {
    return (
        one.left === other.left &&
        one.right === other.right &&
        one.width === other.width &&
        one.height === other.height
    );
}

/** Read the window around a section. */
function frameOf(section: HTMLElement): Frame {
    const { left, width, height } = section.getBoundingClientRect();

    return { left: -left, right: document.documentElement.clientWidth - left, width, height };
}

/** Draw the lines of the marker over the app, across the frame of its window or its phone. */
export function NoteLines(properties: { readonly state: NoteState }) {
    // follow each element, so a line is drawn once for as long as its element stands
    const marked = createMemo(
        () =>
            [...(properties.state.elements() ?? [])]
                .filter(([note]) => properties.state.lines()?.has(note) === true)
                .map(([, element]) => element),
        { equals: isSameElements },
    );
    const noteOf = (element: Element) =>
        [...(properties.state.elements() ?? [])].find(([, each]) => each === element)?.[0];

    return (
        <div data-notes="" aria-hidden="true" {...style.attrs(styles.lines)}>
            <For each={marked()}>
                {(element) => {
                    // find the line of the element's note
                    const note = createMemo(() => noteOf(element));
                    const line = () => {
                        const own = note();

                        return own === undefined ? undefined : properties.state.lines()?.get(own);
                    };
                    const scroll = () => {
                        const own = note();

                        return own === undefined ? undefined : properties.state.scrolls()?.get(own);
                    };

                    return (
                        <Show when={line()}>
                            {(drawn) => (
                                <ScrollLayer scroll={scroll()}>
                                    <NoteLine
                                        line={drawn()}
                                        offset={scroll()?.offset ?? 0}
                                        isSelected={properties.state.selected() === note()}
                                        section={properties.state.section()}
                                    />
                                </ScrollLayer>
                            )}
                        </Show>
                    );
                }}
            </For>
        </div>
    );
}

/** Move what is on an element with its scroll, cut off where the scroll shows no more. */
function ScrollLayer(properties: {
    /** The scroll, undefined for an element that stands still. */
    readonly scroll: Scroll | undefined;
    /** What is on the element, placed as if nothing were scrolled. */
    readonly children: JSX.Element;
}) {
    // follow the scroller, and start again only for another or another length
    const [layer, setLayer] = createSignal<HTMLElement | undefined>(undefined);
    const track = createMemo(() => properties.scroll, {
        equals: (one, other) => one?.element === other?.element && one?.length === other?.length,
    });
    createEffect(
        () => [layer(), track()] as const,
        ([element, scroll]) => {
            if (element === undefined || scroll === undefined) {
                return undefined;
            }
            const end = `translateY(${String(-scroll.length)}px)`;
            const animation = element.animate(
                { transform: ["translateY(0)", end] },
                { timeline: new ScrollTimeline({ source: scroll.element }), fill: "both" },
            );

            return () => animation.cancel();
        },
    );

    // leave the strokes their bleed over both edges, and the sides open
    const clip = () => {
        const box = properties.scroll?.box;

        return box === undefined
            ? "none"
            : `inset(${String(box.y - BLEED)}px -100vw calc(100% - ${String(box.y + box.height + BLEED)}px))`;
    };

    return (
        <div {...style.attributes([styles.layer], { "clip-path": clip() })}>
            <div ref={setLayer} {...style.attrs(styles.layer)}>
                {properties.children}
            </div>
        </div>
    );
}

/** Draw the line over an element, which the pen goes over again and boils while selected. */
function NoteLine(properties: {
    /** The line. */
    readonly line: Line;
    /** How far the element is scrolled down. */
    readonly offset: number;
    /** Whether a pointer is on its note. */
    readonly isSelected: boolean;
    /** The section around. */
    readonly section: HTMLElement | undefined;
}) {
    // show the drawing at rest, or another
    const boil = useBoil(
        () => properties.isSelected,
        () => properties.section,
    );
    const drawing = (index: number) => properties.line.ink.drawings[index] ?? [];

    return (
        <svg
            data-line=""
            data-selected={properties.isSelected ? "" : undefined}
            viewBox={`0 0 ${String(properties.line.ink.width)} ${String(properties.line.ink.height)}`}
            preserveAspectRatio="none"
            {...style.attributes([styles.ink], styleOf(properties.line, properties.offset))}
        >
            {/* At rest, which goes as the pen comes by */}
            <g data-ink={boil().isFresh ? "going" : boil().drawing === 0 ? "rest" : "gone"}>
                <Strokes strokes={drawing(0)} />
            </g>

            {/* Drawn again */}
            <Show when={boil().drawing > 0}>
                <g data-ink={boil().isFresh ? "fresh" : "boil"}>
                    <Strokes strokes={drawing(boil().drawing)} />
                </g>
            </Show>
        </svg>
    );
}

/** Draw the strokes of a drawing, each after the one before. */
function Strokes(properties: { readonly strokes: readonly Stroke[] }) {
    return (
        <For each={properties.strokes} keyed={false}>
            {(stroke, index) => (
                <path
                    d={stroke().path}
                    pathLength={1}
                    stroke-width={stroke().width}
                    style={{
                        "--stroke": String(index),
                        "--strokes": String(properties.strokes.length),
                    }}
                />
            )}
        </For>
    );
}

/** Report whether two lists have the same elements in order. */
function isSameElements(one: readonly Element[], other: readonly Element[]): boolean {
    return one.length === other.length && one.every((element, index) => element === other[index]);
}

/** Place a line over its element, as large as the element with the bleed of its strokes. */
function styleOf({ box, zoom, clip }: Line, offset: number): Readonly<Record<string, string>> {
    return {
        "clip-path": clip,
        height: `${String(box.height / zoom + 2 * BLEED)}px`,
        left: `${String(box.x - BLEED * zoom)}px`,
        top: `${String(box.y + offset - BLEED * zoom)}px`,
        transform: `scale(${String(zoom)})`,
        width: `${String(box.width / zoom + 2 * BLEED)}px`,
    };
}

/** List the notes under the demo on a phone or a tablet, each numbered as what it is on. */
export function NoteList(properties: { readonly state: NoteState }) {
    // read who writes them
    const demo = useDemo();
    const writer = () => demo().space.contacts.find(WRITER);
    const isPicked = (note: Note) => properties.state.picked() === note;
    const scrollOf = (note: Note) => properties.state.scrolls()?.get(note);

    // find the number of a note on its element and in the list
    const marks = new Map<Note, HTMLElement>();
    const rows = new Map<Note, HTMLElement>();

    // pick a note and go to its other number, or let it go
    const pick = (note: Note, others: ReadonlyMap<Note, HTMLElement>) => {
        properties.state.pick(isPicked(note) ? undefined : note);
        others.get(note)?.scrollIntoView({ block: "center", behavior: "smooth" });
    };

    return (
        <>
            {/* Numbers on the elements */}
            <div data-notes="" {...style.attrs(styles.numbers)}>
                <For each={properties.state.shown()}>
                    {(note, index) => (
                        <Show when={properties.state.boxes()?.get(note)}>
                            {(box) => (
                                <ScrollLayer scroll={scrollOf(note)}>
                                    <NoteNumber
                                        onElement={(element) => marks.set(note, element)}
                                        number={index() + 1}
                                        isPicked={isPicked(note)}
                                        onClick={() => pick(note, rows)}
                                        xstyle={[
                                            styles.mark,
                                            properties.state.picked() !== undefined &&
                                                !isPicked(note) &&
                                                styles.faded,
                                            styles.at(
                                                `${String(Math.max(NUMBER_MARGIN, box().x - NUMBER_REACH))}px`,
                                                `${String(box().y + (scrollOf(note)?.offset ?? 0) - NUMBER_REACH)}px`,
                                            ),
                                        ]}
                                    />
                                </ScrollLayer>
                            )}
                        </Show>
                    )}
                </For>
            </div>

            {/* Notes */}
            <Show when={properties.state.shown().length > 0 && writer()}>
                {(contact) => (
                    <div data-notes="" {...style.attrs(text.base, styles.list)}>
                        <div {...style.attrs(styles.writer)}>
                            <ContactFace id={contact().id} />
                            {contact().title}
                        </div>
                        <For each={properties.state.shown()}>
                            {(note, index) => (
                                <div
                                    role="note"
                                    {...style.attrs(
                                        styles.entry,
                                        isPicked(note) && styles.pickedEntry,
                                    )}
                                >
                                    <NoteNumber
                                        onElement={(element) => rows.set(note, element)}
                                        number={index() + 1}
                                        isPicked={isPicked(note)}
                                        onClick={() => pick(note, marks)}
                                        xstyle={styles.whole}
                                    />
                                    <div {...style.attrs(styles.thread)}>
                                        <For each={note.says}>
                                            {(said) => (
                                                <div>
                                                    <Rich message={said} />
                                                </div>
                                            )}
                                        </For>
                                        <div {...style.attrs(styles.above)}>
                                            <Reactions reactions={note.reactions} />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </For>
                    </div>
                )}
            </Show>
        </>
    );
}

/** Draw the number of a note as a button, the same on its element and in the list. */
function NoteNumber(properties: {
    readonly onElement: (element: HTMLElement) => void;
    readonly number: number;
    readonly isPicked: boolean;
    readonly onClick: () => void;
    readonly xstyle?: style.Styles;
}) {
    const locale = useLocale();

    return (
        <button
            ref={(element) => properties.onElement(element)}
            type="button"
            aria-pressed={properties.isPicked ? "true" : "false"}
            aria-label={locale().render(t`Comment ${argument("number")}`, {
                number: String(properties.number),
            })}
            onClick={() => properties.onClick()}
            {...style.attrs(state.focus, styles.number, properties.xstyle)}
        >
            {properties.number}
        </button>
    );
}

/** Show the notes around the demo: a card for each with room, a pin for the others. */
export function Notes(properties: { readonly state: NoteState }) {
    // read the notes and their boxes
    const notes = () => properties.state.shown();
    const boxes = () => properties.state.boxes() ?? new Map<Note, Box>();

    // remember the note opened last, which comes first
    const [first, setFirst] = createSignal<Note | undefined>(undefined);

    // find the rows, panels and dialogs around the elements, to keep them in sight
    const areasIn = (section: HTMLElement) =>
        boxesIn(section, AREAS).filter((area) =>
            [...boxes().values()].some((box) => isOverlapping(area, box)),
        );

    // remember the cards the reader closed or moved, and the size of each
    const [closed, setClosed] = createSignal<ReadonlySet<Note>>(new Set());
    const [sizes, setSizes] = createSignal<ReadonlyMap<Note, Size>>(new Map(), {
        ownedWrite: true,
    });
    const [moved, setMoved] = createSignal<ReadonlyMap<Note, Spot>>(new Map());

    // order the cards down or up, so their arrows never cross, those the reader moved first
    const topOf = (note: Note) => boxes().get(note)?.y ?? 0;
    const inOrder = (way: "down" | "up" = "down") => {
        const sorted = notes().toSorted(
            (one, other) =>
                Number(moved().has(other)) - Number(moved().has(one)) ||
                (topOf(one) - topOf(other)) * (way === "down" ? 1 : -1),
        );
        const chosen = sorted.find((note) => note === first());

        return chosen === undefined
            ? sorted
            : [chosen, ...sorted.filter((note) => note !== chosen)];
    };

    // remember where the cards stood in each place, also while the reader is elsewhere
    const stands = new Map<string, ReadonlyMap<Note, Place>>();

    // place each card that covers neither another card nor another note's element
    const places = createMemo<ReadonlyMap<Note, RoutedPlace>>((before) => {
        // leave a narrow window to the list
        const section = properties.state.section();
        const frame = properties.state.frame();
        if (section === undefined || frame === undefined || window.innerWidth < WIDE) {
            return new Map();
        }

        // find what the cards leave in sight
        const surroundings = {
            heads: headBoxesOf(section),
            targets: [...boxes().values()],
            areas: areasIn(section),
            apps: boxesIn(section, APPS),
            frame,
        };

        // place one after another, half of them on each side
        const open = notes().filter((note) => !closed().has(note));
        const left = leftOf(open, boxes(), frame.width / 2);

        // leave the cards where they stood here, else where they stand
        const visited = properties.state.all().map(keyOf).join("\n");
        const stood = stands.get(visited) ?? new Map<Note, Place>(before);

        // wait until every card is measured, so all find their places together
        if (open.some((note) => boxes().has(note) && !sizes().has(note))) {
            return new Map([...(before ?? [])].filter(([note]) => open.includes(note)));
        }
        const placedIn = (order: readonly Note[]) => {
            // count what the places cost together
            const placed = new Map<Note, Place>();
            let cost = 0;
            for (const note of order) {
                // skip a card closed, or not measured yet
                const box = boxes().get(note);
                const size = sizes().get(note);
                if (box === undefined || size === undefined || closed().has(note)) {
                    continue;
                }

                // leave a card where the reader moved it, else take the best place
                const own = moved().get(note);
                const place =
                    own === undefined
                        ? placeOf(box, size, {
                              ...surroundings,
                              last: stood.get(note),
                              isLeft: left.has(note),
                              cards: [...placed.values()].map(({ card }) => card),
                          })
                        : {
                              card: within(cardAt(own, box, size, frame), frame),
                              box,
                              spot: own,
                              frame,
                              cost: 0,
                          };
                cost += place?.cost ?? MISSING_COST;
                if (place !== undefined) {
                    placed.set(note, place);
                }
            }

            return { placed, cost };
        };

        // take the order that leaves more room, the cards that stood first
        const settled = (way: "down" | "up") =>
            inOrder(way).toSorted(
                (one, other) => Number(stood.has(other)) - Number(stood.has(one)),
            );
        const down = placedIn(settled("down"));
        const up = placedIn(settled("up"));
        const { placed } = up.cost < down.cost ? up : down;
        stands.set(visited, new Map([...stood, ...placed]));

        // leave an arrow on its route through a resize
        const routes = new Map(
            [...placed].flatMap(([note, place]) => {
                const last = before?.get(note);

                return last !== undefined && isKept(last, place) ? [[note, last.route]] : [];
            }),
        );

        // run the others once every card stands
        const isRouted = placed.size > routes.size;
        const obstacles = isRouted ? [...boxesIn(section, OBSTACLES), ...textBoxesIn(section)] : [];
        const cards = [...placed.values()].map(({ card }) => card);

        return new Map(
            [...placed].map(([note, place]) => {
                const others = cards.filter((card) => card !== place.card);
                const route =
                    place.spot.side === MOVED
                        ? null
                        : (routes.get(note) ?? routeOf(place, obstacles, others));

                return [note, { ...place, route }];
            }),
        );
    });

    // hide the arrow and the pin of a note whose element moves with a scroll
    const isMoving = (note: Note) => {
        const scroller = properties.state.scroller();

        return (
            scroller !== undefined && properties.state.scrolls()?.get(note)?.element === scroller
        );
    };

    // select the note under a pointer, and boil what it is on
    const { selected } = properties.state;
    useSelection(properties.state, places);
    createEffect(
        () => {
            const selection = selected();

            return {
                section: properties.state.section(),
                element: selection && properties.state.elements()?.get(selection),
            };
        },
        ({ section, element }) => {
            // let the others step back
            if (section === undefined || element === undefined) {
                return undefined;
            }
            section.toggleAttribute("data-selecting", true);
            Marker.select(element, true);

            return () => {
                section.toggleAttribute("data-selecting", false);
                Marker.select(element, false);
            };
        },
    );

    // draw each card placed, until the motion of its leaving ends
    const cards = new ListTransition(() => inOrder().filter((note) => places().has(note)), keyOf);

    return (
        <div data-notes="" {...style.attrs(styles.notes)}>
            {/* Pins of the notes without a card */}
            <For
                each={notes().filter(
                    (note) => !places().has(note) && sizes().has(note) && !isMoving(note),
                )}
            >
                {(note) => (
                    <Show when={boxes().get(note)}>
                        {(box) => (
                            <Pin
                                box={box()}
                                onClick={() => {
                                    setClosed(
                                        (all) => new Set([...all].filter((each) => each !== note)),
                                    );
                                    setFirst(note);
                                }}
                            />
                        )}
                    </Show>
                )}
            </For>

            {/* Hidden copies, which measure the cards */}
            <For each={notes()}>
                {(note) => (
                    <Sizer
                        note={note}
                        onMeasure={(size) => setSizes((all) => new Map([...all, [note, size]]))}
                    />
                )}
            </For>

            {/* Cards */}
            <For each={cards.items()}>
                {(note, index) => (
                    <Card
                        note={note}
                        place={places().get(note)}
                        index={untrack(index)}
                        selection={selected()}
                        isMoving={isMoving(note)}
                        attributes={cards.attributes(keyOf(note))}
                        onMove={(to) => setMoved((all) => new Map([...all, [note, to]]))}
                        onClose={() => setClosed((all) => new Set([...all, note]))}
                    />
                )}
            </For>
        </div>
    );
}

/** Draw a closed note as a pin on its element, which opens it. */
function Pin(properties: { readonly box: Box; readonly onClick: () => void }) {
    const locale = useLocale();

    return (
        <button
            type="button"
            aria-label={locale().render(t.context("action")`Open comment`)}
            onClick={() => properties.onClick()}
            {...style.attrs(
                styles.pin,
                state.focus,
                styles.at(
                    `${String(properties.box.x + properties.box.width - PIN / 3)}px`,
                    `${String(properties.box.y - PIN * 0.75)}px`,
                ),
            )}
        >
            <ContactFace id="florian" />
        </button>
    );
}

/** Read the key of a note: what it is on and what it says. */
function keyOf({ target, says }: Note): string {
    return `${target} ${says.map(({ id }) => id).join(" ")}`;
}

/** Measure a note's card, whose size follows its language. */
function Sizer(properties: { readonly note: Note; readonly onMeasure: (size: Size) => void }) {
    // measure the copy once drawn, and as it changes
    const [sizer, setSizer] = createSignal<HTMLElement>();
    createEffect(sizer, (element) => {
        if (element === undefined) {
            return undefined;
        }

        // follow its size
        const observer = new ResizeObserver(() =>
            properties.onMeasure({ width: element.offsetWidth, height: element.offsetHeight }),
        );
        observer.observe(element);

        return () => observer.disconnect();
    });

    return (
        <div
            ref={setSizer}
            aria-hidden="true"
            inert
            {...style.attrs(text.base, styles.card, styles.hidden)}
        >
            <NoteBody note={properties.note} />
        </div>
    );
}

/** Follow numbers at once, and glide from those shown where the key changes. */
function useGlide(
    target: Accessor<readonly number[]>,
    key: Accessor<string>,
    element: Accessor<HTMLElement | undefined>,
): Accessor<readonly number[]> {
    // show the numbers, off by what is left of the way
    const { display } = useEnvironment();
    const [offsets, setOffsets] = createSignal<readonly number[]>([], { ownedWrite: true });
    const shown = createMemo(() =>
        target().map((number, index) => number + (offsets()[index] ?? 0)),
    );

    // go a share of what is left each frame, until there
    const stop = new AbortController();
    onCleanup(() => stop.abort());
    let left: readonly number[] = [];
    let isGliding = false;
    const glide = async () => {
        // start from the frame shown
        isGliding = true;
        let before = await display.frame(stop.signal);
        while (left.length > 0) {
            // shrink the offsets by the time since the last frame
            const now = await display.frame(stop.signal);
            const share = Math.exp((before - now) / GLIDE_MILLISECONDS);
            before = now;
            left = left.map((offset) => offset * share);
            left = left.some((offset) => Math.abs(offset) > GLIDE_END) ? left : [];
            setOffsets(left);
        }
        isGliding = false;
    };

    // start from the numbers shown last
    let last: { readonly key: string; readonly shown: readonly number[] } | undefined;
    createEffect(
        () => ({ key: key(), shown: shown(), target: target() }),
        (next) => {
            // follow at once without a new key or without motion
            const from = last;
            const card = untrack(element);
            last = next;
            if (
                from === undefined ||
                from.key === next.key ||
                card === undefined ||
                isMotionReduced(card)
            ) {
                return;
            }

            // glide the way from there, on from any glide before
            last = { key: next.key, shown: from.shown };
            left = next.target.map((number, index) => (from.shown[index] ?? number) - number);
            setOffsets(left);
            if (!isGliding) {
                glide().catch((error: unknown) => {
                    if (!stop.signal.aborted) {
                        reportError(error);
                    }
                });
            }
        },
    );

    return shown;
}

/** Read the note a mouse or a pen is on: its card, what it is on, or its arrow. */
function useSelection(notes: NoteState, places: Accessor<ReadonlyMap<Note, RoutedPlace>>): void {
    const leave = () => notes.select(undefined);
    createEffect(
        () => ({ section: notes.section(), elements: notes.elements(), places: places() }),
        ({ section, elements, places: placed }) => {
            // select nothing without cards
            if (section === undefined || elements === undefined || placed.size === 0) {
                notes.select(undefined);

                return undefined;
            }

            // follow the pointer all over the page, which the arrows leave to what is below
            const move = (event: PointerEvent) => {
                if (event.pointerType !== "touch") {
                    const note = noteAt(event, section, elements, placed);
                    notes.select(note);
                }
            };
            document.addEventListener("pointermove", move, { passive: true });
            document.documentElement.addEventListener("pointerleave", leave);

            return () => {
                document.removeEventListener("pointermove", move);
                document.documentElement.removeEventListener("pointerleave", leave);
            };
        },
    );
}

/** Find the note at a pointer: by its card, else the innermost element, else the arrow. */
function noteAt(
    event: PointerEvent,
    section: HTMLElement,
    elements: ReadonlyMap<Note, Element>,
    places: ReadonlyMap<Note, RoutedPlace>,
): Note | undefined {
    // find where it is in the section
    const origin = section.getBoundingClientRect();
    const point = { x: event.clientX - origin.left, y: event.clientY - origin.top };
    const target = event.target instanceof Element ? event.target : null;

    // take the card under it, even one on the move
    const card = target?.closest("[data-card]")?.getAttribute("data-card");
    const onCard = [...places.keys()].find((note) => keyOf(note) === card);
    if (onCard !== undefined) {
        return onCard;
    }

    // take the innermost element around
    const [innermost] = [...elements]
        .filter(([note, element]) => places.has(note) && element.contains(target))
        .toSorted(([, one], [, other]) => (one.contains(other) ? 1 : -1));
    if (innermost !== undefined) {
        return innermost[0];
    }

    // take an arrow close by
    const onArrow = [...places].find(([, place]) =>
        isNear(point, lineOf(place.card, place.box, place.route)),
    );

    return onArrow?.[0];
}

/** Report whether a point is close to an arrow. */
function isNear(point: Point, line: ReturnType<typeof lineOf>): boolean {
    const points = [line.start, ...pointsOf(line), line.end];

    return points.slice(1).some((to, index) => {
        // find the nearest point of each stretch
        const from = points[index] ?? to;
        const way = { x: to.x - from.x, y: to.y - from.y };
        const length = Math.max(1, way.x ** 2 + way.y ** 2);
        const along = ((point.x - from.x) * way.x + (point.y - from.y) * way.y) / length;
        const share = Math.min(1, Math.max(0, along));

        return (
            Math.hypot(from.x + way.x * share - point.x, from.y + way.y * share - point.y) < NEAR
        );
    });
}

/** What a line shows: one of its drawings, fresh while the pen goes over the one at rest. */
type Boil = { readonly drawing: number; readonly isFresh: boolean };

/** The line at rest. */
const REST: Boil = { drawing: 0, isFresh: false };

/** Follow what a line shows: the drawing at rest, or while selected one after another. */
function useBoil(
    isSelected: Accessor<boolean>,
    element: Accessor<HTMLElement | undefined>,
): Accessor<Boil> {
    // rest at first
    const { random } = useEnvironment();
    const timeout = new Timeout();
    const [boil, setBoil] = createSignal(REST, { ownedWrite: true });

    // show any other drawing next, for as long as it comes
    const go = (last: number) => {
        // pick one of those that are neither at rest nor shown
        const step = Random.int(random, DRAWINGS - 2);
        const drawing = ((last + step) % (DRAWINGS - 1)) + 1;
        setBoil({ drawing, isFresh: false });

        // leave it for a while
        const { least, most } = BOIL_MILLISECONDS;
        timeout.set(() => go(drawing), least + Random.int(random, most - least));
    };
    createEffect(isSelected, (isBoiling) => {
        // rest without a selection or without motion
        const around = untrack(element);
        if (!isBoiling || around === undefined || isMotionReduced(around)) {
            return undefined;
        }

        // go over the line once, then boil
        setBoil({ drawing: 1, isFresh: true });
        timeout.set(() => go(1), PASS_MILLISECONDS);

        return () => {
            timeout.clear();
            setBoil(REST);
        };
    });

    return boil;
}

/** Find how far to shift a card towards its element, where it comes from and goes back to. */
function shiftOf({ card, box }: Place): Point {
    // aim from the middle of the card at that of the element
    const across = box.x + box.width / 2 - (card.x + card.width / 2);
    const down = box.y + box.height / 2 - (card.y + card.height / 2);
    const length = Math.max(1, Math.hypot(across, down));

    return {
        x: (across / length) * ENTRANCE_DISTANCE,
        y: (down / length) * ENTRANCE_DISTANCE,
    };
}

/** Draw a note as a card with an arrow to its element, at its last place while it leaves. */
function Card(properties: {
    readonly note: Note;
    readonly place: RoutedPlace | undefined;
    readonly index: number;
    readonly selection: Note | undefined;
    readonly isMoving: boolean;
    readonly attributes: ReturnType<ListTransition<Note>["attributes"]>;
    readonly onMove: (to: Spot) => void;
    readonly onClose: () => void;
}) {
    // remember the last place
    const place = createMemo<RoutedPlace>((before) =>
        present(properties.place ?? before, "a place for the card"),
    );

    return (
        <PlacedCard
            note={properties.note}
            place={place()}
            index={properties.index}
            selection={properties.selection}
            isMoving={properties.isMoving}
            attributes={properties.attributes}
            onMove={properties.onMove}
            onClose={properties.onClose}
        />
    );
}

/** Draw a card at its place, its arrow attached while it glides. */
function PlacedCard(properties: {
    readonly note: Note;
    readonly place: RoutedPlace;
    readonly index: number;
    readonly selection: Note | undefined;
    readonly isMoving: boolean;
    readonly attributes: ReturnType<ListTransition<Note>["attributes"]>;
    readonly onMove: (to: Spot) => void;
    readonly onClose: () => void;
}) {
    // follow the pointer while dragged, else glide to each new spot
    const locale = useLocale();
    const [card, setCard] = createSignal<HTMLElement>();
    const [dragged, setDragged] = createSignal<Box | undefined>(undefined);
    const corner = useGlide(
        () => {
            const { x, y } = dragged() ?? properties.place.card;

            return [x, y];
        },
        () => (dragged() === undefined ? spotKeyOf(properties.place.spot) : MOVED),
        card,
    );
    const box = (): Box => {
        const [x = 0, y = 0] = corner();

        return { ...properties.place.card, x, y };
    };

    // turn the arrow from its last route to the next, straight for a card on the move
    const routes = createMemo<Turn>((before) => {
        const to = dragged() === undefined ? properties.place.route : null;

        return before === undefined
            ? { from: to, to, at: 0 }
            : isSameRoute(before.to, to)
              ? before
              : { from: before.to, to, at: before.at + TURN };
    });
    const turned = useGlide(
        () => [routes().at],
        () => String(routes().at),
        card,
    );
    const line = () => {
        // mix both routes by what is left of the turn
        const { from, to, at } = routes();
        const left = Math.min(1, (at - (turned()[0] ?? at)) / TURN);
        const next = lineOf(box(), properties.place.box, to);

        return left <= 0 ? next : mixed(next, lineOf(box(), properties.place.box, from), left);
    };
    const isShort = () => {
        const { start, end } = line();

        return Math.hypot(end.x - start.x, end.y - start.y) < SHORTEST;
    };

    // boil the arrow while selected, and let it step back for another
    const isSelected = () => properties.selection === properties.note;
    const isAside = () => properties.selection !== undefined && !isSelected();
    const boil = useBoil(isSelected, card);
    const shaken = () => {
        const { middle, ...ends } = line();
        const off = present(SHAKES[boil().drawing], "a drawing of the arrow");

        return { ...ends, middle: { x: middle.x + off.x, y: middle.y + off.y } };
    };

    // come in after the cards before it, from its element
    const isLeaving = () => properties.attributes.inert;
    const delay = untrack(() => properties.index * STAGGER_MILLISECONDS);
    const shift = () => shiftOf(properties.place);

    // tilt it away from what it is on
    const isBefore = () => properties.place.card.x < properties.place.box.x;

    // drag the card with a mouse or a pen, a finger scrolls the page
    let grip: Point | undefined;
    const grab = (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
        const isControl = event.target instanceof Element && event.target.closest("button, a");
        if (isControl === null && event.pointerType !== "touch") {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            grip = { x: event.clientX - box().x, y: event.clientY - box().y };
        }
    };
    const drag = (event: PointerEvent) => {
        if (grip !== undefined) {
            const { card: place, frame } = properties.place;
            const to = { ...place, x: event.clientX - grip.x, y: event.clientY - grip.y };
            setDragged(within(to, frame));
        }
    };
    const drop = () => {
        // leave it there, at the same way from its element
        const to = dragged();
        const { box: on } = properties.place;
        grip = undefined;
        if (to !== undefined) {
            properties.onMove({ side: MOVED, offset: { x: to.x - on.x, y: to.y - on.y } });
            setDragged(undefined);
        }
    };

    return (
        <>
            {/* Arrow */}
            <svg
                aria-hidden="true"
                {...style.attrs(
                    styles.arrow,
                    isAside() && styles.lighter,
                    (isShort() || properties.isMoving) && styles.clear,
                    isLeaving() && styles.fading,
                )}
            >
                <path
                    d={ArrowPath.line(shaken())}
                    pathLength={1}
                    {...style.attrs(
                        styles.stroke,
                        styles.line,
                        styles.delay(`calc(${String(delay)}ms + ${motion.durationMedium})`),
                    )}
                />
                <path
                    d={ArrowPath.heads(ENDS, line())
                        .map(({ path }) => path)
                        .join(" ")}
                    {...style.attrs(
                        styles.stroke,
                        styles.head,
                        styles.delay(
                            `calc(${String(delay)}ms + ${motion.durationMedium} + ${motion.durationLong})`,
                        ),
                    )}
                />

                {/* Pass of the pen */}
                <Show when={isSelected()}>
                    <path
                        d={ArrowPath.line(line())}
                        pathLength={1}
                        {...style.attrs(styles.stroke, styles.pass)}
                    />
                </Show>
            </svg>

            {/* Card */}
            <div
                ref={(element: HTMLElement) => {
                    setCard(element);
                    properties.attributes.ref(element);
                }}
                role="note"
                data-card={keyOf(properties.note)}
                inert={isLeaving()}
                data-leaving={properties.attributes["data-leaving"]}
                onPointerDown={grab}
                onPointerMove={drag}
                onPointerUp={drop}
                onPointerCancel={drop}
                {...style.attrs(
                    text.base,
                    styles.card,
                    isAside() && styles.aside,
                    isSelected() && styles.tilted(isBefore() ? "-0.75deg" : "0.75deg"),
                    dragged() !== undefined && styles.raised,
                    styles.at(`${String(box().x)}px`, `${String(box().y)}px`),
                    styles.shift(`${String(shift().x)}px`, `${String(shift().y)}px`),
                    isLeaving() ? styles.leaving : styles.entering,
                    !isLeaving() && styles.delay(`${String(delay)}ms`),
                )}
            >
                <NoteBody note={properties.note} />

                {/* Close */}
                <button
                    type="button"
                    aria-label={locale().render(t.context("action")`Close comment`)}
                    onClick={() => properties.onClose()}
                    {...style.attrs(styles.close, state.focus)}
                >
                    <Icon icon="x" size={14} />
                </button>
            </div>
        </>
    );
}

/** Draw what a note says, and the reactions to it. */
function NoteBody(properties: { readonly note: Note }) {
    const demo = useDemo();

    return (
        <>
            {/* Messages */}
            <div {...style.attrs(styles.say)}>
                <ContactFace id={WRITER} />
                <div {...style.attrs(styles.thread)}>
                    <For each={properties.note.says}>
                        {(said, index) => (
                            <div>
                                <Show when={index() === 0}>
                                    <div {...style.attrs(styles.author)}>
                                        {demo().space.contacts.find(WRITER)?.title}
                                    </div>
                                </Show>
                                <Rich message={said} />
                            </div>
                        )}
                    </For>
                </div>
            </div>

            {/* Reactions */}
            <Show when={Object.keys(properties.note.reactions).length > 0}>
                <div {...style.attrs(styles.reactions)}>
                    <Reactions reactions={properties.note.reactions} />
                </div>
            </Show>
        </>
    );
}

/** Find the notes' elements in view. */
function elementsOf(section: HTMLElement, all: readonly Note[]): ReadonlyMap<Note, Element> {
    // find the elements in view
    const found = all.flatMap((note) => {
        const element = [...section.querySelectorAll(note.target)].find(
            (each) => each.closest("[data-notes]") === null && isInView(each),
        );

        return element === undefined ? [] : [[note, element] as const];
    });

    return new Map(found.slice(0, NOTE_LIMIT));
}

/** Clear the highlights in the section, except on some elements. */
function clearHighlights(section: HTMLElement, except: ReadonlySet<Element>): void {
    for (const element of section.querySelectorAll("[data-highlight]")) {
        if (!except.has(element)) {
            Marker.clear(element);
        }
    }
}

/** Highlight the notes' elements in the section, and find the lines to draw over them. */
function highlight(
    section: HTMLElement,
    notes: readonly Note[],
    found: ReadonlyMap<Note, Element>,
    isResizing: boolean,
): ReadonlyMap<Note, Line> {
    // clear the elements left
    clearHighlights(section, new Set(found.values()));

    // mark the others, each in another way than the notes beside, none for one out of view
    const origin = section.getBoundingClientRect();

    return new Map(
        [...found].flatMap(([note, element]) => {
            const drawing = { seed: note.target, turn: notes.indexOf(note) };
            const ink = element === section ? undefined : Marker.draw(element, drawing, isResizing);

            return ink === undefined ? [] : [[note, lineOver(element, ink, origin)] as const];
        }),
    );
}

/** Find where the line of an element lies in the section. */
function lineOver(element: Element, ink: Ink, origin: DOMRect): Line {
    // read the zoom around the element
    const outer = element.getBoundingClientRect();
    const width = element instanceof HTMLElement ? element.offsetWidth : outer.width;
    const zoom = outer.width / Math.max(1, width);

    // cut the line where the element runs out of its app
    const page = element.closest(PAGES)?.getBoundingClientRect() ?? outer;
    const cuts = [
        page.top - outer.top,
        outer.right - page.right,
        outer.bottom - page.bottom,
        page.left - outer.left,
    ].map((over) => (over > 1 ? `${String(over / zoom + BLEED)}px` : "0px"));

    return { box: boxIn(outer, origin), ink, zoom, clip: `inset(${cuts.join(" ")})` };
}

/** Find the scroll each note's element moves with, none where the browser cannot follow one. */
function scrollsOf(
    section: HTMLElement,
    found: ReadonlyMap<Note, Element>,
): ReadonlyMap<Note, Scroll> {
    // measure while nothing follows
    const origin = section.getBoundingClientRect();
    if (!("ScrollTimeline" in globalThis)) {
        return new Map();
    }

    return new Map(
        [...found].flatMap(([note, element]) => {
            const scroller = scrollerOf(element, section);

            return scroller === undefined ? [] : [[note, scrollIn(scroller, origin)] as const];
        }),
    );
}

/** Measure a scroller in the section, in pixels on screen. */
function scrollIn(element: HTMLElement, origin: DOMRect): Scroll {
    const outer = element.getBoundingClientRect();
    const zoom = outer.height / Math.max(1, element.offsetHeight);

    return {
        element,
        offset: element.scrollTop * zoom,
        length: (element.scrollHeight - element.clientHeight) * zoom,
        box: boxIn(outer, origin),
    };
}

/** Find what an element scrolls down with, undefined for one that stands or sticks. */
function scrollerOf(element: Element, section: HTMLElement): HTMLElement | undefined {
    for (let each: Element | null = element; each !== null && each !== section;) {
        // stop at one that leaves the flow of the scroll
        const { position } = getComputedStyle(each);
        const around: HTMLElement | null = each.parentElement;
        if (position === "sticky" || position === "fixed" || around === null) {
            return undefined;
        }

        // take the first around that has more than it shows
        const { overflowY } = getComputedStyle(around);
        const isScroller = overflowY === "auto" || overflowY === "scroll";
        if (isScroller && around.scrollHeight > around.clientHeight + 1) {
            return around;
        }
        each = around;
    }

    return undefined;
}

/** Find the boxes of the title, the switcher and your avatar, which no card covers. */
function headBoxesOf(section: HTMLElement): readonly Box[] {
    return boxesIn(section, `[data-head] > *, [data-app="Settings"]`);
}

/** Find the boxes of the elements a selector matches in the section. */
function boxesIn(section: HTMLElement, selector: string): readonly Box[] {
    const origin = section.getBoundingClientRect();

    return [...section.querySelectorAll(selector)].map((element) =>
        boxIn(element.getBoundingClientRect(), origin),
    );
}

/** Find the boxes of the text in the section, less that of the notes. */
function textBoxesIn(section: HTMLElement): readonly Box[] {
    // walk over the text of the demo
    const origin = section.getBoundingClientRect();
    const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT, (node) =>
        node.parentElement?.closest("[data-notes]") === null
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT,
    );
    const range = document.createRange();
    const boxes: Box[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        range.selectNodeContents(node);
        boxes.push(...[...range.getClientRects()].map((rectangle) => boxIn(rectangle, origin)));
    }

    return boxes;
}

/** Find the boxes of the notes' elements. */
function boxesOf(section: HTMLElement, found: ReadonlyMap<Note, Element>): ReadonlyMap<Note, Box> {
    const origin = section.getBoundingClientRect();

    return new Map(
        [...found].map(([note, element]) => [note, boxIn(Marker.boxOf(element), origin)]),
    );
}

/** Report whether an element is in view in the window around it. */
function isInView(element: Element): boolean {
    // skip one folded away with its rail
    if (element.closest("[inert][data-slot=rail]") !== null) {
        return false;
    }

    // skip one under another on a phone, such as a list under the object open, but not a number
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    const over =
        window.innerWidth < WIDE
            ? document
                  .elementsFromPoint((left + right) / 2, middle)
                  .find((each) => each.closest("[data-notes]") === null)
            : undefined;
    if (over !== undefined && !element.contains(over) && !over.contains(element)) {
        return false;
    }

    // skip one scrolled out of its sidebar
    const panel = element.closest("[data-slot=panel-content]")?.getBoundingClientRect();
    if (panel !== undefined && (top < panel.top - 1 || bottom > panel.bottom + 1)) {
        return false;
    }

    // compare its middle to the page around, less the rail's footer over the apps
    const page = element.closest(PAGES)?.getBoundingClientRect();
    const you = element
        .closest('[data-component="AppRail"]')
        ?.querySelector('[data-app="Settings"]');
    const footer = you === element ? undefined : you?.getBoundingClientRect();

    return (
        right > left &&
        (page === undefined ||
            (middle > page.top &&
                middle < page.bottom &&
                (bottom - top > page.height / 2 ||
                    (top >= page.top - 1 && bottom <= page.bottom + 1)) &&
                left >= page.left - 1 &&
                right <= page.right + 1)) &&
        (footer === undefined || middle < footer.top)
    );
}

/** Pick the notes whose cards stand on the left: those furthest left, up to half on a side. */
function leftOf(
    notes: readonly Note[],
    boxes: ReadonlyMap<Note, Box>,
    middle: number,
): ReadonlySet<Note> {
    // measure how far each element is off the middle
    const offsetOf = (note: Note) => {
        const box = boxes.get(note);

        return box === undefined ? 0 : box.x + box.width / 2 - middle;
    };

    // tell how clearly it is on a side: a wide one reaches both
    const clearnessOf = (note: Note) =>
        Math.abs(offsetOf(note)) / Math.max(1, boxes.get(note)?.width ?? 1);

    // give each its own side until that is full, the clearest first
    const half = Math.ceil(notes.length / 2);
    const left = new Set<Note>();
    const right = new Set<Note>();
    const sorted = notes.toSorted((one, other) => clearnessOf(other) - clearnessOf(one));
    for (const note of sorted) {
        const isLeft = right.size >= half || (offsetOf(note) < 0 && left.size < half);
        (isLeft ? left : right).add(note);
    }

    return left;
}

/** What stands around a card to place. */
type Surroundings = {
    /** The place the card stands on, undefined for a new one. */
    readonly last: Place | undefined;
    /** Whether it belongs on the left. */
    readonly isLeft: boolean;
    /** The cards placed before. */
    readonly cards: readonly Box[];
    /** The boxes of the title, the switcher and your avatar. */
    readonly heads: readonly Box[];
    /** The boxes the notes are on. */
    readonly targets: readonly Box[];
    /** The rows, panels and dialogs around them. */
    readonly areas: readonly Box[];
    /** The app, and a window beside it. */
    readonly apps: readonly Box[];
    /** The window. */
    readonly frame: Frame;
};

/** Place a card near a box where it covers the least, none without room. */
function placeOf(box: Box, size: Size, around: Surroundings): Place | undefined {
    // try each side at each offset, where the card stands before any other place
    const { cards, heads, targets, areas, apps, frame } = around;
    const last = around.last && spotAfter(around.last, box, size, frame);
    const spots = NUDGES.flatMap((nudge) =>
        STANDS.map((side): Spot => {
            const isAlong = side === "above" || side === "below";

            return { side, offset: isAlong ? { x: nudge, y: 0 } : { x: 0, y: nudge } };
        }),
    );

    // leave out those above the view or over what no card covers
    const room = [...(last === undefined || last.side === MOVED ? [] : [last]), ...spots]
        .map((spot) => ({ spot, card: cardAt(spot, box, size, frame) }))
        .filter(
            ({ card }) =>
                card.y >= 0 &&
                ![...cards, ...heads, ...targets].some((each) => isOverlapping(card, each)),
        );

    // leave a card where it stands in the same window
    const [stand] = room;
    const isStanding =
        around.last !== undefined &&
        last !== undefined &&
        stand !== undefined &&
        isSameFrame(around.last.frame, frame) &&
        isSameSpot(stand.spot, last);
    if (isStanding) {
        return { ...stand, box, frame, cost: 0 };
    }

    // tell the side of the window a card stands on, the one it stood on before
    const middle = frame.width / 2;
    const isLeft = (card: Box) => card.x + card.width / 2 < middle;
    const isOnLeft = around.last === undefined ? around.isLeft : isLeft(around.last.card);

    // take the one that covers and strays the least
    const costOf = ({ card, spot }: Pick<Place, "card" | "spot">) =>
        sum(areas.map((area) => overlapOf(card, area))) * COST.area +
        sum(apps.map((app) => overlapOf(card, app))) * COST.app +
        distanceOf(card, box) * DISTANCE_COST +
        Math.abs(card.y + card.height / 2 - (box.y + box.height / 2)) * LEVEL_COST +
        (isLeft(card) === isOnLeft ? 0 : SIDE_COST) +
        (last === undefined || isSameSpot(spot, last) ? 0 : MOVE_COST);
    const [best] = room
        .map((place) => ({ ...place, cost: costOf(place) }))
        .toSorted((one, other) => one.cost - other.cost);

    return best === undefined ? undefined : { ...best, box, frame };
}

/** Find the spot that leaves a card where it stands as its element moves in the same window. */
function spotAfter({ card, spot, frame: before }: Place, box: Box, size: Size, frame: Frame): Spot {
    // follow the element in another window
    if (spot.side === MOVED || !isSameFrame(before, frame)) {
        return spot;
    }

    // measure from where the element is now
    const corner = cornerAt(spot.side, box, size, frame);

    return { side: spot.side, offset: { x: card.x - corner.x, y: card.y - corner.y } };
}

/** Find the box of a card on a spot by its element, inside the window from left to right. */
function cardAt(spot: Spot, box: Box, size: Size, frame: Frame): Box {
    // stay off the edges, but leave a card above the view there
    const { x, y } = cornerAt(spot.side, box, size, frame);
    const card = { ...size, x: x + spot.offset.x, y: y + spot.offset.y };

    return { ...within(card, frame), y: Math.min(within(card, frame).y, card.y) };
}

/** Find the corner of a card on a side of its element, or at an edge of the window. */
function cornerAt(side: Spot["side"], box: Box, size: Size, frame: Frame): Point {
    // measure each side
    const across = box.x + box.width / 2 - size.width / 2;
    const down = box.y + box.height / 2 - size.height / 2;
    const corners = {
        after: { x: box.x + box.width + GAP, y: down },
        before: { x: box.x - GAP - size.width, y: down },
        first: { x: frame.left, y: down },
        last: { x: frame.right, y: down },
        above: { x: across, y: box.y - GAP - size.height },
        below: { x: across, y: box.y + box.height + GAP },
        moved: { x: box.x, y: box.y },
    } as const satisfies Record<Spot["side"], Point>;

    return corners[side];
}

/** Move a card inside the window, off its edges. */
function within(card: Box, frame: Frame): Box {
    const last = frame.right - MARGIN - card.width;
    const lowest = frame.height - MARGIN - card.height;

    return {
        ...card,
        x: Math.min(last, Math.max(frame.left + MARGIN, card.x)),
        y: Math.min(lowest, Math.max(0, card.y)),
    };
}

/** Write a spot as a key, one for all places the reader moves a card to. */
function spotKeyOf({ side, offset }: Spot): string {
    return side === MOVED ? MOVED : [side, offset.x, offset.y].join(" ");
}

/** Report whether two spots are the same. */
function isSameSpot(one: Spot, other: Spot): boolean {
    return (
        one.side === other.side &&
        one.offset.x === other.offset.x &&
        one.offset.y === other.offset.y
    );
}

/** Report whether two routes are the same. */
function isSameRoute(one: Route | null, other: Route | null): boolean {
    return (
        one?.start.side === other?.start.side &&
        one?.start.share === other?.start.share &&
        one?.end.side === other?.end.side &&
        one?.end.share === other?.end.share
    );
}

/** Report whether an arrow stays on its route: its card stands where it stood, and it fits. */
function isKept(last: RoutedPlace, { card, box, spot, frame }: Place): boolean {
    // compare the pixels in the same window, and the spots in another
    const isStanding = isSameFrame(last.frame, frame)
        ? last.card.x === card.x && last.card.y === card.y
        : isSameSpot(last.spot, spot);

    return last.route !== null && isStanding && isOutward(card, box, last.route);
}

/** Add numbers up. */
function sum(numbers: readonly number[]): number {
    return numbers.reduce((total, each) => total + each, 0);
}

/** Measure the pixels two boxes share. */
function overlapOf(one: Box, other: Box): number {
    const width = Math.min(one.x + one.width, other.x + other.width) - Math.max(one.x, other.x);
    const height = Math.min(one.y + one.height, other.y + other.height) - Math.max(one.y, other.y);

    return Math.max(0, width) * Math.max(0, height);
}

/** Measure the pixels between two boxes, along their sides. */
function distanceOf(one: Box, other: Box): number {
    const across = Math.max(one.x, other.x) - Math.min(one.x + one.width, other.x + other.width);
    const down = Math.max(one.y, other.y) - Math.min(one.y + one.height, other.y + other.height);

    return Math.hypot(Math.max(0, across), Math.max(0, down));
}

/** Pick the route of an arrow that is short and crosses the least. */
function routeOf({ card, box }: Place, obstacles: readonly Box[], cards: readonly Box[]): Route {
    // look only at what stands between, and not around the element
    const area = joined(card, box);
    const near = obstacles.filter((each) => isOverlapping(each, area) && !isOverlapping(each, box));

    // add up what each route crosses
    const costOf = (route: Route) => {
        // measure its length
        const points = pointsOf(lineOf(card, box, route));
        const length = sum(
            points.slice(1).map((point, index) => {
                const last = present(points[index], "the point before");

                return Math.hypot(point.x - last.x, point.y - last.y);
            }),
        );

        // count the points over what stands in its way
        const crossed = (boxes: readonly Box[]) =>
            points.filter((point) => boxes.some((each) => isInside(point, each))).length;

        return (
            length +
            crossed(near) * CROSSING_COST.obstacle +
            crossed([...cards, card, box]) * CROSSING_COST.card +
            (isOutward(card, box, route) ? 0 : CROSSING_COST.card)
        );
    };
    const [best] = ROUTES.map((route) => ({ route, cost: costOf(route) })).toSorted(
        (one, other) => one.cost - other.cost,
    );

    return present(best, "a route").route;
}

/** Report whether an arrow heads out of its card, and comes at its element from outside. */
function isOutward(card: Box, box: Box, route: Route): boolean {
    // compare the pull with the directions out of both
    const { start, pull, end } = bendOf(card, box, route);
    const out = SIDES[route.start.side];
    const back = SIDES[route.end.side];

    return (
        (pull.x - start.x) * out.x + (pull.y - start.y) * out.y >= LEAD / 2 &&
        (pull.x - end.x) * back.x + (pull.y - end.y) * back.y >= LEAD / 2
    );
}

/** Find the ends of an arrow and the point that pulls it, so it arrives square to its side. */
function bendOf(card: Box, box: Box, route: Route) {
    // stand on both sides, off the element
    const start = anchorOf(card, route.start, 0);
    const end = anchorOf(box, route.end, CLEARANCE);
    const isLevel = SIDES[route.start.side].x !== 0;

    // pull level with a side, and above or below a top or bottom
    const pull =
        SIDES[route.end.side].x === 0
            ? { x: end.x, y: isLevel ? start.y : (start.y + end.y) / 2 }
            : { x: isLevel ? (start.x + end.x) / 2 : start.x, y: end.y };

    return { start, pull, end };
}

/** Run an arrow from a card to a box along a route, or the straight way without one. */
function lineOf(card: Box, box: Box, route: Route | null) {
    // take the straight way
    if (route === null) {
        return straightOf(card, box);
    }

    // put the middle half way to the pull
    const { start, pull, end } = bendOf(card, box, route);
    const middle = {
        x: pull.x / 2 + (start.x + end.x) / 4,
        y: pull.y / 2 + (start.y + end.y) / 4,
    };

    return { start, middle, end, corners: [] };
}

/** Mix an arrow with a share of another. */
function mixed(
    one: ReturnType<typeof lineOf>,
    other: ReturnType<typeof lineOf>,
    share: number,
): ReturnType<typeof lineOf> {
    const mix = (point: Point, to: Point) => ({
        x: point.x + (to.x - point.x) * share,
        y: point.y + (to.y - point.y) * share,
    });

    return {
        start: mix(one.start, other.start),
        middle: mix(one.middle, other.middle),
        end: mix(one.end, other.end),
        corners: [],
    };
}

/** Run an arrow the straight way with a small bend, moving steadily with the card. */
function straightOf(card: Box, box: Box) {
    // aim inside both boxes, at the points nearest to each other
    const to = nearestIn(box, { x: card.x + card.width / 2, y: card.y + card.height / 2 });
    const from = nearestIn(card, to);
    const way = { x: to.x - from.x, y: to.y - from.y };
    const length = Math.max(1, Math.hypot(way.x, way.y));

    // leave the card at its edge and stop before the element, at one point where they overlap
    const first = exitOf(card, from, way);
    const last = Math.max(
        first,
        1 - exitOf(box, to, { x: -way.x, y: -way.y }) - CLEARANCE / length,
    );
    const pointAt = (share: number) => ({ x: from.x + way.x * share, y: from.y + way.y * share });
    const start = pointAt(first);
    const end = pointAt(last);

    // bend to the same side everywhere
    const bend = Math.min((last - first) * length * BEND.share, BEND.limit) / length;
    const middle = {
        x: (start.x + end.x) / 2 + way.y * bend,
        y: (start.y + end.y) / 2 - way.x * bend,
    };

    return { start, middle, end, corners: [] };
}

/** Find the point well inside a box that is nearest to a point. */
function nearestIn({ x, y, width, height }: Box, point: Point): Point {
    const across = Math.min(AIM, width / 2);
    const down = Math.min(AIM, height / 2);

    return {
        x: Math.min(x + width - across, Math.max(x + across, point.x)),
        y: Math.min(y + height - down, Math.max(y + down, point.y)),
    };
}

/** Find the share of a way at which it leaves the box it starts in. */
function exitOf({ x, y, width, height }: Box, from: Point, way: Point): number {
    const across = way.x === 0 ? 1 : ((way.x > 0 ? x + width : x) - from.x) / way.x;
    const down = way.y === 0 ? 1 : ((way.y > 0 ? y + height : y) - from.y) / way.y;

    return Math.min(1, across, down);
}

/** List points along an arrow, less its ends. */
function pointsOf({ start, middle, end }: ReturnType<typeof lineOf>): readonly Point[] {
    return Array.from({ length: SAMPLES - 1 }, (_, index) => {
        // weigh the ends and the middle of the curve
        const share = (index + 1) / SAMPLES;
        const first = (1 - share) * (1 - 2 * share);
        const second = 4 * share * (1 - share);
        const third = share * (2 * share - 1);

        return {
            x: start.x * first + middle.x * second + end.x * third,
            y: start.y * first + middle.y * second + end.y * third,
        };
    });
}

/** Find a place on a side of a box, some pixels off it. */
function anchorOf({ x, y, width, height }: Box, { side, share }: Anchor, distance: number): Point {
    const out = SIDES[side];

    return {
        x: x + (out.x === 0 ? width * share : (width * (out.x + 1)) / 2 + out.x * distance),
        y: y + (out.y === 0 ? height * share : (height * (out.y + 1)) / 2 + out.y * distance),
    };
}

/** Find the box around two boxes. */
function joined(one: Box, other: Box): Box {
    const x = Math.min(one.x, other.x);
    const y = Math.min(one.y, other.y);

    return {
        x,
        y,
        width: Math.max(one.x + one.width, other.x + other.width) - x,
        height: Math.max(one.y + one.height, other.y + other.height) - y,
    };
}

/** Report whether a point is in a box. */
function isInside(point: Point, { x, y, width, height }: Box): boolean {
    return point.x > x && point.x < x + width && point.y > y && point.y < y + height;
}

/** Report whether two boxes overlap. */
function isOverlapping(one: Box, other: Box): boolean {
    return (
        one.x < other.x + other.width &&
        other.x < one.x + one.width &&
        one.y < other.y + other.height &&
        other.y < one.y + one.height
    );
}

/** Read a rectangle on screen as a box in the section. */
function boxIn(rectangle: Box, origin: DOMRect): Box {
    return {
        x: rectangle.x - origin.x,
        y: rectangle.y - origin.y,
        width: rectangle.width,
        height: rectangle.height,
    };
}

/** Draw a line in along its length. */
const drawn = style.keyframes({ from: { strokeDashoffset: 1 }, to: { strokeDashoffset: 0 } });

/** Run a short stroke along an arrow, from its start past its end. */
const passing = style.keyframes({
    from: { strokeDashoffset: 0.3 },
    to: { strokeDashoffset: -1.05 },
});

/** Bring a card in from its element, a little smaller at first. */
const entering = style.keyframes({
    from: {
        opacity: 0,
        transform: "translate(var(--note-x), var(--note-y)) scale(0.92)",
    },
    to: { opacity: 1, transform: "none" },
});

/** Send a card back towards its element. */
const leaving = style.keyframes({
    from: { opacity: 1, transform: "none" },
    to: {
        opacity: 0,
        transform: "translate(var(--note-x), var(--note-y)) scale(0.96)",
    },
});

/** Fade an arrow out. */
const fading = style.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });

/** Show an arrow's head. */
const shown = style.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

/** The styles of the notes. */
const styles = style.create({
    // list the notes under a narrow window
    list: {
        backgroundColor: color.popover,
        borderRadius: radius[5],
        color: color.foreground,
        display: { default: "none", [screen.narrow]: "grid" },
        gap: space[3],
        gridColumn: "1 / -1",
        lineHeight: 1.4,
        marginInline: measure.inset,
        padding: space[4],
    },
    writer: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.semibold,
        gap: space[2],
    },
    faded: { opacity: 0.35 },
    // stand over the button stretched over the note
    above: { position: "relative", zIndex: 1 },
    pickedEntry: { backgroundColor: color.muted },
    // stretch the number's button over its whole note
    whole: { "::after": { content: '""', inset: 0, position: "absolute" } },
    entry: {
        borderRadius: radius[4],
        marginInline: `calc(-1 * ${space[2]})`,
        padding: space[2],
        position: "relative",
        alignItems: "start",
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        rowGap: space[1],
    },
    numbers: {
        display: { default: "none", [screen.narrow]: "block" },
        inset: 0,
        pointerEvents: "none",
        position: "absolute",
        zIndex: 2,
    },
    number: {
        alignItems: "center",
        backgroundColor: swatch.accentSolid,
        blockSize: `${String(NUMBER)}px`,
        borderRadius: radius.full,
        borderWidth: 0,
        color: "white",
        cursor: "pointer",
        display: "inline-flex",
        flexShrink: 0,
        font: "inherit",
        fontWeight: weight.semibold,
        inlineSize: `${String(NUMBER)}px`,
        justifyContent: "center",
        marginInline: "2px",
        marginBlockStart: "1px",
        padding: 0,
        pointerEvents: "auto",
    },
    // stand on the corner of the element
    mark: {
        "::after": { content: '""', inset: -8, position: "absolute" },
        boxShadow: shadow.raised,
        margin: 0,
        position: "absolute",
    },
    layer: { inset: 0, pointerEvents: "none", position: "absolute" },
    lines: { inset: 0, pointerEvents: "none", position: "absolute", zIndex: 2 },
    ink: { display: "block", position: "absolute", transformOrigin: "0 0" },
    notes: {
        display: { default: "block", [screen.narrow]: "none" },
        inset: 0,
        pointerEvents: "none",
        position: "absolute",
        zIndex: 2,
    },
    at: (left: string, top: string) => ({ left, top }),
    hidden: { visibility: "hidden" },
    // draw a pin as the canvas does, its tail at the bottom end
    pin: {
        animationDuration: motion.durationMedium,
        animationName: shown,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.popover,
        borderEndEndRadius: 0,
        borderRadius: radius.full,
        borderWidth: 0,
        boxShadow: shadow.raised,
        cursor: "pointer",
        display: "flex",
        padding: "2px",
        pointerEvents: "auto",
        position: "absolute",
    },
    delay: (animationDelay: string) => ({ animationDelay }),
    shift: (across: string, down: string) => ({ "--note-x": across, "--note-y": down }),
    entering: {
        animationDuration: motion.durationLong,
        animationFillMode: "backwards",
        animationName: entering,
        animationTimingFunction: motion.easingSpring,
    },
    leaving: {
        animationDuration: motion.durationShort,
        animationFillMode: "forwards",
        animationName: leaving,
        animationTimingFunction: motion.easingStandard,
        pointerEvents: "none",
    },
    aside: { opacity: 0.85 },
    lighter: { opacity: 0.6 },
    clear: { opacity: 0 },
    tilted: (rotate: string) => ({ rotate }),
    raised: { zIndex: 4 },
    fading: {
        animationDuration: motion.durationShort,
        animationFillMode: "forwards",
        animationName: fading,
        animationTimingFunction: motion.easingStandard,
    },
    card: {
        backgroundColor: color.popover,
        borderRadius: radius[5],
        boxShadow: shadow.overlay,
        boxSizing: "border-box",
        color: color.foreground,
        cursor: { default: "grab", ":active": "grabbing" },
        display: "grid",
        gap: space[3],
        lineHeight: 1.45,
        inlineSize: "max-content",
        maxInlineSize: "15.5rem",
        padding: space[3],
        paddingInlineEnd: space[6],
        pointerEvents: "auto",
        position: "absolute",
        transitionDuration: motion.durationMedium,
        transitionProperty: "opacity, rotate",
        transitionTimingFunction: motion.easingSpring,
        userSelect: "none",
        zIndex: 3,
    },
    say: {
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: `${space[5]} minmax(0, 1fr)`,
    },
    thread: { display: "grid", gap: space[2] },
    author: { fontWeight: weight.semibold },
    reactions: { marginInlineStart: "2rem" },
    close: {
        backgroundColor: "transparent",
        borderRadius: radius[2],
        borderWidth: 0,
        color: color.mutedForeground,
        cursor: "pointer",
        display: "flex",
        insetBlockStart: space[2],
        insetInlineEnd: space[2],
        padding: space[1],
        position: "absolute",
    },
    arrow: {
        blockSize: "100%",
        display: "block",
        inlineSize: "100%",
        inset: 0,
        overflow: "visible",
        position: "absolute",
        transitionDuration: motion.durationShort,
        transitionProperty: "opacity",
        transitionTimingFunction: motion.easingStandard,
    },
    stroke: {
        fill: "none",
        stroke: swatch.accentSolid,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        strokeWidth: STROKE,
    },
    line: {
        animationDuration: motion.durationLong,
        animationFillMode: "backwards",
        animationName: drawn,
        animationTimingFunction: motion.easingStandard,
        strokeDasharray: 1,
    },
    pass: {
        animationDuration: motion.durationLong,
        animationFillMode: "forwards",
        animationName: { default: passing, [REDUCED]: "none" },
        animationTimingFunction: motion.easingStandard,
        strokeDasharray: "0.3 2",
        strokeDashoffset: -1.05,
        strokeWidth: STROKE * 1.5,
    },
    head: {
        animationDuration: motion.durationShort,
        animationFillMode: "backwards",
        animationName: shown,
        animationTimingFunction: motion.easingStandard,
    },
});
