import { argument, t } from "@destack/locale";
import {
    BATCH_LIMIT,
    comment,
    type CommentPlace,
    type CommentSelection,
    type ObjectRow,
    type ObjectType,
    reaction,
    TextSpan,
} from "@destack/object";
import { isSameList, nth, present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { transition } from "@destack/theme/motion";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, shadow, size, space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    createSignal,
    For,
    type JSX,
    type LookupObject,
    onCleanup,
    Show,
    useActions,
    useClient,
    useLocale,
    useQuery,
    useSelection,
} from "@destack/view";
import { ListTransition } from "@destack/view/motion";
import { ActionButton } from "../action/index.ts";
import { type ActivityCommentRow, showPoint } from "../activity/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import {
    type ObjectCommentDraft,
    ObjectCommentPopover,
    ObjectThread,
    ObjectThreadPopover,
    useCommentable,
} from "../object-activity/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import {
    ObjectReactionButton,
    ObjectReactions,
    type ObjectReactionsProperties,
    type ReactionRow,
} from "../reaction/index.ts";
import { commentShapes } from "./action.ts";
import { type CanvasBox, type CanvasPoint } from "./shape.ts";
import { CanvasCommentCard, dragFrom } from "./card.tsx";
import { Ink } from "./ink.ts";
import { pixels } from "./pixels.ts";
import { CanvasState, ROW_HEIGHT, ROW_OFFSET, STROKES, useCanvas } from "./state.ts";

/** The pixels between two marks in a row. */
const MARK_GAP = 4;

/** The width of a reaction in pixels: an emoji, two digits and the space around them. */
const REACTION_WIDTH = 48;

/** The most emojis a row lists, the others counted: four are 208 pixels, half a phone's width. */
const EMOJI_LIMIT = 4;

/** The width of the buttons that react and comment in pixels, with the gap between them. */
const BUTTONS_WIDTH = 52;

/** The width of the bubble of a thread on a point in pixels: an avatar and the ring around it. */
const BUBBLE_SIZE = 28;

/** The width of a count in pixels: a sign, two digits and the space around them. */
const COUNT_WIDTH = 40;

/**
 * The zoom below which a row only counts what stands in it.
 *
 * A box of 120 pixels is 60 wide there, too narrow for a reaction, a thread and the buttons.
 */
const COUNT_ZOOM = 0.5;

/** The styles of the comments on a canvas. */
const styles = style.create({
    overlay: {
        position: "absolute",
        // order the marks among themselves
        isolation: "isolate",
        // place the marks on their shapes in a language written from the right, as the canvas does
        direction: "ltr",
        pointerEvents: "none",
    },
    // stand where the camera puts the canvas, so a pan moves the overlay alone
    camera: (left: string, top: string) => ({ insetInlineStart: left, insetBlockStart: top }),
    // cover what a new thread comments on
    place: (left: string, top: string, width: string, height: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        width,
        height,
    }),
    // stand below a shape's lower left corner in one line
    row: (left: string, top: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        display: "flex",
        alignItems: "center",
        gap: space[1],
        width: "max-content",
        pointerEvents: "auto",
        // reach up to the shape, so the pointer moves from one to the other
        "::before": {
            content: "''",
            position: "absolute",
            insetInline: 0,
            insetBlockStart: `calc(-1 * ${space[3]})`,
            blockSize: space[3],
        },
    }),
    // cover the others while a person adds to it
    front: { zIndex: 1 },
    // offer more only on a selected shape where nothing points
    more: {
        display: { default: "none", [media.hover]: "flex" },
        gap: space[1],
        borderRadius: radius.full,
        backgroundColor: color.popover,
        boxShadow: shadow.raised,
    },
    chosen: { display: "flex" },
    // make room for a mark, and close up behind it
    joining: {
        marginInlineStart: {
            default: 0,
            "@starting-style": `calc(-1 * (${size[1]} + ${space[1]}))`,
        },
    },
    leaving: { marginInlineStart: `calc(-1 * (${size[1]} + ${space[1]}))` },
    mark: {
        display: "flex",
        padding: 0,
        borderWidth: 0,
        borderRadius: radius.full,
        backgroundColor: color.popover,
        pointerEvents: "auto",
        // pull it out by a finger too, which scrolls nothing
        touchAction: "none",
    },
    // stand with its tail on the point
    bubble: {
        padding: stroke.ring,
        borderEndEndRadius: 0,
        boxShadow: shadow.raised,
    },
    fold: {
        position: "absolute",
        insetBlockStart: `calc(-1 * ${space[3]})`,
        insetInlineEnd: `calc(-1 * ${space[3]})`,
        borderRadius: radius.full,
    },
    // stand as high as a reaction
    count: {
        alignItems: "center",
        justifyContent: "center",
        minWidth: size[1],
        height: size[1],
        paddingInline: space[2],
        backgroundColor: color.muted,
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
});

