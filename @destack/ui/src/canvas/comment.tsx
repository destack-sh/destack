import { argument, t } from "@destack/locale";
import { BATCH_LIMIT, comment, type ObjectType, TextSpan } from "@destack/object";
import * as style from "@destack/style";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { state } from "@destack/theme/state";
import { color, radius, shadow, space, stroke } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    Show,
    untrack,
    useAction,
    useActions,
    useClient,
    useLocale,
    useObject,
    useQuery,
    useSelection,
} from "@destack/view";
import { type ActivityCommentRow, showPoint } from "../activity/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    type ObjectCommentDraft,
    ObjectCommentPopover,
    ObjectThreadPopover,
} from "../object-activity/index.ts";
import { type CanvasPoint, commentShapes } from "./action.ts";
import { type CanvasBox, useCanvas } from "./state.ts";

/** The width of a mark in pixels: a small avatar and the ring around it. */
const MARK_SIZE = 28;

/** The styles of the comments on a canvas. */
const styles = style.create({
    overlay: {
        position: "absolute",
        inset: 0,
        // keep the marks on their shapes in a language written from the right, as the canvas does
        direction: "ltr",
        pointerEvents: "none",
    },
    // stand off the top start corner of the shapes, clear of their handles, one for each thread
    marks: (left: string, top: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        display: "flex",
        gap: space[1],
        translate: `calc(-100% - ${space[1]}) calc(-100% - ${space[1]})`,
    }),
    // stand with their tail on the point
    spot: { translate: "-100% -100%" },
    mark: {
        display: "flex",
        padding: stroke.ring,
        borderWidth: 0,
        borderRadius: radius.full,
        borderEndEndRadius: 0,
        backgroundColor: color.background,
        boxShadow: shadow.raised,
        pointerEvents: "auto",
    },
});

/** The properties of the comments on a canvas. */
export interface CanvasCommentsProperties {
    /** The type of the object the canvas shows. */
    readonly object: ObjectType;
    /** The object the canvas shows, whose comments they are. */
    readonly reference: ObjectReference;
    /** The type of the shapes. */
    readonly contents: ObjectType;
}

/** Render the open threads over the viewport, and start one on the selected shapes or a point. */
export function CanvasComments(properties: CanvasCommentsProperties): JSX.Element {
    // read whether the person may comment
    const canvas = useCanvas();
    const actions = useActions();
    const commenting = useAction(() => ({
        action: comment.action("create"),
        given: { parent: properties.reference },
        isFollowed: false,
    }));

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
        <AsyncBoundary fallback={null}>
            {/* Marks */}
            <div data-slot="canvas-comments" {...style.attrs(styles.overlay)}>
                <CanvasThreads {...properties} />
            </div>

            {/* First comment of a new thread */}
            <Show when={commenting.isPermitted() === true}>
                <CanvasCommentField {...properties} />
            </Show>
        </AsyncBoundary>
    );
}

/** Render the field of a new thread beside the selected shapes, else beside a point. */
function CanvasCommentField(properties: CanvasCommentsProperties): JSX.Element {
    // open it with the comment action
    const canvas = useCanvas();
    const actions = useActions();
    let overlay: HTMLElement | undefined;
    const [draft, setDraft] = createSignal<ObjectCommentDraft | undefined>(undefined, {
        ownedWrite: true,
    });
    const referenceOf = (id: string) =>
        properties.contents.reference(properties.reference.scope, id);
    onCleanup(
        actions.handle(commentShapes, {
            isEnabled: () => canvas.selection().length <= BATCH_LIMIT,
            run: ({ values }) => {
                // read the selected shapes, else the point given, pointed at or in the middle
                const shapes = canvas.selected(canvas.selection());
                const point = values.point ?? canvas.pointer() ?? canvas.middle();
                const corner = present(overlay, "the field's overlay").getBoundingClientRect();
                const { x, y, width, height } = canvas.toScreen(shapes ?? boxAt(point));

                // open the field beside them
                setDraft(() => ({
                    selection:
                        shapes === undefined
                            ? { kind: "point", x: point.x, y: point.y }
                            : { kind: "contents", contents: canvas.selection().map(referenceOf) },
                    box: { x: x + corner.x, y: y + corner.y, width, height },
                    body: [],
                }));
            },
        }),
    );

    return (
        <div ref={(created) => (overlay = created)} {...style.attrs(styles.overlay)}>
            <ObjectCommentPopover
                object={properties.object}
                scope={properties.reference.scope}
                id={properties.reference.id}
                draft={draft()}
                side="right"
                onDraftChange={(next) => setDraft(() => next)}
            />
        </div>
    );
}

