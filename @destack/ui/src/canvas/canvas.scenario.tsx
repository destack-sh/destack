import { Submission } from "@destack/object/client";
import { present } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, Show, untrack } from "@destack/view";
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
import { type CanvasShape, type CanvasStyle, useCanvas } from "./state.ts";
import { CanvasSvg } from "./svg.ts";

/** The look of the plan's steps. */
const STEP: CanvasStyle = {
    color: "blue",
    background: "blue",
    fill: "semi",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    opacity: 1,
};

/** The look of the plan's arrows. */
const LINK: CanvasStyle = {
    color: "gray",
    background: "gray",
    fill: "none",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    opacity: 1,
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
        style: { ...LINK, color: "gray", background: "gray", align: "start" },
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
        form: { kind: "box", width: 180, height: 96, outline: "rectangle", radius: 8 },
    },
    {
        id: "review",
        parent: "frame",
        x: 340,
        y: 60,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "purple", background: "purple" },
        label: "Reviewed?",
        form: { kind: "box", width: 180, height: 120, outline: "diamond", radius: 8 },
    },
    {
        id: "ship",
        parent: "frame",
        x: 640,
        y: 72,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "green", background: "green", fill: "solid" },
        label: "Ship to everyone",
        form: { kind: "box", width: 200, height: 96, outline: "rectangle", radius: 8 },
    },
    {
        id: "fix",
        parent: "frame",
        x: 340,
        y: 280,
        rotation: 0,
        isLocked: false,
        style: { ...STEP, color: "orange", background: "orange", dash: "dashed" },
        label: "Fix what review found",
        form: { kind: "box", width: 180, height: 88, outline: "ellipse", radius: 8 },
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
        style: { ...LINK, color: "yellow", background: "yellow", align: "start" },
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
        style: { ...LINK, color: "red", background: "red", stroke: "large" },
        label: "",
        form: {
            kind: "stroke",
            points: [0, 0, 0.5, 30, 18, 0.5, 70, 22, 0.5, 120, 8, 0.5, 170, 26, 0.5, 200, 10, 0.5],
            isClosed: false,
            pen: "ink",
        },
    },
];

/** Render shapes the page keeps, created, changed and deleted as a person draws. */
function Plan(properties: {
    /** The shapes it starts with, the plan's by default. */
    readonly shapes?: readonly CanvasShape[];
    /** What the canvas shows besides its own parts. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const [shapes, setShapes] = createSignal(untrack(() => properties.shapes ?? PLAN));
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

                return new Submission(Promise.resolve(), Promise.resolve());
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

/** A box smaller than one of its handles' rows. */
const SMALL: CanvasShape = {
    id: "small",
    parent: null,
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: false,
    style: STEP,
    label: "Go",
    form: { kind: "box", width: 24, height: 16, outline: "rectangle", radius: 0 },
};

/** The same box far to the right, which keeps the view from zooming in on the first. */
const FAR: CanvasShape = { ...SMALL, id: "far", x: 900, label: "Stop" };

/** Select a small box, whose handles all show, and write its text by a double click on one. */
export const canvasSmall = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "small",
    layout: "fullscreen",
    render: () => <Plan shapes={[SMALL, FAR]} />,
    when: [
        {
            click: { css: "[data-shape=small]" },
            then: [
                { count: { css: "[data-handle=top-left]" }, is: 1 },
                { count: { css: "[data-handle=top]" }, is: 1 },
                { count: { css: "[data-handle=bottom-right]" }, is: 1 },
            ],
        },
        {
            click: { css: "[data-handle=top-left]" },
            clickCount: 2,
            then: [{ count: EDITOR, is: 1 }],
        },
        { fill: EDITOR, value: "Yes" },
        {
            press: "Escape",
            then: [
                { count: { text: "Yes" }, is: 1 },
                { count: { css: "[data-shape]" }, is: 2 },
            ],
        },
    ],
});

/** Write three notes from the keyboard, across and down, then back into the first. */
export const canvasNotes = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "notes",
    layout: "fullscreen",
    render: () => <Plan shapes={[]} />,
    when: [
        { focus: PLANE },
        { press: "n" },
        { click: PLANE, position: { x: 420, y: 300 } },
        { fill: EDITOR, value: "Faster search" },
        { press: "Tab", then: [{ count: EDITOR, is: 1 }] },
        { fill: EDITOR, value: "Dark mode" },
        { press: "ControlOrMeta+Enter", then: [{ count: EDITOR, is: 1 }] },
        { fill: EDITOR, value: "Shared calendars" },
        { press: "ControlOrMeta+Shift+Enter", then: [{ value: EDITOR, is: "Dark mode" }] },
        {
            press: "Escape",
            then: [
                { count: { text: "Faster search" }, is: 1 },
                { count: { text: "Dark mode" }, is: 1 },
                { count: { text: "Shared calendars" }, is: 1 },
            ],
        },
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
        { press: "ArrowRight", then: [{ count: { css: "[data-handle]" }, is: 10 }] },
        { press: "Escape", then: [{ count: { css: "[data-handle]" }, is: 0 }] },
    ],
});

