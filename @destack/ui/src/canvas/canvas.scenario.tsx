import { present } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import {
    Canvas,
    CanvasSelection,
    CanvasShapes,
    CanvasStylePanel,
    CanvasMenu,
    CanvasToolbar,
    CanvasViewport,
    CanvasZoom,
} from "./canvas.tsx";
import type { CanvasShape, CanvasStyle } from "./state.ts";

/** The look of the plan's steps. */
const STEP: CanvasStyle = {
    color: "blue",
    fill: "semi",
    dash: "solid",
    stroke: "medium",
    text: "medium",
};

/** The look of the plan's arrows. */
const LINK: CanvasStyle = {
    color: "gray",
    fill: "none",
    dash: "solid",
    stroke: "medium",
    text: "medium",
};

/** A release plan: a frame of steps joined by arrows, a decision, a note and a sketch. */
export const PLAN: readonly CanvasShape[] = [
    {
        id: "frame",
        parent: null,
        x: 0,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: LINK,
        label: "Release 2026.12",
        form: { kind: "frame", width: 900, height: 420 },
    },
    {
        id: "title",
        parent: null,
        x: 0,
        y: -120,
        rotation: 0,
        isLocked: false,
        style: { ...LINK, color: "gray" },
        label: "How a release ships",
        form: { kind: "text", width: 420 },
    },
    {
        id: "draft",
        parent: "frame",
        x: 48,
        y: 72,
        rotation: 0,
        isLocked: false,
        style: STEP,
        label: "Draft the changes",
        form: { kind: "box", width: 180, height: 96, outline: "rectangle" },
    },
    {
        id: "review",
        parent: "frame",
        x: 340,
        y: 60,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "purple" },
        label: "Reviewed?",
        form: { kind: "box", width: 180, height: 120, outline: "diamond" },
    },
    {
        id: "ship",
        parent: "frame",
        x: 640,
        y: 72,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "green", fill: "solid" },
        label: "Ship to everyone",
        form: { kind: "box", width: 200, height: 96, outline: "rectangle" },
    },
    {
        id: "fix",
        parent: "frame",
        x: 340,
        y: 280,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "orange", dash: "dashed" },
        label: "Fix what review found",
        form: { kind: "box", width: 180, height: 88, outline: "ellipse" },
    },
    {
        id: "draft-review",
        parent: "frame",
        x: 0,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: LINK,
        label: "",
        form: {
            kind: "arrow",
            start: { kind: "bound", shape: "draft", anchor: { x: 0.5, y: 0.5 } },
            end: { kind: "bound", shape: "review", anchor: { x: 0.5, y: 0.5 } },
            bend: 0,
            route: "arc",
            startHead: "none",
            endHead: "arrow",
        },
    },
    {
        id: "review-ship",
        parent: "frame",
        x: 0,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: LINK,
        label: "yes",
        form: {
            kind: "arrow",
            start: { kind: "bound", shape: "review", anchor: { x: 0.5, y: 0.5 } },
            end: { kind: "bound", shape: "ship", anchor: { x: 0.5, y: 0.5 } },
            bend: 0,
            route: "arc",
            startHead: "none",
            endHead: "arrow",
        },
    },
    {
        id: "review-fix",
        parent: "frame",
        x: 0,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: LINK,
        label: "no",
        form: {
            kind: "arrow",
            start: { kind: "bound", shape: "review", anchor: { x: 0.5, y: 0.5 } },
            end: { kind: "bound", shape: "fix", anchor: { x: 0.5, y: 0.5 } },
            bend: 0,
            route: "arc",
            startHead: "none",
            endHead: "arrow",
        },
    },
    {
        id: "fix-draft",
        parent: "frame",
        x: 0,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: { ...LINK, dash: "dashed" },
        label: "",
        form: {
            kind: "arrow",
            start: { kind: "bound", shape: "fix", anchor: { x: 0.5, y: 0.5 } },
            end: { kind: "bound", shape: "draft", anchor: { x: 0.5, y: 0.5 } },
            bend: 0,
            route: "elbow",
            startHead: "none",
            endHead: "triangle",
        },
    },
    {
        id: "note",
        parent: null,
        x: 960,
        y: -40,
        rotation: 0,
        isLocked: false,
        style: { ...LINK, color: "yellow" },
        label: "Ask design for the new hero image before we ship",
        form: { kind: "note", width: 200, height: 200 },
    },
    {
        id: "sketch",
        parent: null,
        x: 960,
        y: 220,
        rotation: 0,
        isLocked: false,
        style: { ...LINK, color: "red", stroke: "large" },
        label: "",
        form: {
            kind: "stroke",
            points: [0, 0, 0.5, 30, 18, 0.5, 70, 22, 0.5, 120, 8, 0.5, 170, 26, 0.5, 200, 10, 0.5],
            isClosed: false,
            pen: "ink",
        },
    },
];