/** An open thread on a canvas: on some of its shapes, or on a point. */
interface CanvasThread {
    /** The first comment. */
    readonly row: ActivityCommentRow;
    /** The identifiers of the shapes, empty on a point. */
    readonly ids: readonly string[];
    /** The point, undefined on shapes. */
    readonly point: CanvasPoint | undefined;
}

/** The threads marked at one place over a canvas. */
interface CanvasMark {
    /** Where the place is over the viewport. */
    readonly at: CanvasPoint;
    /** Whether it is a point, whose mark has its tail on it. */
    readonly isSpot: boolean;
    /** The threads, oldest first. */
    readonly threads: CanvasThread[];
}

/** Read the empty box at a point. */
function boxAt(point: CanvasPoint): CanvasBox {
    return { ...point, width: 0, height: 0 };
}

/** Render the marks of the open threads, those near each other in a row. */
function CanvasThreads(properties: CanvasCommentsProperties): JSX.Element {
    // follow the open threads on shapes and points
    const canvas = useCanvas();
    const locale = useLocale();
    const selection = useSelection();
    const client = useClient({ comment });
    const comments = useQuery(() => {
        const { packageId, type, id } = properties.reference;

        return client.comment.findMany({
            where: {
                parent: { packageId, type, id },
                thread: { isNull: true },
                resolvedAt: { isNull: true },
            },
            orderBy: { createdAt: "asc" },
        });
    });
    const threads = createMemo(() =>
        comments().flatMap((row): CanvasThread[] => {
            // place a thread on contents
            const selected = row.selection;
            if (selected?.kind === "contents") {
                return [{ row, ids: selected.contents.map(({ id }) => id), point: undefined }];
            }

            // place one on a point, and skip one on the whole object or its text
            return selected?.kind === "point" ? [{ row, ids: [], point: selected }] : [];
        }),
    );

    // place them on the shapes that stand or on their point, near ones beside each other
    const marks = createMemo(() => {
        const placed: CanvasMark[] = [];
        for (const thread of threads()) {
            // find where the thread stands, nowhere once its shapes are gone
            const { ids, point } = thread;
            const box = point === undefined ? canvas.selected(ids) : boxAt(point);
            if (box === undefined) {
                continue;
            }

            // join the mark it would cover, else start one
            const at = canvas.toScreen(box);
            const near = placed.find(
                (mark) =>
                    Math.abs(mark.at.x - at.x) < MARK_SIZE &&
                    Math.abs(mark.at.y - at.y) < MARK_SIZE,
            );
            if (near === undefined) {
                placed.push({ at, isSpot: point !== undefined, threads: [thread] });
            } else {
                near.threads.push(thread);
            }
        }

        return placed;
    });

    // open a thread beside its mark, with its shapes selected
    const host = useObject(() => properties.reference);
    const [opened, setOpened] = createSignal<string | undefined>();
    const [anchor, setAnchor] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const shown = createMemo(() => comments().find((row) => row.id === opened()));
    const open = (mark: HTMLElement, { row, ids }: CanvasThread) => {
        // select the shapes that stand
        const { scope } = properties.reference;
        selection.select(
            ids
                .filter((id) => canvas.byId().has(id))
                .map((id) => properties.contents.reference(scope, id)),
        );

        // show the thread at the mark
        setAnchor(() => mark);
        setOpened(row.id);
    };

    return (
        <>
            <For each={marks()} keyed={({ threads: [first] }) => first?.row.id}>
                {(mark) => (
                    <div
                        data-slot="canvas-comments-row"
                        {...style.attrs(
                            styles.marks(`${String(mark().at.x)}px`, `${String(mark().at.y)}px`),
                            mark().isSpot && styles.spot,
                        )}
                    >
                        <For each={mark().threads} keyed={({ row }) => row.id}>
                            {(thread) => (
                                <button
                                    ref={(created) => {
                                        // follow the open thread's mark as it joins another
                                        if (untrack(() => opened() === thread().row.id)) {
                                            setAnchor(() => created);
                                        }
                                    }}
                                    type="button"
                                    data-slot="canvas-comment"
                                    aria-label={locale().render(
                                        t.context("label")`Comment: ${argument("text")}`,
                                        { text: TextSpan.plain(thread().row.body) },
                                    )}
                                    onClick={(event) => open(event.currentTarget, thread())}
                                    {...style.attrs(styles.mark, state.focus)}
                                >
                                    <ObjectAvatar reference={thread().row.author} size="sm" />
                                </button>
                            )}
                        </For>
                    </div>
                )}
            </For>

            {/* Open thread */}
            <Show when={host()}>
                {(object) => (
                    <ObjectThreadPopover
                        object={object()}
                        thread={shown()}
                        anchor={anchor()}
                        onClose={() => setOpened(undefined)}
                    />
                )}
            </Show>
        </>
    );
}
