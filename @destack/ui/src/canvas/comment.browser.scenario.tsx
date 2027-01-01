import { principal, Role, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    archivable,
    comment,
    defineObject,
    field,
    reaction,
    revision,
    shareable,
    tracked,
} from "@destack/object";
import { Submission } from "@destack/object/client";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectActivity } from "../object-activity/index.ts";
import { Toaster } from "../toast/index.ts";
import {
    Canvas,
    CanvasFooter,
    CanvasSelection,
    CanvasShapes,
    CanvasViewport,
    CanvasZoom,
} from "./canvas.tsx";
import { CanvasComments } from "./comment.tsx";
import type { CanvasStyle } from "./shape.ts";

/** A sketch of boxes with comments. */
const sketch = defineObject(
    {
        name: "sketch",
        plural: "sketches",
        title: t`${plural(argument("count"), { one: "sketch", other: "sketches" })}`,
        scope: [principal.space],
        fields: {
            /** The name. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [
            archivable({ by: "write" }),
            shareable({ isPublic: true }),
            tracked({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create() }),
);

/** A box of a sketch. */
const box = defineObject(
    {
        name: "box",
        plural: "boxes",
        title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
        scope: [principal.space],
        fields: {
            /** The sketch it is drawn on. */
            sketch: field
                .reference(sketch, { delete: "cascade", history: true })
                .local()
                .labeled(t.context("label")`sketch`),
            /** What it says. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
            /** The distance from the left. */
            x: field.number().labeled(t.context("label")`left`),
        },
        attachments: [reaction.attach({ by: "write" })],
        access: {
            permissions: { read: through("sketch", "read"), write: through("sketch", "write") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** A view of sketches, whose scenarios render the first one with its activity. */
const sketches = defineView({
    name: "sketches",
    title: t.context("title")`Sketches`,
    objects: [sketch, box, comment, reaction, revision],
    component: () => import("../test/root.tsx"),
});

/** The look of a box. */
const STYLE: CanvasStyle = {
    color: "blue",
    background: "blue",
    fill: "semi",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    verticalAlign: "middle",
    opacity: 1,
};

/** The field of a new thread. */
const FIELD = { role: "textbox", name: "Comment", within: { role: "dialog" } };

/** The rows of marks. */
const MARKS = { css: "[data-slot=canvas-comments-row]" };

/** The open thread. */
const THREAD = { role: "dialog", name: "Thread" };

/** The buttons that react to a box. */
const ADD_REACTION = { role: "button", name: "Add reaction" };

/** Say something about every box but the first, then select, point and zoom. */
export const canvasCommentRow = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentRow",
    parameters: {},
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        ...["Door", "Desk", "Lamp", "Sofa", "Ideas"].map((title, index) => ({
            call: "box.create" as const,
            as: "owner" as const,
            input: { sketch: "$booth.reference", title, x: 40 + 200 * index },
            bind: title.toLowerCase(),
        })),
        {
            call: "relationship.create",
            as: "owner",
            input: { object: "$booth.reference", role: Role.EDITOR, subject: "@ada" },
        },
        ...[
            { box: "desk", emoji: "🚀", as: "ada" as const },
            { box: "desk", emoji: "👍", as: "owner" as const },
            { box: "sofa", emoji: "🎉", as: "ada" as const },
            { box: "ideas", emoji: "👍", as: "ada" as const },
        ].map((given) => ({
            call: "reaction.create" as const,
            as: given.as,
            input: { parent: `$${given.box}.reference`, emoji: given.emoji },
        })),
        ...["lamp", "sofa", "ideas"].map((about) => ({
            call: "comment.create" as const,
            as: "owner" as const,
            input: {
                parent: "$booth.reference",
                body: [{ text: `Move the ${about}` }],
                selection: { kind: "objects", objects: [`$${about}.reference`] },
            },
        })),
        {
            call: "comment.create",
            as: "owner",
            input: {
                parent: "$booth.reference",
                body: [{ text: "Plant here" }],
                selection: { kind: "point", x: 500, y: 60 },
            },
            then: [{ count: MARKS, is: 5 }],
        },
        {
            pointerMove: { role: "button", name: "Zoom in" },
            then: [
                { count: MARKS, is: 5 },
                { count: ADD_REACTION, is: 0 },
            ],
        },
        {
            click: { text: "Door" },
            then: [
                { count: MARKS, is: 6 },
                { count: ADD_REACTION, is: 1 },
            ],
        },
        { click: { text: "Sofa" }, then: [{ count: MARKS, is: 5 }] },
        { pointerMove: { text: "Door" }, then: [{ count: MARKS, is: 6 }] },
        { click: { role: "button", name: "Zoom in" } },
        { click: { role: "button", name: "Zoom in" } },
        { press: "Escape" },
        ...Array.from({ length: 5 }, () => ({
            click: { role: "button", name: "Zoom out" } as const,
        })),
        {
            click: { role: "button", name: "Zoom out" },
            then: [{ count: { css: "[data-slot=canvas-comment-count]" }, is: 4 }],
        },
    ],
});

/** React to a box and comment on it from the buttons that show while it is pointed at. */
export const canvasCommentPointed = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentPointed",
    parameters: {},
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Door", x: 120 },
        },
        { pointerMove: { text: "Door" } },
        { click: ADD_REACTION },
        { fill: { role: "combobox", name: "Search emoji" }, value: "rocket" },
        { press: "Enter", then: [{ count: { css: "[data-slot=reaction]" }, is: 1 }] },
        { press: "Escape" },
        {
            pointerMove: { role: "button", name: "Zoom in" },
            then: [{ count: ADD_REACTION, is: 0 }],
        },
        { pointerMove: { text: "Door" } },
        { click: { role: "button", name: "Comment", within: MARKS } },
        { fill: FIELD, value: "Paint it" },
        {
            press: "Enter",
            then: [
                { count: MARKS, is: 1 },
                { count: { role: "button", name: "Comment: Paint it", within: MARKS }, is: 1 },
            ],
        },
    ],
});