/** Hold the plan's shapes in the page, created, changed and deleted as a person draws. */
function Plan(properties: { readonly children?: JSX.Element }): JSX.Element {
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>(PLAN);
    let count = 0;

    return (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => {
                // number the shape
                count += 1;

                return `shape-${String(count)}`;
            }}
            onShapesChange={(change) => {
                // keep the change at once
                setShapes((all) => {
                    // add and update the shapes
                    const updated = new Map(change.updated.map((shape) => [shape.id, shape]));
                    let next = [...all, ...change.added].map(
                        (each) => updated.get(each.id) ?? each,
                    );

                    // take each moved shape out, and put it back after its sibling, first for none
                    for (const { id, after } of change.moves) {
                        const moved = present(
                            next.find((each) => each.id === id),
                            `shape '${id}'`,
                        );
                        const rest = next.filter((each) => each.id !== id);
                        const index =
                            after === null ? 0 : rest.findIndex((each) => each.id === after) + 1;
                        next = rest.toSpliced(index, 0, moved);
                    }

                    // remove the shapes and the shapes inside them
                    const removed = new Set(change.removed);

                    return next.filter(
                        (each) =>
                            !removed.has(each.id) &&
                            (each.parent === null || !removed.has(each.parent)),
                    );
                });

                return Promise.resolve();
            }}
        >
            <CanvasViewport>
                <CanvasShapes />
                <CanvasSelection />
            </CanvasViewport>
            <CanvasMenu />
            <CanvasToolbar />
            <CanvasStylePanel />
            <CanvasZoom />
            {properties.children}
        </Canvas>
    );
}

/** A release plan drawn on a canvas, every tool at hand. */
export const canvasPlan = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "plan",
    layout: "fullscreen",
    render: () => <Plan />,
    then: [
        { count: { text: "Reviewed?" }, is: 1 },
        { count: { role: "toolbar", name: "Tools" }, is: 1 },
    ],
});

/** The canvas's plane, where the pointer draws. */
const PLANE = { css: "[data-slot=canvas-viewport]" };

/** The editor of a shape's text. */
const EDITOR = { css: "[data-slot=canvas-viewport] textarea" };

/** Draw a box and name it, pin a note beside it, and join the two with an arrow. */
export const canvasDraw = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "draw",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // drag out a box below the plan and name it
        { focus: PLANE },
        { press: "r" },
        { pointerMove: PLANE, position: { x: 120, y: 690 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 320, y: 760 } },
        { pointerUp: {} },
        { press: "Enter" },
        { fill: EDITOR, value: "Write the release notes" },
        { press: "Escape", then: [{ count: { text: "Write the release notes" }, is: 1 }] },

        // pin a note to its right, which opens for writing
        { press: "n" },
        { click: PLANE, position: { x: 640, y: 700 } },
        { fill: EDITOR, value: "Notes go out with the release" },
        { press: "Escape", then: [{ count: { text: "Notes go out with the release" }, is: 1 }] },

        // join the box to the note
        { press: "a" },
        { pointerMove: PLANE, position: { x: 220, y: 725 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 640, y: 700 } },
        { pointerUp: {}, then: [{ count: { css: "[data-shape=shape-3]" }, is: 1 }] },
    ],
});

/** Write a long note, which grows to its text as it is written. */
export const canvasGrow = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "grow",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { focus: PLANE },
        { press: "n" },
        { click: PLANE, position: { x: 1040, y: 470 } },
        {
            fill: EDITOR,
            value: "Release checklist\nWrite the notes\nTag the build\nTell support\nPost the update\nWatch the errors for a day\nThank everyone who helped",
        },
        {
            press: "Escape",
            then: [
                {
                    count: {
                        text: "Release checklist Write the notes Tag the build Tell support Post the update Watch the errors for a day Thank everyone who helped",
                    },
                    is: 1,
                },
            ],
        },
    ],
});

/** Copy the decision with its key, bring the copy forward and nudge it, then leave it. */
export const canvasDuplicate = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "duplicate",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { click: { text: "Reviewed?" } },
        { press: "ControlOrMeta+d", then: [{ count: { text: "Reviewed?" }, is: 2 }] },
        { press: "]" },
        { press: "ArrowRight", then: [{ count: { css: "[data-handle]" }, is: 9 }] },
        { press: "Escape", then: [{ count: { css: "[data-handle]" }, is: 0 }] },
    ],
});