/** The properties of the comments on a canvas. */
export interface CanvasCommentsProperties {
    /** The type of the object the canvas shows. */
    readonly object: ObjectType;
    /** The object the canvas shows, whose comments they are. */
    readonly row: ObjectRow;
    /** The type of the shapes. */
    readonly shape: ObjectType;
    /** The reactions to the shapes, oldest first. */
    readonly reactions: readonly ReactionRow[];
}

/** Render the reactions to each shape and its open threads below it, and start new ones. */
export function CanvasComments(properties: CanvasCommentsProperties): JSX.Element {
    // read whether the person may comment
    const canvas = useCanvas();
    const actions = useActions();
    const host = (): LookupObject => ({ type: properties.object, row: properties.row });
    const isCommentable = useCommentable(host);

    // pan the point of a thread to the middle of the view
    onCleanup(
        actions.handle(showPoint, {
            run: ({ values }) => {
                const from = canvas.toScreen(boxAt(values.point));
                const to = canvas.toScreen(boxAt(canvas.middle()));
                canvas.pan({ x: to.x - from.x, y: to.y - from.y });
            },
        }),
    );

    return (
        <div
            data-slot="canvas-comments"
            {...style.attrs(
                styles.overlay,
                styles.camera(pixels(canvas.camera().x), pixels(canvas.camera().y)),
            )}
        >
            {/* Marks */}
            <AsyncBoundary fallback={null}>
                <CanvasMarks
                    object={host()}
                    shape={properties.shape}
                    reactions={properties.reactions}
                    isCommentable={isCommentable()}
                />
            </AsyncBoundary>

            <AsyncBoundary fallback={null}>
                {/* First comment of a new thread */}
                <Show when={isCommentable()}>
                    <CanvasCommentField object={host()} shape={properties.shape} />
                </Show>
            </AsyncBoundary>
        </div>
    );
}

/** Render the field of a new thread beside the selected shapes, else beside a point. */
function CanvasCommentField(properties: {
    /** The object the canvas shows. */
    readonly object: LookupObject;
    /** The type of the shapes. */
    readonly shape: ObjectType;
}): JSX.Element {
    // open it with the comment action
    const canvas = useCanvas();
    const actions = useActions();
    const [draft, setDraft] = createSignal<ObjectCommentDraft | undefined>(undefined, {
        ownedWrite: true,
    });
    const referenceOf = (id: string) => properties.shape.reference(properties.object.row.scope, id);
    onCleanup(
        actions.handle(commentShapes, {
            isEnabled: () => !canvas.isLoading() && canvas.selection().length <= BATCH_LIMIT,
            run: ({ values }) => {
                // read the selected shapes, else the point given, pointed at or in the middle
                const shapes = canvas.selected(canvas.selection());
                const point = values.point ?? canvas.pointer() ?? canvas.middle();

                // open the field beside them
                setDraft(() => ({
                    selection:
                        shapes === undefined
                            ? { kind: "point", x: point.x, y: point.y }
                            : { kind: "objects", objects: canvas.selection().map(referenceOf) },
                    body: [],
                }));
            },
        }),
    );

    return (
        <CanvasPlace selection={draft()?.selection ?? null}>
            {(place) => (
                <ObjectCommentPopover
                    object={properties.object}
                    anchor={place()}
                    draft={draft()}
                    side="right"
                    onDraftChange={(next) => setDraft(() => next)}
                />
            )}
        </CanvasPlace>
    );
}

