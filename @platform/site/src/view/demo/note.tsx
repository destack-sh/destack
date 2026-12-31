import type { Display } from "@destack/environment/browser";
import { argument, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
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
    onCleanup,
    Show,
    untrack,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { isMotionReduced, ListTransition } from "@destack/view/motion";
import { Timeout } from "@destack/view/primitives/timer";
import { type Demo, useDemo } from "./demo";
import { Marker } from "./marker";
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
const WIDE = 1024;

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

/** The milliseconds from one card's entrance to the next. */
const STAGGER_MILLISECONDS = 90;

/** The milliseconds the first card waits, while the ones before leave. */
const ENTRANCE_MILLISECONDS = 140;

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
    /** The box of each note's element. */
    readonly boxes: ReadonlyMap<Note, Box>;
    /** The window around. */
    readonly frame: Frame;
};

/** The notes on what the demo shows: those whose elements are in view, and their boxes. */
export class NoteState {
    /** The box of each note's element, once measured. */
    readonly boxes: Accessor<ReadonlyMap<Note, Box> | undefined>;
    /** The window around, once measured. */
    readonly frame: Accessor<Frame | undefined>;
    /** The notes shown, the most telling first. */
    readonly shown: Accessor<readonly Note[]>;
    /** The section around the demo. */
    readonly section: Accessor<HTMLElement | undefined>;
    /** The note the reader tapped, undefined for none. */
    readonly picked: Accessor<Note | undefined>;
    /** Pick a note, or none. */
    readonly pick: (note: Note | undefined) => void;

    /** Follow a demo in a section. */
    constructor(demo: Accessor<Demo>, section: Accessor<HTMLElement | undefined>) {
        // read the notes on the place shown
        const environment = useEnvironment();
        const all = createMemo(() => notesOf(demo()), {
            equals: isSameNotes,
        });

        // find the box of each note's element, and leave alike boxes alone
        const rest = new Timeout();
        const [measure, setMeasure] = createSignal<Measure | undefined>(undefined, {
            equals: isSameMeasure,
            ownedWrite: true,
        });
        const [picked, setPicked] = createSignal<Note | undefined>(undefined);
        this.section = section;
        this.picked = () => this.shown().find((note) => note === picked());
        this.pick = (note) => setPicked(() => note);
        this.boxes = () => measure()?.boxes;
        this.frame = () => measure()?.frame;
        this.shown = createMemo(() => {
            const found = this.boxes();

            return all()
                .filter((note) => found === undefined || found.has(note))
                .slice(0, NOTE_LIMIT);
        });
        createEffect(
            () => [section(), all(), this.picked()] as const,
            ([element, notes, note]) =>
                element === undefined
                    ? undefined
                    : followNotes(element, notes, note, environment.display, rest, setMeasure),
        );
    }
}