/** Select a narrow box with a wide row, clear of the handle below it. */
export const canvasCommentWide = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentWide",
    parameters: {},
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Pin", x: 200 },
            bind: "pin",
        },
        ...["👍", "🚀", "🎉", "👀", "🔥", "🌱", "⭐"].map((emoji) => ({
            call: "reaction.create" as const,
            as: "owner" as const,
            input: { parent: "$pin.reference", emoji },
        })),
        { click: { text: "Pin" }, then: [{ count: MARKS, is: 1 }] },
    ],
});

/** Select a box by touch, the only one that offers the buttons there. */
export const canvasCommentTouch = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentTouch",
    parameters: {},
    globals: { device: "phone" },
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        ...["Desk", "Sofa"].map((title, index) => ({
            call: "box.create" as const,
            as: "owner" as const,
            input: { sketch: "$booth.reference", title, x: 40 + 170 * index },
            bind: title.toLowerCase(),
        })),
        ...["desk", "sofa"].flatMap((about) => [
            {
                call: "reaction.create" as const,
                as: "owner" as const,
                input: { parent: `$${about}.reference`, emoji: "👍" },
            },
            {
                call: "comment.create" as const,
                as: "owner" as const,
                input: {
                    parent: "$booth.reference",
                    body: [{ text: `Move the ${about}` }],
                    selection: { kind: "objects", objects: [`$${about}.reference`] },
                },
            },
        ]),
        { click: { text: "Desk" }, then: [{ count: MARKS, is: 2 }] },
    ],
});