/** Cover what a thread comments on, for a popover beside it. */
function CanvasPlace(properties: {
    /** What the thread comments on, null while there is no thread. */
    readonly selection: CommentSelection | null;
    /** Render the popover beside the place. */
    readonly children: (place: Accessor<HTMLElement | undefined>) => JSX.Element;
}): JSX.Element {
    // follow the shapes or the point, and stay there while the popover closes
    const canvas = useCanvas();
    const zoom = useZoom();
    const box = createMemo(
        (before: CanvasBox = boxAt({ x: 0, y: 0 })) =>
            boxOf(canvas, properties.selection) ?? before,
    );
    const [place, setPlace] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });

    return (
        <div
            ref={(created) => setPlace(() => created)}
            data-slot="canvas-comment-place"
            {...style.attrs(
                styles.place(
                    pixels(box().x * zoom()),
                    pixels(box().y * zoom()),
                    pixels(box().width * zoom()),
                    pixels(box().height * zoom()),
                ),
            )}
        >
            {properties.children(place)}
        </div>
    );
}

/** Follow the zoom of the canvas around, which a pan leaves as it is. */
function useZoom(): Accessor<number> {
    const canvas = useCanvas();

    return createMemo(() => canvas.camera().zoom);
}

/** What people say about a shape, about several shapes or about a point. */
interface CanvasMark {
    /** What it is about: the shapes' identifiers, or the point. */
    readonly key: string;
    /** The shapes it is about, none for a point. */
    readonly shapes: readonly string[];
    /** The reactions to its one shape. */
    readonly reactions: readonly ReactionRow[];
    /** The first comments of its open threads. */
    readonly threads: readonly ActivityCommentRow[];
}

/** A row of marks on the screen. */
interface CanvasRow {
    /** The marks in it, several where they would cover each other. */
    readonly marks: readonly CanvasMark[];
    /** Where it stands from the camera, in pixels. */
    readonly at: CanvasBox;
    /** Whether it only counts its marks. */
    readonly isFolded: boolean;
    /** Whether the pointer rests on its shape. */
    readonly isPointed: boolean;
}

/** A thread pulled out into a card. */
interface CanvasCard {
    /** The first comment. */
    readonly thread: ActivityCommentRow;
    /** Where the card stands. */
    readonly place: CommentPlace;
    /** What the thread is about. */
    readonly mark: CanvasMark;
}

/** A card on its way to another place. */
interface CanvasDrag {
    /** The thread's identifier. */
    readonly id: string;
    /** Where the card stands now. */
    readonly place: CommentPlace;
}

/** Read the empty box at a point. */
function boxAt({ x, y }: CanvasPoint): CanvasBox {
    return { x, y, width: 0, height: 0 };
}

/** Read the box of what a thread comments on, undefined off the canvas. */
function boxOf(canvas: CanvasState, selection: CommentSelection | null): CanvasBox | undefined {
    // surround the shapes that stand
    if (selection?.kind === "objects") {
        return canvas.selected(selection.objects.map(({ id }) => id));
    }

    return selection?.kind === "point" ? boxAt(selection) : undefined;
}

/** Read the box of what a mark is about. */
function markedBox(canvas: CanvasState, mark: CanvasMark): CanvasBox {
    // take the box around several shapes, or the point
    const [first, ...others] = mark.shapes;
    const shape = first === undefined ? undefined : canvas.byId().get(first);
    const box =
        canvas.selected(mark.shapes) ??
        present(boxOf(canvas, nth(mark.threads, 0).selection), "the box of a mark");
    if (shape === undefined || others.length > 0) {
        return box;
    }

    // reach below the ink of a stroke, half a pen under the points
    if (shape.form.kind === "stroke") {
        const ink = new Ink(STROKES[shape.style.stroke], shape.form.pen);

        return { ...box, height: box.height + ink.size / 2 };
    }
    // reach below the label of an arrow where the label is lower than the line
    else if (shape.form.kind === "arrow" && shape.label !== "") {
        const label = CanvasState.textHeight(shape.label, Infinity, shape.style.text);
        const bottom = Math.max(box.y + box.height, canvas.arrow(shape).middle.y + label / 2);

        return { ...box, height: bottom - box.y };
    }

    return box;
}