/** Follow the boxes of notes' elements, measured with each resize and at most once a frame. */
function followNotes(
    section: HTMLElement,
    notes: readonly Note[],
    picked: Note | undefined,
    display: Display,
    rest: Timeout,
    onMeasure: (measure: Measure) => void,
): () => void {
    // measure in the next frame, once for all that changed until then
    let isWaiting = false;
    let isStopped = false;
    let isResizing = false;
    const measure = () => {
        // stop once the notes are others
        if (isStopped) {
            return;
        }

        // mark the elements, only the one picked if any, and tell their boxes
        const found = new Map([...elementsOf(section, notes)].slice(0, NOTE_LIMIT));
        const boxes = boxesOf(section, found);
        const element = picked && found.get(picked);
        highlight(section, notes, element ? new Map([[picked, element]]) : found, isResizing);
        onMeasure({ boxes, frame: frameOf(section) });
    };
    const schedule = () => {
        if (!isWaiting) {
            isWaiting = true;
            display
                .frame()
                .then(() => {
                    isWaiting = false;
                    measure();
                })
                .catch(reportError);
        }
    };
    schedule();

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
            measure();
        }
        rest.set(() => {
            isResizing = false;
            measure();
        }, REST_MILLISECONDS);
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
    section.addEventListener("scroll", schedule, { capture: true, passive: true });
    section.addEventListener("transitionend", schedule);

    return () => {
        // stop following, and clear the highlights
        isStopped = true;
        rest.clear();
        sizes.disconnect();
        changes.disconnect();
        section.removeEventListener("scroll", schedule, { capture: true });
        section.removeEventListener("transitionend", schedule);
        highlight(section, notes, new Map(), false);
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
        [...one.boxes].every(([note, box]) => {
            const next = other.boxes.get(note);

            return (
                next !== undefined &&
                next.x === box.x &&
                next.y === box.y &&
                next.width === box.width &&
                next.height === box.height
            );
        })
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

/** List the notes under the demo on a phone or a tablet, each numbered as what it is on. */
export function NoteList(properties: { readonly state: NoteState }) {
    // read who writes them
    const demo = useDemo();
    const writer = () => demo().space.contacts.find(WRITER);
    const isPicked = (note: Note) => properties.state.picked() === note;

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
                                            `${String(box().y - NUMBER_REACH)}px`,
                                        ),
                                    ]}
                                />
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
                              last: before?.get(note)?.spot,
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

        // take the order that leaves more room
        const down = placedIn(inOrder("down"));
        const up = placedIn(inOrder("up"));
        const { placed } = up.cost < down.cost ? up : down;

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
        const all = [...placed.values()].map(({ card }) => card);

        return new Map(
            [...placed].map(([note, place]) => {
                const others = all.filter((card) => card !== place.card);
                const route =
                    place.spot.side === MOVED
                        ? null
                        : (routes.get(note) ?? routeOf(place, obstacles, others));

                return [note, { ...place, route }];
            }),
        );
    });

    // draw each card placed, until the motion of its leaving ends
    const cards = new ListTransition(() => inOrder().filter((note) => places().has(note)), keyOf);

    return (
        <div data-notes="" {...style.attrs(styles.notes)}>
            {/* Pins of the notes without a card */}
            <For each={notes().filter((note) => !places().has(note) && sizes().has(note))}>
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

    // come in after the cards before it, from its element
    const isLeaving = () => properties.attributes.inert;
    const delay = untrack(() => ENTRANCE_MILLISECONDS + properties.index * STAGGER_MILLISECONDS);
    const shift = () => shiftOf(properties.place);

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
                    isShort() && styles.short,
                    isLeaving() && styles.fading,
                )}
            >
                <path
                    d={ArrowPath.line(line())}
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
            </svg>

            {/* Card */}
            <div
                ref={(element: HTMLElement) => {
                    setCard(element);
                    properties.attributes.ref(element);
                }}
                role="note"
                inert={isLeaving()}
                data-leaving={properties.attributes["data-leaving"]}
                onPointerDown={grab}
                onPointerMove={drag}
                onPointerUp={drop}
                onPointerCancel={drop}
                {...style.attrs(
                    text.base,
                    styles.card,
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
    return new Map(
        all.flatMap((note) => {
            const element = [...section.querySelectorAll(note.target)].find(
                (found) => found.closest("[data-notes]") === null && isInView(found),
            );

            return element === undefined ? [] : [[note, element] as const];
        }),
    );
}

/** Highlight the notes' elements in the section, stretching the strokes during a resize. */
function highlight(
    section: HTMLElement,
    notes: readonly Note[],
    found: ReadonlyMap<Note, Element>,
    isResizing: boolean,
): void {
    // clear the elements left
    const elements = new Set(found.values());
    for (const element of section.querySelectorAll("[data-highlight]")) {
        if (!elements.has(element)) {
            Marker.clear(element);
        }
    }

    // mark the others, each in another way than the notes beside, none for one out of view
    for (const [note, element] of found) {
        if (element !== section) {
            Marker.draw(element, { seed: note.target, turn: notes.indexOf(note) }, isResizing);
        }
    }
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
    /** The spot the card stands on, undefined for a new one. */
    readonly last: Spot | undefined;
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
    const { last, cards, heads, targets, areas, apps, frame } = around;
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

    // tell the side of the window a card stands on
    const middle = frame.width / 2;
    const isLeft = (card: Box) => card.x + card.width / 2 < middle;

    // take the one that covers and strays the least
    const costOf = ({ card, spot }: Pick<Place, "card" | "spot">) =>
        sum(areas.map((area) => overlapOf(card, area))) * COST.area +
        sum(apps.map((app) => overlapOf(card, app))) * COST.app +
        distanceOf(card, box) * DISTANCE_COST +
        Math.abs(card.y + card.height / 2 - (box.y + box.height / 2)) * LEVEL_COST +
        (isLeft(card) === around.isLeft ? 0 : SIDE_COST) +
        (last === undefined || isSameSpot(spot, last) ? 0 : MOVE_COST);
    const [best] = room
        .map((place) => ({ ...place, cost: costOf(place) }))
        .toSorted((one, other) => one.cost - other.cost);

    return best === undefined ? undefined : { ...best, box, frame };
}

/** Find the box of a card on a spot by its element, inside the window from left to right. */
function cardAt({ side, offset }: Spot, box: Box, size: Size, frame: Frame): Box {
    // stand on a side of the element, or at an edge of the window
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
    const corner = corners[side];

    // stay off the edges, but leave a card above the view there
    const card = { ...size, x: corner.x + offset.x, y: corner.y + offset.y };

    return { ...within(card, frame), y: Math.min(within(card, frame).y, card.y) };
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

/** Report whether an arrow stays on its route: a resize moved its card, and it still fits. */
function isKept(last: RoutedPlace, { card, box, spot, frame }: Place): boolean {
    return (
        last.route !== null &&
        isSameSpot(last.spot, spot) &&
        !isSameFrame(last.frame, frame) &&
        isOutward(card, box, last.route)
    );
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
        display: { default: "none", [media.maxLg]: "grid" },
        gap: space[3],
        gridColumn: "1 / -1",
        lineHeight: 1.4,
        marginInline: "20px",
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
        display: { default: "none", [media.maxLg]: "block" },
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
    notes: {
        display: { default: "block", [media.maxLg]: "none" },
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
    short: { opacity: 0 },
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
    head: {
        animationDuration: motion.durationShort,
        animationFillMode: "backwards",
        animationName: shown,
        animationTimingFunction: motion.easingStandard,
    },
});
