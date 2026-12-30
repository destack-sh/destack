import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { Submission } from "@destack/object/client";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectActivity } from "../object-activity/index.ts";
import { Toaster } from "../toast/index.ts";
import { Canvas, CanvasFooter, CanvasShapes, CanvasViewport, CanvasZoom } from "./canvas.tsx";
import { CanvasComments } from "./comment.tsx";
import type { CanvasStyle } from "./state.ts";

/** A sketch of boxes, which takes comments. */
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
        attachments: [comment.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" })],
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
            ],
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
                body: [{ text: "Plant here" }],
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
            then: [{ count: MARKS, is: 2 }],
        },
        { click: { role: "button", name: "Zoom out" } },
        { click: { role: "button", name: "Zoom out" } },
        {
            click: { role: "button", name: "Zoom out" },
            then: [{ count: MARKS, is: 1 }],
        },
        {
            click: { role: "button", name: "Comment: Lamp here" },
            then: [{ text: { css: "[role=dialog] [data-slot=activity-text]" }, is: "Lamp here" }],
        },
    ],
});

/** Accept a drawing, whose boxes stay as they are. */
function keep(): Submission<void> {
    return new Submission(Promise.resolve(), Promise.resolve());
}

/** Render the first sketch's boxes with its comments, beside its activity. */
function FirstSketch(): JSX.Element {
    // read the sketches and the boxes
    const client = useClient({ sketch, box });
    const rows = useQuery(() => client.sketch.findMany({}));
    const boxes = useQuery(() => client.box.findMany({ orderBy: { x: "asc" } }));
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
            form: {
                kind: "box" as const,
                outline: "rectangle" as const,
                radius: 8,
                width: 120,
                height: 80,
            },
        }));

    return (
        <Toaster>
            <Show when={rows()[0]}>
                {(row) => (
                    <div style={{ display: "grid", "grid-template": "100vh / 1fr 20rem" }}>
                        {/* Canvas */}
                        <Canvas
                            shapes={shapes()}
                            name="Booth"
                            newId={() => "shape"}
                            onShapesChange={keep}
                        >
                            <CanvasViewport>
                                <CanvasShapes />
                            </CanvasViewport>
                            <CanvasComments
                                object={sketch}
                                reference={sketch.reference(row().scope, row().id)}
                                contents={box}
                            />
                            <CanvasFooter>
                                <CanvasZoom />
                            </CanvasFooter>
                        </Canvas>

                        {/* Activity */}
                        <div>
                            <ObjectActivity object={sketch} row={row()} />
                        </div>
                    </div>
                )}
            </Show>
        </Toaster>
    );
}