/** Rename the frame in place, go into a group a level per double click, and leave a text empty. */
export const canvasEnter = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "enter",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // rename the frame at its title
        {
            click: { text: "Release 2026.12" },
            clickCount: 2,
            then: [{ count: EDITOR, is: 1 }],
        },
        { fill: EDITOR, value: "Release 2027.01" },
        {
            press: "Enter",
            then: [
                { count: { text: "Release 2027.01" }, is: 1 },
                { count: EDITOR, is: 0 },
            ],
        },

        // group two steps
        { click: { text: "Draft the changes" } },
        { keyDown: "Shift" },
        { click: { text: "Reviewed?" } },
        { keyUp: "Shift" },
        { press: "ControlOrMeta+g" },
        { press: "Escape" },

        // select a step in the group, then write its text
        { click: { text: "Reviewed?" }, clickCount: 2, then: [{ count: EDITOR, is: 0 }] },
        { click: { text: "Reviewed?" }, clickCount: 2, then: [{ count: EDITOR, is: 1 }] },
        { press: "Escape" },

        // place a text and leave it empty
        { press: "t" },
        { click: PLANE, position: { x: 640, y: 700 }, then: [{ count: EDITOR, is: 1 }] },
        { press: "Escape", then: [{ count: { css: "[data-shape=shape-2]" }, is: 0 }] },
    ],
});

/** Drop a drag with Escape, take a shape out of the selection, and drag a box inside the frame. */
export const canvasDrag = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "drag",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // start a box and drop it
        { focus: PLANE },
        { press: "r" },
        { pointerMove: PLANE, position: { x: 120, y: 690 } },
        { pointerDown: {} },
        {
            pointerMove: PLANE,
            position: { x: 320, y: 760 },
            then: [{ count: { css: "[data-shape=draft-shape]" }, is: 1 }],
        },
        { press: "Escape", then: [{ count: { css: "[data-shape=draft-shape]" }, is: 0 }] },
        { pointerUp: {}, then: [{ count: { css: "[data-shape=shape-1]" }, is: 0 }] },
        { press: "v" },

        // delete one of two shapes, the other taken out of the selection
        { click: { text: "Draft the changes" } },
        { keyDown: "Shift" },
        { click: { text: "Reviewed?" } },
        { click: { text: "Reviewed?" } },
        { keyUp: "Shift" },
        {
            press: "Delete",
            then: [
                { count: { text: "Draft the changes" }, is: 0 },
                { count: { text: "Reviewed?" }, is: 1 },
            ],
        },

        // delete the step a box inside the frame touches
        { pointerMove: { text: "Fix what review found" }, position: { x: -60, y: 60 } },
        { pointerDown: {} },
        { pointerMove: { text: "Fix what review found" } },
        { pointerUp: {} },
        {
            press: "Delete",
            then: [
                { count: { text: "Fix what review found" }, is: 0 },
                { count: { text: "Release 2026.12" }, is: 1 },
                { count: { text: "Reviewed?" }, is: 1 },
            ],
        },
    ],
});

/** Draw an ellipse from the toolbar's outlines, copy it by a drag with Alt, and bend an arrow. */
export const canvasShape = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "shape",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // pick the ellipse, which the tool then draws
        { click: { role: "button", name: "Outline" } },
        { click: { role: "menuitemradio", name: "Ellipse" } },
        { pointerMove: PLANE, position: { x: 120, y: 690 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 240, y: 750 } },
        { pointerUp: {}, then: [{ count: { css: "[data-shape=shape-1]" }, is: 1 }] },

        // drag a copy off it
        { pointerMove: PLANE, position: { x: 180, y: 720 } },
        { keyDown: "Alt" },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 420, y: 720 } },
        { pointerUp: {} },
        {
            keyUp: "Alt",
            then: [
                { count: { css: "[data-shape=shape-1]" }, is: 1 },
                { count: { css: "[data-shape=shape-2]" }, is: 1 },
            ],
        },

        // bend the arrow between two steps by its middle
        { click: { text: "yes" }, then: [{ count: { css: "[data-handle=bend]" }, is: 1 }] },
        { pointerMove: { css: "[data-handle=bend]" } },
        { pointerDown: {} },
        { pointerMove: { text: "Reviewed?" }, position: { x: 170, y: -40 } },
        { pointerUp: {} },
    ],
});

/** Open the menu of the empty ground, select all by it, and copy and paste a step by it. */
export const canvasMenu = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "menu",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { click: { text: "Reviewed?" } },
        { press: "ControlOrMeta+c" },
        {
            click: PLANE,
            button: "secondary",
            position: { x: 640, y: 720 },
            then: [
                { count: { role: "menuitem", name: "Paste" }, is: 1 },
                { count: { role: "menuitem", name: "Zoom to fit" }, is: 1 },
            ],
        },
        {
            click: { role: "menuitem", name: "Paste" },
            then: [{ count: { text: "Reviewed?" }, is: 2 }],
        },
    ],
});

