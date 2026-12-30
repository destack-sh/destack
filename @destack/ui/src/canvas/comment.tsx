import { argument, t } from "@destack/locale";
import {
    BATCH_LIMIT,
    comment,
    type CommentSelection,
    type ObjectRow,
    type ObjectType,
    reaction,
    TextSpan,
} from "@destack/object";
import { nth } from "@destack/schema";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { transitionProperty } from "@destack/theme/motion.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, stroke } from "@destack/theme/tokens.stylex";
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
import { type ActivityCommentRow, showPoint } from "../activity/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    type ObjectCommentDraft,
    ObjectCommentPopover,
    ObjectThreadPopover,
    useCommentable,
} from "../object-activity/index.ts";
import { type CanvasPoint, commentShapes } from "./action.ts";
import { pixels } from "./pixels.ts";
import { type CanvasBox, CanvasState, useCanvas } from "./state.ts";

/** The width of a mark in pixels: a small avatar and the ring around it. */
const MARK_SIZE = 28;

/** The pixels between two marks in a row. */
const MARK_GAP = 4;

/**
 * The most marks in a row below full size, the last of them the count of the rest.
 *
 * Four marks and their gaps are 124 pixels wide, a tenth of a laptop's window.
 */
const ROW_LENGTH = 4;

/**
 * The most marks in a line at full size, where every thread shows as a zoom parts them no further.
 *
 * Eight marks and their gaps are 252 pixels wide, which fits a phone of 360.
 */
const LINE_LENGTH = 8;

