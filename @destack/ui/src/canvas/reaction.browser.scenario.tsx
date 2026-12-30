import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, reaction, revision, tracked } from "@destack/object";
import { Submission } from "@destack/object/client";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, useClient, useQuery, useView } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectReactionButton } from "../reaction/index.ts";
import { Toaster } from "../toast/index.ts";
import {
    Canvas,
    CanvasFooter,
    CanvasSelection,
    CanvasShapes,
    CanvasViewport,
    CanvasZoom,
} from "./canvas.tsx";
import { CanvasReactions } from "./reaction.tsx";
import type { CanvasStyle } from "./state.ts";

/** A box in a space. */
const box = defineObject(
    {
        name: "box",
        plural: "boxes",
        title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
        scope: [principal.space],
        fields: {
            /** What it says. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
            /** The distance from the left. */
            x: field.number().labeled(t.context("label")`left`),
        },
        attachments: [reaction.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** A view of boxes, which renders them on one canvas. */
const boxes = defineView({
    name: "boxes",
    title: t.context("title")`Boxes`,
    objects: [box, reaction, revision],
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

/** A reaction on the canvas. */
const REACTION = { css: "[data-slot=canvas-reactions] [data-slot=reaction]" };

/** React to a box, then zoom out, which scales the reaction with the box. */
export const canvasReactBox = defineScenario({
    of: boxes,
    interaction: viewInteraction,
    name: "reactBox",
    parameters: {},
    render: () => <Boxes />,
    when: [
        { call: "box.create", as: "owner", input: { title: "Door", x: 120 } },
        { call: "box.create", as: "owner", input: { title: "Desk", x: 320 } },

        // react to one box
        { click: { text: "Door" } },
        { click: { role: "button", name: "Add reaction" } },
        { fill: { role: "combobox", name: "Search emoji" }, value: "rocket" },
        { press: "Enter", then: [{ count: REACTION, is: 1 }] },

        // select another box
        { click: { text: "Desk" }, then: [{ count: REACTION, is: 1 }] },

        // scale the reaction with the canvas
        { click: { role: "button", name: "Zoom out" }, then: [{ count: REACTION, is: 1 }] },
    ],
});

/** Accept a drawing, whose boxes stay as they are. */
function emptySubmission(): Submission<void> {
    return new Submission(Promise.resolve(), Promise.resolve());
}

/** Render the boxes with their reactions. */
function Boxes(): JSX.Element {
    // read the boxes with their reactions
    const view = useView();
    const client = useClient({ box, reaction });
    const rows = useQuery(() =>
        client.box.findMany({
            orderBy: { x: "asc" },
            with: { reactions: { orderBy: { createdAt: "asc" } } },
        }),
    );
    const reactions = () => rows().flatMap((row) => row.reactions);
    const shapes = () =>
        rows().map(({ id, title, x }) => ({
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
            <div style={{ display: "grid", "block-size": "100vh" }}>
                <Canvas
                    shapes={shapes()}
                    name="Booth"
                    newId={() => "shape"}
                    onShapesChange={emptySubmission}
                >
                    <CanvasViewport>
                        <CanvasShapes />
                        <CanvasSelection>
                            {(shape) => (
                                <ObjectReactionButton
                                    reference={box.reference(view().space, shape().id)}
                                    reactions={reactions().filter(
                                        ({ parent }) => parent.id === shape().id,
                                    )}
                                    isFirst
                                />
                            )}
                        </CanvasSelection>
                    </CanvasViewport>
                    <CanvasReactions reactions={reactions()} />
                    <CanvasFooter>
                        <CanvasZoom />
                    </CanvasFooter>
                </Canvas>
            </div>
        </Toaster>
    );
}
