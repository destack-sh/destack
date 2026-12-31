import type { Display } from "@destack/environment/browser";
import { t } from "@destack/locale";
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
    Show,
    untrack,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { isMotionReduced, ListTransition } from "@destack/view/motion";
import { type Demo, useDemo } from "./demo";
import { Marker } from "./marker";
import { ContactFace, Reactions } from "./part";
import { Rich } from "./rich";
import { type Note, NOTE_LIMIT, notesOf, type Say } from "./comment";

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

/** What it costs to move a card that stands, more than standing on the other side. */
const MOVE_COST = 60_000;

/** The milliseconds a card takes to glide to a new place. */
const GLIDE_MILLISECONDS = 420;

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

/** A card's place: its box, and the element it is on. */
type Place = {
    /** The box of the card. */
    readonly card: Box;
    /** The box of the element. */
    readonly box: Box;
    /** Whether the reader put it there, so it follows the pointer at once. */
    readonly isMoved: boolean;
};

/** A card's place with the route of its arrow. */
type RoutedPlace = Place & {
    /** The route. */
    readonly route: Route;
};

/** The notes on what the demo shows: those whose elements are in view, and their boxes. */
export class NoteState {
    /** The box of each note's element, once measured. */
    readonly boxes: Accessor<ReadonlyMap<Note, Box> | undefined>;
    /** The notes shown, the most telling first. */
    readonly shown: Accessor<readonly Note[]>;
    /** The section around the demo. */
    readonly section: Accessor<HTMLElement | undefined>;

    /** Follow a demo in a section. */
    constructor(demo: Accessor<Demo>, section: Accessor<HTMLElement | undefined>) {
        // read the notes on the place shown
        const environment = useEnvironment();
        const all = createMemo(() => notesOf(demo()), {
            equals: isSameNotes,
        });

        // find the box of each note's element, and leave alike boxes alone
        const [boxes, setBoxes] = createSignal<ReadonlyMap<Note, Box> | undefined>(undefined, {
            equals: isSameBoxes,
            ownedWrite: true,
        });
        this.section = section;
        this.boxes = boxes;
        this.shown = createMemo(() => {
            const found = boxes();

            return all()
                .filter((note) => found === undefined || found.has(note))
                .slice(0, NOTE_LIMIT);
        });
        createEffect(
            () => [section(), all()] as const,
            ([element, notes]) =>
                element === undefined
                    ? undefined
                    : followNotes(element, notes, environment.display, setBoxes),
        );
    }
}

/** Follow the boxes of notes' elements, measured at most once a frame. */
function followNotes(
    section: HTMLElement,
    notes: readonly Note[],
    display: Display,
    onMeasure: (boxes: ReadonlyMap<Note, Box>) => void,
): () => void {
    // measure in the next frame, once for all that changed until then
    let isWaiting = false;
    let isStopped = false;
    const measure = () => {
        // stop once the notes are others
        isWaiting = false;
        if (isStopped) {
            return;
        }

        // mark the elements, and tell their boxes
        const found = new Map([...elementsOf(section, notes)].slice(0, NOTE_LIMIT));
        const boxes = boxesOf(section, found);
        highlight(section, found);
        onMeasure(boxes);
    };
    const schedule = () => {
        if (!isWaiting) {
            isWaiting = true;
            display.frame().then(measure).catch(reportError);
        }
    };
    schedule();

    // follow the demo as it changes, scrolls and resizes
    const sizes = new ResizeObserver(schedule);
    const changes = new MutationObserver(schedule);
    sizes.observe(section);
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
        sizes.disconnect();
        changes.disconnect();
        section.removeEventListener("scroll", schedule, { capture: true });
        section.removeEventListener("transitionend", schedule);
        highlight(section, new Map());
    };
}

/** Report whether two lists have the same notes in order. */
function isSameNotes(one: readonly Note[], other: readonly Note[]): boolean {
    return one.length === other.length && one.every((note, index) => note === other[index]);
}