/** Place a mark's row at a zoom, before others move it. */
function placeOf(canvas: CanvasState, mark: CanvasMark, zoom: number): CanvasBox {
    // stand on a point with the bubble's tail
    const box = markedBox(canvas, mark);
    const left = box.x * zoom;
    const bottom = (box.y + box.height) * zoom;
    if (mark.shapes.length === 0) {
        return {
            x: left - BUBBLE_SIZE,
            y: bottom - BUBBLE_SIZE,
            width: BUBBLE_SIZE,
            height: BUBBLE_SIZE,
        };
    }

    // measure the row
    const kinds = new Set(mark.reactions.map(({ emoji }) => emoji)).size;
    const emojis = Math.min(kinds, EMOJI_LIMIT + 1);
    const width =
        emojis * (REACTION_WIDTH + MARK_GAP) + mark.threads.length * (ROW_HEIGHT + MARK_GAP);

    return { x: left, y: bottom + ROW_OFFSET, width, height: ROW_HEIGHT };
}

/** Identify what a mark is about by its shapes, in any order. */
function keyOf(shapes: readonly string[]): string {
    return shapes.toSorted().join(" ");
}

/** Build the mark of shapes without reactions or threads. */
function emptyMark(shapes: readonly string[]): CanvasMark {
    return { key: keyOf(shapes), shapes, reactions: [], threads: [] };
}

/** Report whether two marks show the same. */
function isSameMark(one: CanvasMark, other: CanvasMark): boolean {
    return (
        one.key === other.key &&
        isSameList(one.reactions, other.reactions) &&
        isSameList(one.threads, other.threads)
    );
}

/** Report whether two rows show the same marks at the same place. */
function isSameRow(one: CanvasRow, other: CanvasRow): boolean {
    return (
        one.isFolded === other.isFolded &&
        one.isPointed === other.isPointed &&
        one.at.x === other.at.x &&
        one.at.y === other.at.y &&
        one.at.width === other.at.width &&
        one.at.height === other.at.height &&
        isSameMarks(one.marks, other.marks)
    );
}

/** Report whether two lists of marks show the same, as they are read again on each key. */
function isSameMarks(one: readonly CanvasMark[], other: readonly CanvasMark[]): boolean {
    return (
        one.length === other.length &&
        one.every((mark, index) => isSameMark(mark, nth(other, index)))
    );
}

/** Report whether two lists of rows show the same, as they are placed again on each key. */
function isSameRows(one: readonly CanvasRow[], other: readonly CanvasRow[]): boolean {
    return (
        one.length === other.length && one.every((row, index) => isSameRow(row, nth(other, index)))
    );
}

/** Report whether two lists of cards show the same at the same places. */
function isSameCards(one: readonly CanvasCard[], other: readonly CanvasCard[]): boolean {
    return (
        one.length === other.length &&
        one.every((card, index) => {
            const { thread, place, mark } = nth(other, index);

            return (
                card.thread === thread &&
                card.place.x === place.x &&
                card.place.y === place.y &&
                isSameMark(card.mark, mark)
            );
        })
    );
}

/** Report whether two rows cover each other. */
function isCovering(one: CanvasBox, other: CanvasBox): boolean {
    return (
        one.x < other.x + other.width &&
        other.x < one.x + one.width &&
        one.y < other.y + other.height &&
        other.y < one.y + one.height
    );
}

/** Follow the open threads on an object, oldest first. */
function useThreads(object: () => LookupObject): Accessor<readonly ActivityCommentRow[]> {
    const client = useClient({ comment, reaction });

    return useQuery(() => {
        const { type, row } = object();
        const { packageId, type: name, id } = type.reference(row.scope, row.id);

        return client.comment.findMany({
            where: {
                parent: { packageId, type: name, id },
                thread: { isNull: true },
                resolvedAt: { isNull: true },
            },
            orderBy: { createdAt: "asc" },
            with: { reactions: { orderBy: { createdAt: "asc" } } },
        });
    });
}