/** Offer the parts of a style each kind of shape draws. */
export const canvasStyle = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "style",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        {
            click: { text: "How a release ships" },
            then: [
                { count: { css: "[aria-label=Thickness]" }, is: 0 },
                { count: { css: "[aria-label='Text size']" }, is: 1 },
            ],
        },
        {
            click: { text: "Reviewed?" },
            then: [
                { count: { css: "[aria-label=Thickness]" }, is: 1 },
                { count: { css: "[aria-label='Text size']" }, is: 1 },
            ],
        },
    ],
});

/** Draw a closed path with the pen, move a point of it, add one and take it out again. */
export const canvasPen = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "pen",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // click two corners, drag a curve, and close at the start
        { focus: PLANE },
        { press: "p" },
        { click: PLANE, position: { x: 1010, y: 520 } },
        { click: PLANE, position: { x: 1210, y: 520 } },
        { pointerMove: PLANE, position: { x: 1210, y: 660 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 1150, y: 700 } },
        { pointerUp: {} },
        {
            click: PLANE,
            position: { x: 1010, y: 520 },
            then: [{ count: { css: "[data-shape=shape-1]" }, is: 1 }],
        },

        // edit its points
        { press: "Enter", then: [{ count: { css: "[data-handle^='node:']" }, is: 3 }] },
        { pointerMove: { css: "[data-handle='node:1:place']" } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 1180, y: 480 } },
        { pointerUp: {} },
        {
            click: PLANE,
            position: { x: 1095, y: 500 },
            then: [{ count: { css: "[data-handle$=':place']" }, is: 4 }],
        },
        { press: "Delete", then: [{ count: { css: "[data-handle$=':place']" }, is: 3 }] },
        { press: "Escape", then: [{ count: { css: "[data-handle^='node:']" }, is: 0 }] },
    ],
});

/** Draw freehand round to the start and fill it, then keep the box tool in hand for two boxes. */
export const canvasFill = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "fill",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // draw a loop
        { focus: PLANE },
        { press: "d" },
        { pointerMove: PLANE, position: { x: 1010, y: 520 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 1200, y: 540 } },
        { pointerMove: PLANE, position: { x: 1180, y: 680 } },
        { pointerMove: PLANE, position: { x: 1030, y: 660 } },
        { pointerMove: PLANE, position: { x: 1012, y: 524 } },
        { pointerUp: {} },
        { click: { role: "radio", name: "Solid" } },

        // keep the box tool for two boxes
        { focus: PLANE },
        { press: "q" },
        { press: "r" },
        { click: PLANE, position: { x: 160, y: 700 } },
        { click: PLANE, position: { x: 400, y: 700 } },
        { press: "Escape", then: [{ count: { css: "[data-shape=shape-3]" }, is: 1 }] },
    ],
});

/** Draw on from a step: another step by a click, an arrow by a drag, then copy its look. */
export const canvasGrowOn = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "growOn",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // draw a step below the first, which opens for writing
        { click: { text: "Ask design for the new hero image before we ship" } },
        {
            click: { css: "[data-handle='grow:bottom']" },
            then: [{ count: EDITOR, is: 1 }],
        },
        { fill: EDITOR, value: "Ask again on Friday" },
        { press: "Escape", then: [{ count: { text: "Ask again on Friday" }, is: 1 }] },

        // pull an arrow from it to the last step
        { pointerMove: { css: "[data-handle='grow:left']" } },
        { pointerDown: {} },
        { pointerMove: { text: "Ship to everyone" } },
        { pointerUp: {}, then: [{ count: { css: "[data-shape=shape-2]" }, is: 1 }] },

        // give a step the look of another
        { click: { text: "Ship to everyone" } },
        { press: "ControlOrMeta+Alt+c" },
        { click: { text: "Draft the changes" } },
        { press: "ControlOrMeta+Alt+v" },
    ],
});

/** Write the plan as an SVG document on request, shown as an image. */
function Picture(): JSX.Element {
    // write the plan from the canvas around it
    const canvas = useCanvas();
    const [source, setSource] = createSignal<string | undefined>(undefined);
    const write = (event: MouseEvent & { readonly currentTarget: HTMLElement }): void => {
        const view = present(
            event.currentTarget.closest<HTMLElement>("[data-slot=canvas]"),
            "the canvas",
        );
        const svg = new CanvasSvg(canvas, view).write(canvas.exportable());
        setSource(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    };

    return (
        <Show
            when={source()}
            fallback={
                <button
                    type="button"
                    style={{ position: "absolute", top: "20px", left: "80px" }}
                    onClick={write}
                >
                    Write SVG
                </button>
            }
        >
            {(address) => (
                <img
                    alt="Plan"
                    src={address()}
                    style={{ position: "absolute", top: "80px", left: "0", width: "55%" }}
                />
            )}
        </Show>
    );
}

/** Write the plan as an SVG image, which looks as the canvas does. */
export const canvasSvg = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "svg",
    layout: "fullscreen",
    render: () => (
        <Plan>
            <Picture />
        </Plan>
    ),
    when: [
        {
            click: { role: "button", name: "Write SVG" },
            then: [{ count: { role: "img", name: "Plan" }, is: 1 }],
        },
    ],
});