/** Comment on two boxes, reply beside them, then resolve the thread. */
export const canvasCommentShapes = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentShapes",
    parameters: {},
    render: () => <FirstSketch />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Door", x: 120 },
        },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Desk", x: 320 },
        },
        { click: { text: "Door" } },
        { keyDown: "Shift" },
        { click: { text: "Desk" } },
        { keyUp: "Shift" },
        { press: "ControlOrMeta+Shift+m" },
        { fill: FIELD, value: "Swap these" },
        {
            press: "Enter",
            then: [{ count: { role: "button", name: "Comment: Swap these" }, is: 1 }],
        },
        { click: { role: "button", name: "Comment: Swap these" } },
        { fill: { role: "textbox", name: "Reply", within: THREAD }, value: "Done" },
        {
            press: "Enter",
            then: [
                {
                    texts: { css: "[role=dialog] [data-slot=activity-text]" },
                    is: ["Swap these", "Done"],
                },
                {
                    texts: { css: "[data-slot=activity-quote-object]" },
                    is: ["Door", "Desk"],
                },
            ],
        },
        {
            click: { role: "button", name: "Resolve", within: THREAD },
            then: [
                { count: THREAD, is: 0 },
                { count: { css: "[data-slot=canvas-comment]" }, is: 0 },
                { count: { text: "Thread resolved" }, is: 1 },
            ],
        },
    ],
});

/** Undo resolving a thread, which returns closed. */
export const canvasCommentUndo = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentUndo",
    from: canvasCommentShapes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Undo" },
            then: [
                { count: { role: "button", name: "Comment: Swap these" }, is: 1 },
                { count: THREAD, is: 0 },
            ],
        },
    ],
});

/** Unfold a resolved thread in the activity, then fold it. */
export const canvasCommentResolved = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentResolved",
    from: canvasCommentShapes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Swap these" },
            then: [
                { texts: { css: "[data-slot=activity-text]" }, is: ["Swap these", "Done"] },
                { texts: { css: "[data-slot=activity-quote-object]" }, is: ["Door", "Desk"] },
                { count: { role: "textbox", name: "Reply" }, is: 0 },
                { count: { role: "button", name: "Reopen" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Swap these" },
            then: [{ count: { css: "[data-slot=activity-text]" }, is: 0 }],
        },
    ],
});

/** Comment on two near points, whose marks stand in one row once zoomed out. */
export const canvasCommentPoints = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentPoints",
    parameters: {},
    render: () => <FirstSketch />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "comment.create",
            as: "owner",
            input: {
                parent: "$booth.reference",
                body: [
                    { text: "Plant here" },
                    { node: { type: "paragraph", value: null, depth: 0 } },
                    { text: "Beside the lamp" },
                ],
                selection: { kind: "point", x: 160, y: 200 },
            },
        },
        {
            call: "comment.create",
            as: "owner",
            input: {
                parent: "$booth.reference",
                body: [{ text: "Lamp here" }],
                selection: { kind: "point", x: 200, y: 200 },
            },
            bind: "lamp",
            then: [{ count: MARKS, is: 2 }],
        },
        { click: { role: "button", name: "Zoom out" } },
        { click: { role: "button", name: "Zoom out" } },
        {
            click: { role: "button", name: "Zoom out" },
            then: [{ count: MARKS, is: 1 }],
        },
        { click: { role: "button", name: "Zoom in" } },
        { click: { role: "button", name: "Zoom in" } },
        { click: { role: "button", name: "Zoom in" }, then: [{ count: MARKS, is: 2 }] },
        {
            click: { role: "button", name: "Comment: Lamp here" },
            then: [{ text: { css: "[role=dialog] [data-slot=activity-text]" }, is: "Lamp here" }],
        },

        // stay at the thread while its reply has words
        { fill: { role: "textbox", name: "Reply", within: THREAD }, value: "Which" },
        {
            click: { css: "[data-slot=canvas-viewport]" },
            then: [{ text: { role: "textbox", name: "Reply", within: THREAD }, is: "Which" }],
        },
        {
            click: { role: "button", name: "Comment: Plant here" },
            then: [{ text: { css: "[role=dialog] [data-slot=activity-text]" }, is: "Lamp here" }],
        },

        // stay at it once somebody resolves it, until the person closes it
        {
            call: "comment.resolve",
            as: "owner",
            input: { id: "$lamp.id" },
            then: [
                { text: { role: "textbox", name: "Reply", within: THREAD }, is: "Which" },
                { count: { role: "button", name: "Reopen", within: THREAD }, is: 1 },
                { count: { role: "button", name: "Comment: Lamp here" }, is: 0 },
            ],
        },
        { press: "Escape", then: [{ count: THREAD, is: 0 }] },
        {
            click: { role: "button", name: "Comment: Plant here" },
            then: [
                {
                    text: { css: "[role=dialog] [data-slot=activity-text]" },
                    is: "Plant hereBeside the lamp",
                },
            ],
        },
        { click: { css: "[data-slot=canvas-viewport]" }, then: [{ count: THREAD, is: 0 }] },
    ],
});