/** Render what people say about each shape and point, those near each other as one count. */
function CanvasMarks(properties: {
    /** The object the canvas shows. */
    readonly object: LookupObject;
    /** The type of the shapes. */
    readonly shape: ObjectType;
    /** The reactions to the shapes, oldest first. */
    readonly reactions: readonly ReactionRow[];
    /** Whether the person may comment. */
    readonly isCommentable: boolean;
}): JSX.Element {
    // follow the open threads
    const canvas = useCanvas();
    const actions = useActions();
    const locale = useLocale();
    const selection = useSelection();
    const comments = useThreads(() => properties.object);
    const transitions = new ListTransition(comments, ({ id }) => id);

    // offer a new one on the selected shapes, between a person's strokes and crops
    const isBusy = () => canvas.isDrawing() || canvas.editingPicture() !== undefined;
    const chosen = createMemo(
        () => (isBusy() ? [] : canvas.selection().filter((id) => canvas.byId().has(id))),
        { equals: (one, other) => keyOf(one) === keyOf(other) },
    );

    // group the reactions and the threads by what they are about
    const groups = createMemo((): ReadonlyMap<string, CanvasMark> => {
        // read the reactions to each shape
        const found = new Map<string, CanvasMark>();
        const read = (key: string, shapes: readonly string[]): CanvasMark =>
            found.get(key) ?? { key, shapes, reactions: [], threads: [] };
        for (const [id, reactions] of Map.groupBy(
            properties.reactions,
            ({ parent }) => parent.id,
        )) {
            if (canvas.byId().has(id)) {
                found.set(id, { ...read(id, [id]), reactions });
            }
        }
        for (const thread of transitions.items()) {
            // skip one on the whole object, on its text or on deleted shapes
            const about = thread.selection;
            const objects = about?.kind === "objects" ? about.objects : [];
            const shapes = objects.map(({ id }) => id).filter((id) => canvas.byId().has(id));
            if (about?.kind !== "point" && shapes.length === 0) {
                continue;
            }

            // add it to the others there
            const key =
                about?.kind === "point" ? `${String(about.x)},${String(about.y)}` : keyOf(shapes);
            const mark = read(key, shapes);
            found.set(key, { ...mark, threads: [...mark.threads, thread] });
        }

        return found;
    });

    // add the selected shapes without any
    const marks = createMemo(
        (): readonly CanvasMark[] => {
            const found = [...groups().values()];
            const isNew = chosen().length > 0 && !groups().has(keyOf(chosen()));

            return isNew ? [...found, emptyMark(chosen())] : found;
        },
        { equals: isSameMarks },
    );

    // show a thread with a place as a card, also while a person drags one there
    //  until the thread has the place
    const [dragged, setDragged] = createSignal<CanvasDrag | undefined>(
        () => {
            void comments();

            return undefined;
        },
        { ownedWrite: true },
    );
    const placeAt = (thread: ActivityCommentRow): CommentPlace | null => {
        const drag = dragged();

        return drag?.id === thread.id ? drag.place : thread.place;
    };
    const cards = createMemo(
        (): readonly CanvasCard[] =>
            marks().flatMap((mark) =>
                mark.threads.flatMap((thread) => {
                    const place = placeAt(thread);

                    return place === null ? [] : [{ thread, place, mark }];
                }),
            ),
        { equals: isSameCards },
    );
    const move = (thread: ActivityCommentRow, place: CommentPlace | null): void => {
        // show a card that fails to move where the thread has it
        const moving = actions.run(comment.action("move"), null, {
            id: comment.reference(thread.scope, thread.id),
            place,
        });
        void moving.catch((error: unknown) => {
            setDragged(undefined);
            actions.fail(
                {
                    key: "comment-move",
                    message: (which) => comment.message("move", which, comment.amount(1)),
                },
                error,
            );
        });
    };
    const drag = (
        event: PointerEvent & { readonly currentTarget: HTMLElement },
        thread: ActivityCommentRow,
        from: CommentPlace,
    ): void => {
        // leave the card where it is to a person who may not comment
        if (!properties.isCommentable) {
            return;
        }
        const placeOfDrag = (by: CanvasPoint): CommentPlace => ({
            x: Math.round(from.x + by.x / zoom()),
            y: Math.round(from.y + by.y / zoom()),
        });
        dragFrom(
            event,
            (by) => void setDragged({ id: thread.id, place: placeOfDrag(by) }),
            (by) => {
                // leave the card where it was without a drop
                if (by === null) {
                    setDragged(undefined);
                }
                // show it where it dropped
                else {
                    setDragged({ id: thread.id, place: placeOfDrag(by) });
                    move(thread, placeOfDrag(by));
                }
            },
        );
    };

    // place the rows, that of the selection first
    const zoom = useZoom();
    const isChosen = (mark: CanvasMark) => mark.key === keyOf(chosen());
    const layout = createMemo(
        (): readonly CanvasRow[] => {
            // give each row its full width, the selection's with its buttons
            const bubbles = marks().flatMap((mark) => {
                const threads = mark.threads.filter((thread) => placeAt(thread) === null);
                const isEmpty = threads.length === 0 && mark.reactions.length === 0;

                return isEmpty && !isChosen(mark) ? [] : [{ ...mark, threads }];
            });
            const full = bubbles.map((mark): CanvasRow => {
                const at = placeOf(canvas, mark, zoom());
                const width = at.width + (isChosen(mark) ? BUTTONS_WIDTH : 0);

                return { marks: [mark], at: { ...at, width }, isFolded: false, isPointed: false };
            });

            // place that of the selection first
            const placed: CanvasRow[] = [];
            const isFirst = (row: CanvasRow) => row.marks.some((mark) => isChosen(mark));
            for (const row of full.toSorted(
                (one, other) => Number(isFirst(other)) - Number(isFirst(one)),
            )) {
                // count what stands in it far out, and where it would touch another
                const isCounted =
                    !isFirst(row) &&
                    ((zoom() < COUNT_ZOOM && nth(row.marks, 0).shapes.length > 0) ||
                        (zoom() < 1 &&
                            full.some((other) => other !== row && isCovering(other.at, row.at))));
                let next = isCounted
                    ? { ...row, at: { ...row.at, width: COUNT_WIDTH }, isFolded: true }
                    : row;

                // count together with a count it touches, else move below the row
                const touch = () => placed.findIndex((other) => isCovering(other.at, next.at));
                for (let near = touch(); near >= 0; near = touch()) {
                    const other = nth(placed, near);
                    if (other.isFolded && isCounted) {
                        placed.splice(near, 1);
                        next = { ...other, marks: [...other.marks, ...next.marks] };
                    } else {
                        const y = other.at.y + other.at.height + MARK_GAP;
                        next = { ...next, at: { ...next.at, y } };
                    }
                }
                placed.push(next);
            }

            // keep the order of the marks, so a row stays in the page while its shape is selected
            const order = new Map(marks().map(({ key }, index) => [key, index]));
            const orderOf = ({ marks: [first] }: CanvasRow) => order.get(first?.key ?? "") ?? 0;

            return placed.toSorted((one, other) => orderOf(one) - orderOf(other));
        },
        { equals: isSameRows },
    );

    // offer a new one on the shape pointed at, in its row or one over the others
    const rows = createMemo(
        (): readonly CanvasRow[] => {
            // leave them without a shape there
            const pointed = isBusy() ? undefined : canvas.pointed();
            if (pointed === undefined || !canvas.byId().has(pointed)) {
                return layout();
            }

            // read its row, else place an empty one
            const index = layout().findIndex((row) => row.marks.some(({ key }) => key === pointed));
            const mark = emptyMark([pointed]);
            const found = layout()[index] ?? {
                marks: [mark],
                at: placeOf(canvas, mark, zoom()),
                isFolded: false,
            };
            const width = found.at.width + BUTTONS_WIDTH;
            const next = { ...found, at: { ...found.at, width }, isPointed: true };

            // leave it out where it would cover the selection's row
            const isCovered = layout().some(
                (row) => row.marks.some((each) => isChosen(each)) && isCovering(row.at, next.at),
            );
            if (index === -1) {
                return isCovered ? layout() : [...layout(), next];
            }

            return layout().with(index, next);
        },
        { equals: isSameRows },
    );

    // open a thread beside its shapes, which it selects
    const [isBlank, setBlank] = createSignal(true, { ownedWrite: true });
    const [opened, setOpened] = createSignal<string | undefined>((id) => {
        // close a resolved thread, unless its reply has words
        const isOpen = comments().some((row) => row.id === id);

        return isOpen || !isBlank() ? id : undefined;
    });
    const shown = createMemo((before: ActivityCommentRow | undefined) => {
        // leave a thread that shows as a card to the card
        const id = opened();
        const thread = comments().find((row) => row.id === id);

        return id === undefined || (thread !== undefined && placeAt(thread) !== null)
            ? undefined
            : (thread ?? before);
    });
    const open = (row: ActivityCommentRow) => {
        // stay at the thread the person writes a reply to
        if (!isBlank()) {
            return;
        }

        // select the shapes that stand
        const objects = row.selection?.kind === "objects" ? row.selection.objects : [];
        selection.select(objects.filter(({ id }) => canvas.byId().has(id)));

        // show the thread beside them
        setOpened(row.id);
    };

    // name a thread by its first words
    const labelOf = (thread: ActivityCommentRow) =>
        locale().render(t.context("label")`Comment: ${argument("text")}`, {
            text: TextSpan.plain(TextSpan.start(thread.body) ?? []),
        });

    return (
        <>
            <For each={rows()} keyed={({ marks: [first] }) => first?.key ?? ""}>
                {(row) => {
                    const mark = () => nth(row().marks, 0);
                    const show = () =>
                        canvas.show(
                            CanvasState.union(row().marks.map((each) => markedBox(canvas, each))),
                        );

                    return (
                        <div
                            data-slot="canvas-comments-row"
                            data-shape={mark().shapes.length === 1 ? mark().key : undefined}
                            onPointerLeave={(event) =>
                                canvas.hover(null, CanvasState.shapeAt(event.relatedTarget))
                            }
                            {...style.attrs(
                                styles.row(pixels(row().at.x), pixels(row().at.y)),
                                (isChosen(mark()) || row().isPointed) && styles.front,
                            )}
                        >
                            <Show
                                when={!row().isFolded}
                                fallback={
                                    <CanvasCount
                                        count={row().marks.reduce(
                                            (sum, each) =>
                                                sum + each.reactions.length + each.threads.length,
                                            0,
                                        )}
                                        onShow={show}
                                    />
                                }
                            >
                                {/* Reactions */}
                                <Show when={mark().reactions[0]}>
                                    {(first) => (
                                        <ShapeReactions
                                            reference={first().parent}
                                            reactions={mark().reactions}
                                        />
                                    )}
                                </Show>

                                {/* Threads */}
                                <For each={mark().threads} keyed={({ id }) => id}>
                                    {(thread) => (
                                        <button
                                            {...transitions.attributes(thread().id)}
                                            type="button"
                                            data-slot="canvas-comment"
                                            aria-label={labelOf(thread())}
                                            onClick={() => open(thread())}
                                            onPointerDown={(event) => {
                                                // pull the card out from under the pointer
                                                const box = markedBox(canvas, mark());
                                                const { x, y } = row().at;
                                                drag(event, thread(), {
                                                    x: x / zoom() - box.x,
                                                    y: y / zoom() - box.y,
                                                });
                                            }}
                                            {...style.attrs(
                                                styles.mark,
                                                mark().shapes.length === 0 && styles.bubble,
                                                state.focus,
                                                transitions.motion(thread().id) === "join" && [
                                                    transition.item,
                                                    styles.joining,
                                                ],
                                                transitions.motion(thread().id) === "leave" && [
                                                    transition.itemLeaving,
                                                    styles.leaving,
                                                ],
                                            )}
                                        >
                                            <ObjectAvatar reference={thread().author} size="sm" />
                                        </button>
                                    )}
                                </For>

                                {/* Buttons that add to them */}
                                <Show
                                    when={
                                        mark().shapes.length > 0 &&
                                        (isChosen(mark()) || row().isPointed)
                                    }
                                >
                                    <div
                                        onPointerDown={() => {
                                            // select the shape pointed at, which they act on
                                            if (!isChosen(mark())) {
                                                canvas.select(mark().shapes);
                                            }
                                        }}
                                        {...style.attrs(
                                            styles.more,
                                            isChosen(mark()) && styles.chosen,
                                        )}
                                    >
                                        <Show
                                            when={
                                                mark().shapes.length === 1 &&
                                                properties.shape.attaches(reaction)
                                            }
                                        >
                                            <ObjectReactionButton
                                                reference={properties.shape.reference(
                                                    properties.object.row.scope,
                                                    mark().key,
                                                )}
                                                reactions={mark().reactions}
                                            />
                                        </Show>
                                        <Show when={properties.isCommentable}>
                                            <ActionButton
                                                action={commentShapes}
                                                icon="message-square-plus"
                                                isIconOnly
                                                variant="quiet"
                                                size="sm"
                                            />
                                        </Show>
                                    </div>
                                </Show>
                            </Show>
                        </div>
                    );
                }}
            </For>

            {/* Cards pulled out, each with an arrow to what it is about */}
            <For each={cards()} keyed={({ thread }) => thread.id}>
                {(card) => {
                    const about = () => markedBox(canvas, card().mark);

                    return (
                        <CanvasCommentCard
                            about={{
                                x: about().x * zoom(),
                                y: about().y * zoom(),
                                width: about().width * zoom(),
                                height: about().height * zoom(),
                            }}
                            at={{
                                x: (about().x + card().place.x) * zoom(),
                                y: (about().y + card().place.y) * zoom(),
                            }}
                            label={labelOf(card().thread)}
                            onPointerDown={(event) => drag(event, card().thread, card().place)}
                        >
                            <ThreadCard
                                object={properties.object}
                                thread={card().thread}
                                onFold={
                                    properties.isCommentable
                                        ? () => move(card().thread, null)
                                        : undefined
                                }
                            />
                        </CanvasCommentCard>
                    );
                }}
            </For>

            {/* Open thread */}
            <CanvasPlace selection={shown()?.selection ?? null}>
                {(place) => (
                    <ObjectThreadPopover
                        object={properties.object}
                        thread={shown()}
                        anchor={place()}
                        onClose={() => setOpened(undefined)}
                        isBlank={isBlank()}
                        onBlankChange={setBlank}
                    />
                )}
            </CanvasPlace>
        </>
    );
}