/** The styles of the comments on a canvas. */
const styles = style.create({
    overlay: {
        position: "absolute",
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
    // stand off the top start corner of the shapes, clear of their handles, one for each thread
    marks: (left: string, top: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "end",
        gap: MARK_GAP,
        width: "max-content",
        maxWidth: LINE_LENGTH * (MARK_SIZE + MARK_GAP) - MARK_GAP,
        translate: `calc(-100% - ${space[1]}) calc(-100% - ${space[1]})`,
    }),
    // glide to the first thread that stays
    moving: {
        transitionProperty: transitionProperty.items,
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
    // glide as fast as a mark leaves
    closing: { transitionDuration: `calc(${motion.durationMedium} * 2 / 3)` },
    // make room for a mark, and close up behind it
    joining: {
        marginInlineStart: { default: 0, "@starting-style": -(MARK_SIZE + MARK_GAP) },
    },
    leaving: { marginInlineStart: -(MARK_SIZE + MARK_GAP) },
    // stand with their tail on the point
    spot: { translate: "-100% -100%" },
    mark: {
        display: "flex",
        padding: stroke.ring,
        borderWidth: 0,
        borderRadius: radius.full,
        borderEndEndRadius: 0,
        backgroundColor: color.popover,
        boxShadow: shadow.raised,
        pointerEvents: "auto",
    },
    // stand as wide as an avatar for two digits
    count: {
        alignItems: "center",
        justifyContent: "center",
        minWidth: MARK_SIZE,
        paddingInline: space[1],
        borderRadius: radius.full,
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
}

/** Render the open threads over the viewport, and start one on the selected shapes or a point. */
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
            <AsyncBoundary fallback={null}>
                {/* Marks */}
                <CanvasThreads object={host()} />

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

/** The threads marked at one place over a canvas. */
interface CanvasMark {
    /** The thread that identifies the row, the same one while it stays. */
    readonly key: string;
    /** Where the place is from the camera, in pixels. */
    readonly at: CanvasPoint;
    /** Whether it is a point, whose mark has its tail on it. */
    readonly isSpot: boolean;
    /** The first comments of the threads. */
    readonly threads: readonly ActivityCommentRow[];
    /** The place of each thread on the canvas. */
    readonly places: readonly CanvasBox[];
}

/** Read the empty box at a point. */
function boxAt({ x, y }: CanvasPoint): CanvasBox {
    return { x, y, width: 0, height: 0 };
}

/** Report whether two rows of marks, which end at their places, cover each other. */
function isCovering(one: CanvasMark, other: CanvasMark, length: number): boolean {
    // measure the row that ends further right, which spans to the left
    const right = one.at.x >= other.at.x ? one : other;
    const width = Math.min(right.threads.length, length) * (MARK_SIZE + MARK_GAP);

    return Math.abs(one.at.x - other.at.x) < width && Math.abs(one.at.y - other.at.y) < MARK_SIZE;
}

/** Read the box of what a thread comments on, undefined off the canvas. */
function boxOf(canvas: CanvasState, selection: CommentSelection | null): CanvasBox | undefined {
    // surround the shapes that stand
    if (selection?.kind === "objects") {
        return canvas.selected(selection.objects.map(({ id }) => id));
    }

    return selection?.kind === "point" ? boxAt(selection) : undefined;
}

/** Render the marks of the open threads, those near each other in a row. */
function CanvasThreads(properties: {
    /** The object the canvas shows. */
    readonly object: LookupObject;
}): JSX.Element {
    // follow the open threads on shapes and points
    const canvas = useCanvas();
    const locale = useLocale();
    const selection = useSelection();
    const client = useClient({ comment, reaction });
    const comments = useQuery(() => {
        const { type, row } = properties.object;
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
    const transitions = new ListTransition(comments, ({ id }) => id);
    const isLeaving = (id: string) => transitions.motion(id) === "leave";

    // place them at this zoom on their shapes or their point, near ones beside each other
    const zoom = useZoom();
    const length = () => (zoom() >= 1 ? LINE_LENGTH : ROW_LENGTH);
    const marks = createMemo((before: readonly CanvasMark[] = []): readonly CanvasMark[] => {
        // place each thread
        const keys = new Set(before.map(({ key }) => key));
        const placed: CanvasMark[] = [];
        for (const row of transitions.items()) {
            // skip one on the whole object, on its text or on deleted shapes
            const box = boxOf(canvas, row.selection);
            if (box === undefined) {
                continue;
            }

            // start a row at its place
            let mark: CanvasMark = {
                key: row.id,
                at: { x: box.x * zoom(), y: box.y * zoom() },
                isSpot: row.selection?.kind === "point",
                threads: [row],
                places: [boxAt(box)],
            };

            // join the rows it covers, each of which widens it
            const next = () => placed.findIndex((other) => isCovering(mark, other, length()));
            for (let near = next(); near >= 0; near = next()) {
                const other = nth(placed.splice(near, 1), 0);
                mark = {
                    // stand at the first thread that stays
                    ...(other.threads.every(({ id }) => isLeaving(id)) ? mark : other),
                    threads: [...other.threads, ...mark.threads],
                    places: [...other.places, ...mark.places],
                };
            }
            placed.push(mark);
        }

        // identify a row as before, also once its first thread leaves or returns
        return placed.map((mark) => {
            const last = mark.threads.find(({ id }) => keys.has(id));

            return { ...mark, key: last?.id ?? mark.key };
        });
    });

    // list the first ones of a longer row, whose last mark counts the rest
    const listed = ({ threads }: CanvasMark) =>
        zoom() >= 1 || threads.length <= ROW_LENGTH ? threads : threads.slice(0, ROW_LENGTH - 1);

    // open a thread beside its shapes, which it selects
    const [isBlank, setBlank] = createSignal(true, { ownedWrite: true });
    const [opened, setOpened] = createSignal<string | undefined>((id) => {
        // close a resolved thread, unless its reply has words
        const isOpen = comments().some((row) => row.id === id);

        return isOpen || !isBlank() ? id : undefined;
    });
    const shown = createMemo((before: ActivityCommentRow | undefined) => {
        const id = opened();

        return id === undefined ? undefined : (comments().find((row) => row.id === id) ?? before);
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

    return (
        <>
            <For each={marks()} keyed={({ key }) => key}>
                {(mark) => (
                    <div
                        data-slot="canvas-comments-row"
                        {...style.attrs(
                            styles.marks(pixels(mark().at.x), pixels(mark().at.y)),
                            mark().isSpot && styles.spot,
                            mark().threads.some(({ id }) => transitions.motion(id)) &&
                                styles.moving,
                            mark().threads.some(({ id }) => isLeaving(id)) && styles.closing,
                        )}
                    >
                        <For each={listed(mark())} keyed={({ id }) => id}>
                            {(thread) => (
                                <button
                                    {...transitions.attributes(thread().id)}
                                    type="button"
                                    data-slot="canvas-comment"
                                    aria-label={locale().render(
                                        t.context("label")`Comment: ${argument("text")}`,
                                        { text: TextSpan.plain(thread().body) },
                                    )}
                                    onClick={() => open(thread())}
                                    {...style.attrs(
                                        styles.mark,
                                        state.focus,
                                        transitions.motion(thread().id) === "join" && [
                                            transition.item,
                                            styles.joining,
                                        ],
                                        isLeaving(thread().id) && [
                                            transition.itemLeaving,
                                            styles.leaving,
                                        ],
                                    )}
                                >
                                    <ObjectAvatar reference={thread().author} size="sm" />
                                </button>
                            )}
                        </For>

                        {/* Count of the rest, which zooms to every one */}
                        <Show when={mark().threads.length - listed(mark()).length}>
                            {(count) => (
                                <button
                                    type="button"
                                    data-slot="canvas-comment-count"
                                    aria-label={locale().render(
                                        t.context("action")`${argument("count")} more`,
                                        { count: count() },
                                    )}
                                    onClick={() => canvas.show(CanvasState.union(mark().places))}
                                    {...style.attrs(
                                        text.xs,
                                        styles.mark,
                                        styles.count,
                                        state.focus,
                                    )}
                                >
                                    +{count()}
                                </button>
                            )}
                        </Show>
                    </div>
                )}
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