/** The card of the thread on the desk. */
const CARD = { role: "group", name: "Comment: Bigger?" };

/** Pull a bubble out into a card, move the card, and fold it again. */
export const canvasCommentCard = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentCard",
    parameters: {},
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Desk", x: 240 },
            bind: "desk",
        },
        {
            call: "comment.create",
            as: "owner",
            input: {
                parent: "$booth.reference",
                body: [{ text: "Bigger?" }],
                selection: { kind: "objects", objects: ["$desk.reference"] },
            },
            then: [{ count: { role: "button", name: "Comment: Bigger?" }, is: 1 }],
        },

        // pull it out
        { pointerMove: { role: "button", name: "Comment: Bigger?" } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=canvas-viewport]" }, position: { x: 860, y: 240 } },
        {
            pointerUp: {},
            then: [
                { count: CARD, is: 1 },
                { count: { css: "[data-slot=canvas-comment-card-arrow]" }, is: 1 },
                { count: { role: "button", name: "Comment: Bigger?" }, is: 0 },
                { count: THREAD, is: 0 },
            ],
        },

        // reply on the card, which opens no thread beside it
        {
            fill: { role: "textbox", name: "Reply", within: CARD },
            value: "Twice as wide",
            then: [{ count: THREAD, is: 0 }],
        },
        {
            press: "Enter",
            then: [{ count: { text: "Twice as wide", within: CARD }, is: 1 }],
        },

        // fold it
        {
            click: { role: "button", name: "Fold", within: CARD },
            then: [
                { count: CARD, is: 0 },
                { count: { role: "button", name: "Comment: Bigger?" }, is: 1 },
            ],
        },

        // take the fold back
        { press: "ControlOrMeta+z", then: [{ count: CARD, is: 1 }] },
    ],
});

/** Count the marks past the third once zoomed out, then zoom to every one. */
export const canvasCommentCount = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentCount",
    parameters: {},
    render: () => <FirstSketch isAlone />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        ...Array.from({ length: 50 }, (_, index) => ({
            call: "comment.create" as const,
            as: "owner" as const,
            input: {
                parent: "$booth.reference",
                body: [{ text: `Lamp ${String(index + 1)}` }],
                selection: {
                    kind: "point",
                    x: 160 + 40 * (index % 10),
                    y: 40 * Math.floor(index / 10),
                },
            },
        })),
        ...Array.from({ length: 8 }, () => ({
            click: { role: "button", name: "Zoom out" } as const,
        })),
        {
            click: { role: "button", name: "Show 32" },
            then: [
                { count: MARKS, is: 50 },
                { count: { css: "[data-slot=canvas-comment-count]" }, is: 0 },
            ],
        },
    ],
});