/** Render a thread as a card does, and the button that folds the card. */
function ThreadCard(properties: {
    /** The object the thread is on. */
    readonly object: LookupObject;
    /** The first comment. */
    readonly thread: ActivityCommentRow;
    /** Fold the card into a bubble, absent for a person who may not. */
    readonly onFold: (() => void) | undefined;
}): JSX.Element {
    const locale = useLocale();
    const [isBlank, setBlank] = createSignal(true, { ownedWrite: true });

    return (
        <>
            <ObjectThread
                object={properties.object}
                thread={properties.thread}
                isBlank={isBlank()}
                onBlankChange={(next) => void setBlank(next)}
            />

            {/* Fold, on the corner of the card */}
            <Show when={properties.onFold}>
                {(fold) => (
                    <Button
                        variant="outline"
                        size="sm"
                        isIconOnly
                        aria-label={locale().render(t.context("action")`Fold`)}
                        onClick={() => fold()()}
                        xstyle={styles.fold}
                    >
                        <Icon icon="minimize-2" />
                    </Button>
                )}
            </Show>
        </>
    );
}

/** Render the emojis people react to a shape with most, and the others from their count. */
function ShapeReactions(properties: ObjectReactionsProperties): JSX.Element {
    // pick the most used emojis, in the order each came first
    const locale = useLocale();
    const most = createMemo(() => {
        const groups = [...Map.groupBy(properties.reactions, ({ emoji }) => emoji)];
        const ranked = groups.toSorted(([, one], [, other]) => other.length - one.length);

        return new Set(ranked.slice(0, EMOJI_LIMIT).map(([emoji]) => emoji));
    });
    const others = () => new Set(properties.reactions.map(({ emoji }) => emoji)).size - most().size;

    return (
        <ObjectReactions
            reference={properties.reference}
            reactions={properties.reactions.filter(({ emoji }) => most().has(emoji))}
        >
            <Show when={others() > 0}>
                <Popover>
                    <PopoverTrigger
                        render={(attributes) => (
                            <button
                                {...attributes}
                                type="button"
                                aria-label={locale().render(t.context("action")`All reactions`)}
                                {...style.attrs(text.xs, styles.mark, styles.count, state.focus)}
                            >
                                +{locale().number(others())}
                            </button>
                        )}
                    />
                    <PopoverContent width="fit" align="start">
                        <ObjectReactions
                            reference={properties.reference}
                            reactions={properties.reactions}
                        >
                            {null}
                        </ObjectReactions>
                    </PopoverContent>
                </Popover>
            </Show>
        </ObjectReactions>
    );
}

/** Render the count of marks without room, which zooms to every one. */
function CanvasCount(properties: {
    /** How many there are. */
    readonly count: number;
    /** Zoom to them. */
    readonly onShow: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <button
            type="button"
            data-slot="canvas-comment-count"
            aria-label={locale().render(t.context("action")`Show ${argument("count")}`, {
                count: properties.count,
            })}
            onClick={() => properties.onShow()}
            {...style.attrs(text.xs, styles.mark, styles.count, state.focus)}
        >
            {locale().number(properties.count)}
        </button>
    );
}
