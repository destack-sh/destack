import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { type ArrowEnds, ArrowPath } from "@destack/ui/canvas/arrow";
import { Icon } from "@destack/ui/icon";
import { createEffect, createMemo, createSignal, For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { Marker } from "./marker";
import { ChipLabel, ContactFace, ObjectChip, Reactions } from "./part";
import { Rich } from "./rich";
import { APP_NOTES, mentions, type Note, type Scene, SCENES } from "./scene";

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

/** The width from which several cards are open at once, a laptop's window. */
const WIDE = 1024;

/** The pixels a card moves along its element's side in search of room. */
const NUDGES = [
    0, -40, 40, -80, 80, -130, 130, -190, 190, -260, 260, -340, 340, -420, 420,
] as const;

/** What a covered pixel costs on what the notes are on, and on the app around. */
const COST = { area: 12, app: 1 } as const;

/** What a pixel of distance costs, as much as covering a line of the app a quarter card wide. */
const DISTANCE_COST = 60;

/** What a third card on one side costs, as much as an arrow over a window of about 650 pixels. */
const CROWD_COST = 40_000;

/** What the notes keep in sight around their elements: a row, a panel or a dialog. */
const AREAS = '[data-object], [data-notice], [data-connection], [data-note="create"], dl, form';

/** What the notes stand on, an app or a window beside it. */
const APPS =
    '[data-component="Browser"], [data-note="chat"], [data-component="Terminal"], [data-component="Phone"]';

/** What shows only a part of its content at a time: an app, a phone, or a conversation. */
const PAGES = '[data-component="SitePage"], [data-note="messages"]';

/** How far an arrow bends off its straight line, as a share of its length. */
const BEND = 0.22;

/** The most pixels an arrow bends, so a long one stays near its line. */
const BEND_LIMIT = 34;

/** An arrow with an open head at its end. */
const ENDS: ArrowEnds = { kind: "arrow", startHead: "none", endHead: "arrow" };

/** A side of a box. */
type Side = "top" | "right" | "bottom" | "left";

/** The pixels from which a card stands beside its element, its arrow level. */
const ASIDE = 12;

/** The margin of the card on a phone, as wide as the page's. */
const PHONE_MARGIN = 20;

/** The gap between the app and the card on a phone. */
const PHONE_GAP = 12;

/** The side across from each side. */
const ACROSS: Readonly<Record<Side, Side>> = {
    top: "bottom",
    right: "left",
    bottom: "top",
    left: "right",
};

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

/** A card's place: its box, and the arrow from the card to its element. */
type Place = {
    /** The box of the card. */
    readonly card: Box;
    /** The arrow to its element, none on a phone. */
    readonly line?: ReturnType<typeof lineOf>;
};

/** Show the notes on what the demo shows: a card for each with room, a pin for the others. */
export function Notes(properties: { readonly section: HTMLElement | undefined }) {
    // read the notes of the scene, else of the app until the reader opens an object
    const demo = useDemo();
    const notes = createMemo(
        () =>
            demo().scene()?.notes ??
            (demo().opened() === undefined ? APP_NOTES[demo().app()] : undefined) ??
            [],
    );

    // remember the note opened last, which comes first
    const [first, setFirst] = createSignal<Note | undefined>(undefined);

    // find the box of each note's element, none for one out of view
    const [boxes, setBoxes] = createSignal<ReadonlyMap<Note, Box>>(new Map(), {
        ownedWrite: true,
    });
    createEffect(
        () => [properties.section, notes(), first()] as const,
        ([section, shown, current]) => {
            // wait for the section around
            if (section === undefined) {
                return undefined;
            }

            // measure now
            const alone = shown.find((note) => note === current) ?? shown[0];
            let isTouched = false;
            const measure = () => {
                // show the element of a note alone until the reader scrolls
                if (!isTouched) {
                    reveal(section, alone);
                }

                // find the elements, one alone on a phone
                const all = elementsOf(section, shown);
                const found =
                    window.innerWidth < WIDE && alone !== undefined
                        ? new Map([[alone, all.get(alone) ?? section]])
                        : all;

                // mark them
                highlight(section, found);
                setBoxes(boxesOf(section, found));
            };
            measure();

            // follow the demo as it changes, scrolls and resizes
            const sizes = new ResizeObserver(measure);
            const changes = new MutationObserver(measure);
            sizes.observe(section);
            for (const page of section.querySelectorAll(PAGES)) {
                changes.observe(page, {
                    attributeFilter: ["inert"],
                    childList: true,
                    subtree: true,
                });
            }

            // follow the scrolling inside
            section.addEventListener("scroll", measure, { capture: true, passive: true });
            section.addEventListener("transitionend", measure);

            // leave the lists to the reader once touched
            const touch = () => {
                isTouched = true;
            };
            section.addEventListener("pointerdown", touch, { capture: true, passive: true });

            return () => {
                // stop following, and clear the highlights
                sizes.disconnect();
                changes.disconnect();
                section.removeEventListener("scroll", measure, { capture: true });
                section.removeEventListener("transitionend", measure);
                section.removeEventListener("pointerdown", touch, { capture: true });
                highlight(section, new Map());
            };
        },
    );

    // find the rows, panels and dialogs around the elements, to keep them in sight
    const areas = () => {
        const { section } = properties;
        const shown = boxes();

        return section === undefined
            ? []
            : boxesIn(section, AREAS).filter((area) =>
                  [...shown.values()].some((box) => isOverlapping(area, box)),
              );
    };

    // remember the cards the reader closed or moved, and the size of each
    const [closed, setClosed] = createSignal<ReadonlySet<Note>>(new Set());
    const [sizes, setSizes] = createSignal<ReadonlyMap<Note, Size>>(new Map(), {
        ownedWrite: true,
    });
    const [moved, setMoved] = createSignal<ReadonlyMap<Note, Point>>(new Map());
    const inView = () => {
        const chosen = first();
        const shown = notes().filter((note) => boxes().has(note));

        return chosen === undefined || !shown.includes(chosen)
            ? shown
            : [chosen, ...shown.filter((note) => note !== chosen)];
    };

    // read whether one card stands alone, as on a phone
    const isPhone = () => properties.section !== undefined && window.innerWidth < WIDE;

    // place cards from the top down beside a wide app, so their arrows never cross
    const inOrder = () =>
        window.innerWidth < WIDE
            ? inView()
            : inView().toSorted((one, other) => topOf(one) - topOf(other));
    const topOf = (note: Note) => boxes().get(note)?.y ?? 0;

    // place each card that covers neither another card nor another note's element
    const places = createMemo((): ReadonlyMap<Note, Place> => {
        // place one after another
        const { section } = properties;
        const placed = new Map<Note, Place>();
        for (const note of section === undefined ? [] : inOrder()) {
            // skip a card closed, or not measured yet
            const box = boxes().get(note);
            const size = sizes().get(note);
            if (
                section === undefined ||
                box === undefined ||
                size === undefined ||
                closed().has(note)
            ) {
                continue;
            }

            // stand the one card of a phone under the app
            if (window.innerWidth < WIDE) {
                const bottom = Math.max(
                    ...boxesIn(section, `${APPS}, [data-component="Dock"]`).map(
                        ({ y, height }) => y + height,
                    ),
                );
                placed.set(note, { card: { ...size, x: PHONE_MARGIN, y: bottom + PHONE_GAP } });
                continue;
            }

            // leave a card where the reader moved it
            const own = moved().get(note);
            if (own !== undefined) {
                placed.set(note, placeAt({ ...size, ...own }, box));
                continue;
            }

            // take the best place that covers no card, no title and nothing the notes are on
            const place = placeOf(box, size, {
                cards: [...placed.values()].map(({ card }) => card),
                heads: headBoxesOf(section),
                targets: [...boxes().values()],
                areas: areas(),
                apps: boxesIn(section, APPS),
                section,
            });
            if (place !== undefined) {
                placed.set(note, place);
            }
        }

        return placed;
    });

    // lead on from the last card of a scene to the next scene
    const lastShown = () => notes().findLast((note) => places().has(note));
    const next = () => {
        const scene = demo().scene();

        return scene === undefined ? undefined : SCENES[SCENES.indexOf(scene) + 1];
    };

    // lead a phone on to the next note of the scene first
    const following = () => {
        const [shown] = [...places().keys()];

        return shown === undefined || !isPhone() ? undefined : notes()[notes().indexOf(shown) + 1];
    };

    return (
        <div {...style.attrs(styles.notes)}>
            {/* Pins of the notes without a card */}
            <For
                each={
                    isPhone()
                        ? []
                        : inView().filter((note) => !places().has(note) && sizes().has(note))
                }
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

            {/* Cards */}
            <For each={notes()}>
                {(note) => (
                    <Card
                        note={note}
                        place={places().get(note)}
                        next={
                            note === lastShown() && following() === undefined ? next() : undefined
                        }
                        onNext={following() === undefined ? undefined : () => setFirst(following())}
                        onMeasure={(size) => setSizes((all) => new Map([...all, [note, size]]))}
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

/** Draw a note as a card with an arrow to its element, hidden until placed. */
function Card(properties: {
    readonly note: Note;
    readonly place: Place | undefined;
    readonly next: Scene | undefined;
    readonly onNext: (() => void) | undefined;
    readonly onMeasure: (size: Size) => void;
    readonly onMove: (to: Point) => void;
    readonly onClose: () => void;
}) {
    // measure the card, whose size follows its language
    const demo = useDemo();
    const locale = useLocale();
    const [card, setCard] = createSignal<HTMLElement>();
    createEffect(card, (element) => {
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

    // drag the card with a mouse or a pen, a finger scrolls the page
    let grip: Point | undefined;
    const grab = (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
        const isControl = event.target instanceof Element && event.target.closest("button, a");
        const from = properties.place?.card;
        if (from !== undefined && isControl === null && event.pointerType !== "touch") {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            grip = { x: event.clientX - from.x, y: event.clientY - from.y };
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
            <Show when={properties.place?.line}>
                {(line) => (
                    <svg aria-hidden="true" {...style.attrs(styles.arrow)}>
                        <path
                            d={ArrowPath.line(line())}
                            pathLength={1}
                            {...style.attrs(styles.stroke, styles.line)}
                        />
                        <path
                            d={ArrowPath.heads(ENDS, line())
                                .map(({ path }) => path)
                                .join(" ")}
                            {...style.attrs(styles.stroke, styles.head)}
                        />
                    </svg>
                )}
            </Show>

            {/* Card */}
            <div
                ref={setCard}
                role="note"
                onPointerDown={grab}
                onPointerMove={drag}
                onPointerUp={drop}
                onPointerCancel={drop}
                {...style.attrs(
                    text.base,
                    styles.card,
                    properties.place === undefined
                        ? styles.hidden
                        : styles.at(
                              `${String(properties.place.card.x)}px`,
                              `${String(properties.place.card.y)}px`,
                          ),
                )}
            >
                {/* Messages */}
                <For each={properties.note.says}>
                    {(say) => (
                        <div {...style.attrs(styles.say)}>
                            <ContactFace id={say.author} />
                            <div>
                                <div {...style.attrs(styles.author)}>
                                    {demo().space.contacts.find(say.author)?.title}
                                </div>
                                <Rich message={say.text}>{(name) => <Chip name={name} />}</Rich>
                            </div>
                        </div>
                    )}
                </For>

                {/* Reactions */}
                <div {...style.attrs(styles.reactions)}>
                    <Reactions reactions={properties.note.reactions} />
                </div>

                {/* Next note on a phone */}
                <Show when={properties.onNext}>
                    {(onNext) => (
                        <button
                            type="button"
                            onClick={() => onNext()()}
                            {...style.attrs(text.sm, styles.next, state.focus)}
                        >
                            {locale().render(t.context("action")`next`)}
                            <Icon icon="arrow-right" size={14} />
                        </button>
                    )}
                </Show>

                {/* Next scene */}
                <Show when={properties.next}>
                    {(scene) => (
                        <button
                            type="button"
                            onClick={() => demo().play(scene())}
                            {...style.attrs(text.sm, styles.next, state.focus)}
                        >
                            {locale().render(
                                t.context("action")`next: ${locale().render(scene().title)}`,
                            )}
                            <Icon icon="arrow-right" size={14} />
                        </button>
                    )}
                </Show>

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

/** Draw a mention as a chip, which opens its object if any. */
function Chip(properties: { readonly name: string }) {
    // find the object mentioned
    const demo = useDemo();
    const locale = useLocale();
    const mention = () => present(mentions[properties.name], `mention ${properties.name}`);
    const object = () => {
        const id = mention().object;

        return id === undefined ? undefined : demo().space.find(id);
    };

    return (
        <Show
            when={object()}
            fallback={
                <ChipLabel icon={mention().icon} hue={mention().hue}>
                    {locale().render(mention().label)}
                </ChipLabel>
            }
        >
            {(shown) => <ObjectChip object={shown()} />}
        </Show>
    );
}

/** Find the notes' elements in view. */
function elementsOf(section: HTMLElement, all: readonly Note[]): ReadonlyMap<Note, Element> {
    return new Map(
        all.flatMap((note) => {
            const element = [...section.querySelectorAll(note.target)].find(isInView);

            return element === undefined ? [] : [[note, element] as const];
        }),
    );
}

/** Scroll the lists around a note's element to it on a phone, where little fits. */
function reveal(section: HTMLElement, note: Note | undefined): void {
    // leave a wide app as it opens
    const elements = note === undefined ? [] : [...section.querySelectorAll(note.target)];
    if (window.innerWidth >= WIDE || elements.some(isInView)) {
        return;
    }

    // scroll each list from the element outwards, never the page
    const element = elements.find((each) => each.getBoundingClientRect().width > 0);
    for (const list of element === undefined ? [] : listsAround(element, section)) {
        const around = list.getBoundingClientRect();
        const inside = present(element, "the element").getBoundingClientRect();
        list.scrollBy({
            left: (inside.left + inside.right - around.left - around.right) / 2,
            top: (inside.top + inside.bottom - around.top - around.bottom) / 2,
        });
    }
}

/** Find the scrolling lists around an element in the section, the nearest first. */
function listsAround(element: Element, section: HTMLElement): readonly Element[] {
    // stop at the section
    const around = element.parentElement;
    if (around === null || around === section) {
        return [];
    }

    // take the element around if it scrolls, then go on outwards
    const { overflowX, overflowY } = getComputedStyle(around);
    const isList = [overflowX, overflowY].some((each) => each === "auto" || each === "scroll");
    const rest = listsAround(around, section);

    return [...(isList ? [around] : []), ...rest];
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

/** Find the boxes of the title, the buttons and the switcher, which no card covers. */
function headBoxesOf(section: HTMLElement): readonly Box[] {
    return boxesIn(section, "[data-head] > *");
}

/** Find the boxes of the elements a selector matches in the section. */
function boxesIn(section: HTMLElement, selector: string): readonly Box[] {
    const origin = section.getBoundingClientRect();

    return [...section.querySelectorAll(selector)].map((element) =>
        boxIn(element.getBoundingClientRect(), origin),
    );
}

/** Find the boxes of the notes' elements. */
function boxesOf(section: HTMLElement, found: ReadonlyMap<Note, Element>): ReadonlyMap<Note, Box> {
    const origin = section.getBoundingClientRect();

    return new Map(
        [...found].map(([note, element]) => [note, boxIn(element.getBoundingClientRect(), origin)]),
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

/** What stands around a card to place. */
type Surroundings = {
    /** The cards placed before. */
    readonly cards: readonly Box[];
    /** The boxes of the title and the switcher. */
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
    const { cards, heads, targets, areas, apps, section } = around;
    const { left } = section.getBoundingClientRect();
    const first = MARGIN - left;
    const last = window.innerWidth - MARGIN - left - size.width;
    const across = box.x + box.width / 2 - size.width / 2;
    const down = box.y + box.height / 2 - size.height / 2;
    const spots = NUDGES.flatMap((nudge): readonly Point[] => [
        { x: box.x + box.width + GAP, y: down + nudge },
        { x: box.x - GAP - size.width, y: down + nudge },
        { x: first, y: down + nudge },
        { x: last, y: down + nudge },
        { x: across + nudge, y: box.y - GAP - size.height },
        { x: across + nudge, y: box.y + box.height + GAP },
    ]);

    // leave out those out of view or over what no card covers
    const isCompact = window.innerWidth < WIDE;
    const room = spots
        .map(({ x, y }): Box => ({ ...size, x: Math.min(last, Math.max(first, x)), y }))
        .filter(
            (card) =>
                card.y >= 0 &&
                card.y + card.height <= section.offsetHeight - MARGIN &&
                !(isCompact ? [box] : [...cards, ...heads, ...targets]).some((each) =>
                    isOverlapping(card, each),
                ),
        );

    // count the cards placed on the same side of the window
    const middle = section.offsetWidth / 2;
    const isLeft = (card: Box) => card.x + card.width / 2 < middle;
    const besides = (card: Box) => cards.filter((each) => isLeft(each) === isLeft(card)).length;

    // take the one that covers, strays and crowds the least
    const costOf = (card: Box) =>
        sum(areas.map((area) => overlapOf(card, area))) * COST.area +
        sum(apps.map((app) => overlapOf(card, app))) * COST.app +
        distanceOf(card, box) * DISTANCE_COST +
        (besides(card) > 1 ? CROWD_COST : 0);
    const [best] = room
        .map((card) => ({ card, cost: costOf(card) }))
        .toSorted((one, other) => one.cost - other.cost);

    return best === undefined ? undefined : placeAt(best.card, box);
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

/** Stand a card at its box, its arrow to the nearest side of what it is on. */
function placeAt(card: Box, box: Box) {
    // compare how far the card is off each side
    const off: Readonly<Record<Side, number>> = {
        top: box.y - (card.y + card.height),
        right: card.x - (box.x + box.width),
        bottom: card.y - (box.y + box.height),
        left: box.x - (card.x + card.width),
    };
    const beside = (["left", "right"] as const).find((each) => off[each] > ASIDE);
    const side = beside ?? (off.top > off.bottom ? "top" : "bottom");

    return { card, line: lineOf(card, box, side) };
}

/** Run an arrow from a card back to a side of a box, bent to one side. */
function lineOf(card: Box, box: Box, side: Side) {
    // join the middles of the sides that face each other
    const start = sideOf(card, ACROSS[side], 0);
    const end = sideOf(box, side, CLEARANCE);
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const bend = Math.min(BEND, BEND_LIMIT / Math.max(1, length));
    const middle = {
        x: (start.x + end.x) / 2 - (end.y - start.y) * bend,
        y: (start.y + end.y) / 2 + (end.x - start.x) * bend,
    };

    return { start, middle, end, corners: [] };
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
function boxIn(rectangle: DOMRect, origin: DOMRect): Box {
    return {
        x: rectangle.left - origin.left,
        y: rectangle.top - origin.top,
        width: rectangle.width,
        height: rectangle.height,
    };
}

/** Read the middle of a box's side, some pixels off it. */
function sideOf({ x, y, width, height }: Box, side: Side, distance: number) {
    if (side === "top") {
        return { x: x + width / 2, y: y - distance };
    } else if (side === "bottom") {
        return { x: x + width / 2, y: y + height + distance };
    } else if (side === "left") {
        return { x: x - distance, y: y + height / 2 };
    } else {
        return { x: x + width + distance, y: y + height / 2 };
    }
}

/** Draw a line in along its length. */
const drawn = style.keyframes({ from: { strokeDashoffset: 1 }, to: { strokeDashoffset: 0 } });

/** Raise a card into place. */
const raised = style.keyframes({
    from: { opacity: 0, transform: "translateY(4px)" },
    to: { opacity: 1, transform: "none" },
});

/** Show an arrow's head. */
const shown = style.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

/** The styles of the notes. */
const styles = style.create({
    notes: {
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
    card: {
        animationDuration: motion.durationMedium,
        animationName: raised,
        animationTimingFunction: motion.easingStandard,
        backgroundColor: color.popover,
        borderRadius: radius[5],
        boxShadow: shadow.overlay,
        boxSizing: "border-box",
        color: color.foreground,
        cursor: { default: "grab", ":active": "grabbing" },
        display: "grid",
        gap: space[3],
        lineHeight: 1.45,
        inlineSize: { default: "max-content", [media.maxLg]: "calc(100vw - 40px)" },
        maxInlineSize: { default: "15.5rem", [media.maxLg]: "none" },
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
    next: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderRadius: radius[2],
        borderWidth: 0,
        color: swatch.accentSolid,
        cursor: "pointer",
        display: "flex",
        font: "inherit",
        fontWeight: weight.semibold,
        gap: space[1],
        marginInlineStart: "2rem",
        padding: 0,
    },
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
        animationDelay: motion.durationLong,
        animationDuration: motion.durationShort,
        animationFillMode: "backwards",
        animationName: shown,
        animationTimingFunction: motion.easingStandard,
    },
});