/** Pan with the field open, which stays beside its point with its words. */
export const canvasCommentPan = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentPan",
    parameters: {},
    render: () => <FirstSketch />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        {
            call: "box.create",
            as: "owner",
            input: { sketch: "$booth.reference", title: "Door", x: 120 },
        },
        { pointerMove: { text: "Door" } },
        { press: "ControlOrMeta+Shift+m" },
        { fill: FIELD, value: "Plant here" },
        {
            wheel: { deltaX: 40, deltaY: 60 },
            then: [
                { text: FIELD, is: "Plant here" },
                { style: "left", of: { css: "[data-slot=canvas-comments]" }, is: "260px" },
                { style: "top", of: { css: "[data-slot=canvas-comments]" }, is: "180px" },
            ],
        },

        // press outside with words, then drop them by Escape
        {
            click: { css: "[data-slot=canvas-viewport]" },
            then: [{ text: FIELD, is: "Plant here" }],
        },
        { press: "Escape", then: [{ count: { role: "dialog" }, is: 0 }] },
        {
            press: "ControlOrMeta+Shift+m",
            then: [{ count: { role: "dialog" }, is: 1 }],
        },
        {
            click: { css: "[data-slot=canvas-viewport]" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
});

/** Open no field on an archived sketch. */
export const canvasCommentArchived = defineScenario({
    of: sketches,
    interaction: viewInteraction,
    name: "commentArchived",
    parameters: {},
    render: () => <FirstSketch />,
    when: [
        { call: "sketch.create", as: "owner", input: { title: "Booth" }, bind: "booth" },
        { call: "sketch.archive", as: "owner", input: { id: "$booth.id" } },
        { pointerMove: { css: "[data-slot=canvas-viewport]" } },
        { press: "ControlOrMeta+Shift+m", then: [{ count: { role: "dialog" }, is: 0 }] },
    ],
});

/** Accept a drawing, whose boxes stay as they are. */
function emptySubmission(): Submission<void> {
    return new Submission(Promise.resolve(), Promise.resolve());
}

/** Render the first sketch's boxes with its comments, beside its activity unless alone. */
function FirstSketch(properties: { readonly isAlone?: boolean }): JSX.Element {
    // read the sketches and the boxes
    const client = useClient({ sketch, box, reaction });
    const rows = useQuery(() => client.sketch.findMany({ archived: "include" }));
    const boxes = useQuery(() =>
        client.box.findMany({
            orderBy: { x: "asc" },
            with: { reactions: { orderBy: { createdAt: "asc" } } },
        }),
    );
    const shapes = () =>
        boxes().map(({ id, title, x }) => ({
            id,
            parent: null,
            x,
            y: 120,
            rotation: 0,
            isLocked: false,
            style: STYLE,
            label: title,
            form:
                title === "Ideas"
                    ? { kind: "note" as const, width: 240, height: 160 }
                    : {
                          kind: "box" as const,
                          outline: "rectangle" as const,
                          radius: 8,
                          width: title === "Pin" ? 48 : 120,
                          height: 80,
                      },
        }));

    return (
        <Toaster>
            <Show when={rows()[0]}>
                {(row) => (
                    <div
                        style={{
                            display: "grid",
                            "grid-template":
                                properties.isAlone === true ? "100vh / 1fr" : "100vh / 1fr 20rem",
                        }}
                    >
                        {/* Canvas */}
                        <Canvas
                            shapes={shapes()}
                            name="Booth"
                            newId={() => "shape"}
                            onShapesChange={emptySubmission}
                        >
                            <CanvasViewport>
                                <CanvasShapes />
                                <CanvasSelection />
                            </CanvasViewport>
                            <CanvasComments
                                object={sketch}
                                row={row()}
                                shape={box}
                                reactions={boxes().flatMap(({ reactions }) => reactions)}
                            />
                            <CanvasFooter>
                                <CanvasZoom />
                            </CanvasFooter>
                        </Canvas>

                        {/* Activity */}
                        <div>
                            <Show when={properties.isAlone !== true}>
                                <ObjectActivity object={sketch} row={row()} />
                            </Show>
                        </div>
                    </div>
                )}
            </Show>
        </Toaster>
    );
}