/** Report whether the notes' elements stand where they stood. */
function isSameBoxes(
    one: ReadonlyMap<Note, Box> | undefined,
    other: ReadonlyMap<Note, Box> | undefined,
): boolean {
    return (
        one !== undefined &&
        other !== undefined &&
        one.size === other.size &&
        [...one].every(([note, box]) => {
            const next = other.get(note);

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

/** List the notes under the demo on a phone or a tablet, each numbered as what it is on. */
export function NoteList(properties: { readonly state: NoteState }) {
    // read who writes them
    const demo = useDemo();
    const author = () => properties.state.shown()[0]?.says[0]?.author;

    return (
        <>
            {/* Numbers on the elements */}
            <div data-notes="" aria-hidden="true" {...style.attrs(styles.numbers)}>
                <For each={properties.state.shown()}>
                    {(note, index) => (
                        <Show when={properties.state.boxes()?.get(note)}>
                            {(box) => (
                                <NoteNumber
                                    number={index() + 1}
                                    xstyle={[
                                        styles.mark,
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
            <Show when={author()}>
                {(id) => (
                    <div data-notes="" {...style.attrs(text.base, styles.list)}>
                        <div {...style.attrs(styles.writer)}>
                            <ContactFace id={id()} />
                            {demo().space.contacts.find(id())?.title}
                        </div>
                        <For each={properties.state.shown()}>
                            {(note, index) => (
                                <div role="note" {...style.attrs(styles.entry)}>
                                    <NoteNumber number={index() + 1} />
                                    <div>
                                        <For each={note.says}>
                                            {(say) => <Rich message={say.text} />}
                                        </For>
                                    </div>
                                    <div {...style.attrs(styles.under)}>
                                        <Reactions reactions={note.reactions} />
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

/** Draw the number of a note, the same on its element and in the list. */
function NoteNumber(properties: { readonly number: number; readonly xstyle?: style.Styles }) {
    return (
        <span {...style.attrs(text.xs, styles.number, properties.xstyle)}>{properties.number}</span>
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
    const [moved, setMoved] = createSignal<ReadonlyMap<Note, Point>>(new Map());

    // place cards from the top down, so their arrows never cross
    const topOf = (note: Note) => boxes().get(note)?.y ?? 0;
    const inOrder = () => {
        const sorted = notes().toSorted((one, other) => topOf(one) - topOf(other));
        const chosen = sorted.find((note) => note === first());

        return chosen === undefined
            ? sorted
            : [chosen, ...sorted.filter((note) => note !== chosen)];
    };

    // place each card that covers neither another card nor another note's element
    const places = createMemo<ReadonlyMap<Note, RoutedPlace>>((before) => {
        // leave a narrow window to the list
        const section = properties.state.section();
        const placed = new Map<Note, Place>();
        if (section === undefined || window.innerWidth < WIDE) {
            return new Map();
        }

        // place one after another, half of them on each side
        const open = notes().filter((note) => !closed().has(note));
        const left = leftOf(open, boxes(), section.offsetWidth / 2);
        for (const note of inOrder()) {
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
                          last: before?.get(note)?.card,
                          isLeft: left.has(note),
                          cards: [...placed.values()].map(({ card }) => card),
                          heads: headBoxesOf(section),
                          targets: [...boxes().values()],
                          areas: areasIn(section),
                          apps: boxesIn(section, APPS),
                          section,
                      })
                    : { card: { ...size, ...own }, box, isMoved: true };
            if (place !== undefined) {
                placed.set(note, place);
            }
        }

        // run the arrows once every card stands
        const obstacles = [...boxesIn(section, OBSTACLES), ...textBoxesIn(section)];
        const all = [...placed.values()].map(({ card }) => card);

        return new Map(
            [...placed].map(([note, place]) => {
                const others = all.filter((card) => card !== place.card);

                return [note, { ...place, route: routeOf(place, obstacles, others) }];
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
    return `${target} ${says.map(({ text: said }) => said.id).join(" ")}`;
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

/** Follow a place: jump to the first one and where the reader drags, glide to any other. */
function useGlide(place: Accessor<Place>, element: Accessor<HTMLElement | undefined>) {
    // start where it stands
    const { display } = useEnvironment();
    const [box, setBox] = createSignal<Box>(untrack(place).card, { ownedWrite: true });
    createEffect(
        () => ({ to: place().card, isMoved: place().isMoved }),
        ({ to, isMoved }) => {
            // jump while dragged or without motion
            const from = untrack(box);
            const card = untrack(element);
            if (isMoved || card === undefined || isMotionReduced(card)) {
                setBox(to);

                return undefined;
            }

            // glide a frame at a time, until there or sent elsewhere
            const stop = new AbortController();
            const glide = async () => {
                const start = await display.frame(stop.signal);
                for (let share = 0; share < 1;) {
                    const now = await display.frame(stop.signal);
                    share = Math.min(1, (now - start) / GLIDE_MILLISECONDS);
                    setBox(between(from, to, 1 - (1 - share) ** 3));
                }
            };
            if (from.x === to.x && from.y === to.y) {
                setBox(to);
            } else {
                glide().catch((error: unknown) => {
                    if (!stop.signal.aborted) {
                        reportError(error);
                    }
                });
            }

            return () => stop.abort();
        },
    );

    return box;
}

/** Find the box a share of the way from one to another. */
function between(from: Box, to: Box, share: number): Box {
    return {
        width: to.width,
        height: to.height,
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
    };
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
    readonly onMove: (to: Point) => void;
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
    readonly onMove: (to: Point) => void;
    readonly onClose: () => void;
}) {
    // glide to each place
    const locale = useLocale();
    const [card, setCard] = createSignal<HTMLElement>();
    const box = useGlide(() => properties.place, card);
    const line = () => lineOf(box(), properties.place.box, properties.place.route);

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
            properties.onMove({ x: event.clientX - grip.x, y: event.clientY - grip.y });
        }
    };
    const drop = () => {
        grip = undefined;
    };

    return (
        <>
            {/* Arrow */}
            <svg aria-hidden="true" {...style.attrs(styles.arrow, isLeaving() && styles.fading)}>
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
    return (
        <>
            {/* Messages */}
            <For each={properties.note.says}>{(say) => <Message say={say} />}</For>

            {/* Reactions */}
            <Show when={Object.keys(properties.note.reactions).length > 0}>
                <div {...style.attrs(styles.reactions)}>
                    <Reactions reactions={properties.note.reactions} />
                </div>
            </Show>
        </>
    );
}

/** Draw a message: its author's face and name, then its text. */
function Message(properties: { readonly say: Say }) {
    const demo = useDemo();

    return (
        <div {...style.attrs(styles.say)}>
            <ContactFace id={properties.say.author} />
            <div>
                <div {...style.attrs(styles.author)}>
                    {demo().space.contacts.find(properties.say.author)?.title}
                </div>
                <Rich message={properties.say.text} />
            </div>
        </div>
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

/** Highlight the notes' elements in the section. */
function highlight(section: HTMLElement, found: ReadonlyMap<Note, Element>): void {
    // clear the elements left
    const elements = new Set(found.values());
    for (const element of section.querySelectorAll("[data-highlight]")) {
        if (!elements.has(element)) {
            Marker.clear(element);
        }
    }

    // mark the others, none for a note whose element is out of view
    for (const [{ target }, element] of found) {
        if (element !== section) {
            Marker.draw(element, target);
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

    // skip one under another on a phone, such as a list under the object open
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    const over =
        window.innerWidth < WIDE ? document.elementFromPoint((left + right) / 2, middle) : null;
    if (over !== null && !element.contains(over) && !over.contains(element)) {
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

    // give each its own side until that is full, the clearest first
    const half = Math.ceil(notes.length / 2);
    const left = new Set<Note>();
    const right = new Set<Note>();
    const sorted = notes.toSorted(
        (one, other) => Math.abs(offsetOf(other)) - Math.abs(offsetOf(one)),
    );
    for (const note of sorted) {
        const isLeft = right.size >= half || (offsetOf(note) < 0 && left.size < half);
        (isLeft ? left : right).add(note);
    }

    return left;
}

/** What stands around a card to place. */
type Surroundings = {
    /** Where the card stands, undefined for a new one. */
    readonly last: Box | undefined;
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
    /** The section. */
    readonly section: HTMLElement;
};

/** Place a card near a box where it covers the least, none without room. */
function placeOf(box: Box, size: Size, around: Surroundings): Place | undefined {
    // try beside the box, above, below, and at the window's edges
    const { last: before, cards, heads, targets, areas, apps, section } = around;
    const { left } = section.getBoundingClientRect();
    const first = MARGIN - left;
    const last = window.innerWidth - MARGIN - left - size.width;
    const across = box.x + box.width / 2 - size.width / 2;
    const down = box.y + box.height / 2 - size.height / 2;
    const nudged = NUDGES.flatMap((nudge): readonly Point[] => [
        { x: box.x + box.width + GAP, y: down + nudge },
        { x: box.x - GAP - size.width, y: down + nudge },
        { x: first, y: down + nudge },
        { x: last, y: down + nudge },
        { x: across + nudge, y: box.y - GAP - size.height },
        { x: across + nudge, y: box.y + box.height + GAP },
    ]);

    // try where the card stands before any other place
    const spots = before === undefined ? nudged : [before, ...nudged];

    // leave out those above the view or over what no card covers
    const lowest = section.offsetHeight - MARGIN - size.height;
    const room = spots
        .map(({ x, y }): Box => ({
            ...size,
            x: Math.min(last, Math.max(first, x)),
            y: Math.min(lowest, y),
        }))
        .filter(
            (card) =>
                card.y >= 0 &&
                ![...cards, ...heads, ...targets].some((each) => isOverlapping(card, each)),
        );

    // tell the side of the window a card stands on
    const middle = section.offsetWidth / 2;
    const isLeft = (card: Box) => card.x + card.width / 2 < middle;

    // take the one that covers and strays the least
    const costOf = (card: Box) =>
        sum(areas.map((area) => overlapOf(card, area))) * COST.area +
        sum(apps.map((app) => overlapOf(card, app))) * COST.app +
        distanceOf(card, box) * DISTANCE_COST +
        Math.abs(card.y + card.height / 2 - (box.y + box.height / 2)) * LEVEL_COST +
        (isLeft(card) === around.isLeft ? 0 : SIDE_COST) +
        (before === undefined || (card.x === before.x && card.y === before.y) ? 0 : MOVE_COST);
    const [best] = room
        .map((card) => ({ card, cost: costOf(card) }))
        .toSorted((one, other) => one.cost - other.cost);

    return best === undefined ? undefined : { card: best.card, box, isMoved: false };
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

/** Run an arrow from a card to a box along a route. */
function lineOf(card: Box, box: Box, route: Route) {
    // put the middle half way to the pull
    const { start, pull, end } = bendOf(card, box, route);
    const middle = {
        x: pull.x / 2 + (start.x + end.x) / 4,
        y: pull.y / 2 + (start.y + end.y) / 4,
    };

    return { start, middle, end, corners: [] };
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
    entry: {
        alignItems: "start",
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        rowGap: space[1],
    },
    // stand under the text, beside the number
    under: { gridColumnStart: 2 },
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
        color: "white",
        display: "inline-flex",
        flexShrink: 0,
        fontWeight: weight.semibold,
        inlineSize: `${String(NUMBER)}px`,
        justifyContent: "center",
        marginInline: "2px",
        marginBlockStart: "1px",
    },
    // stand on the corner of the element
    mark: { boxShadow: shadow.raised, margin: 0, position: "absolute" },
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
        gridTemplateColumns: "auto minmax(0, 1fr)",
    },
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
