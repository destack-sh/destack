import { CallError, ImageCrop } from "@destack/object";
import { Submission } from "@destack/object/client";
import { present } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { ObjectReference } from "@destack/sync";
import { createMemo, createSignal, type JSX, Show } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { AsyncBoundary } from "../boundary/index.ts";
import { ViewErrored } from "../view-state/index.ts";
import {
    Canvas,
    CanvasFooter,
    CanvasSelection,
    CanvasShapes,
    CanvasToolbar,
    CanvasViewport,
    CanvasZoom,
} from "./canvas.tsx";
import { canvasMenu, EDITOR, PLAN, Plan, PLANE } from "./canvas.scenario.tsx";
import { CanvasSearch } from "./search.tsx";
import { CanvasState, useCanvas } from "./state.ts";
import { CanvasForm, type CanvasShape } from "./shape.ts";
import { CanvasSvg } from "./svg.ts";

/** A flag of four colors, 64 by 32 pixels. */
const FLAG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAR0lEQVR42u3PMQ0AIBAEMISdCGbUIYeZGRFIwAPJb01qoO0kpTJ7qSYgICAgICAgICAg8B3I2KXuSikBAQEBAQEBAQEBgW8PV0+4pqKUujQAAAAASUVORK5CYII=";

/** Paste the copied step from the menu of the empty ground. */
export const canvasPaste = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "paste",
    from: canvasMenu,
    parameters: {},
    when: [
        {
            click: { role: "menuitem", name: "Paste" },
            then: [{ count: { text: "Reviewed?" }, is: 2 }],
        },
    ],
});

/** Draw a loop freehand and fill it, then keep the box tool in hand for two boxes. */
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

        // fill it
        { press: "v" },
        { click: PLANE, position: { x: 1105, y: 530 } },
        { click: { role: "button", name: "Fill" } },
        { click: { role: "menuitemradio", name: "Solid" } },

        // keep the box tool for two boxes
        { focus: PLANE },
        { press: "q" },
        { press: "r" },
        { click: PLANE, position: { x: 160, y: 700 } },
        { click: PLANE, position: { x: 400, y: 700 } },
        { press: "Escape", then: [{ count: { css: "[data-shape=shape-3]" }, is: 1 }] },
    ],
});

/** Press a tool's key while the shapes are on their way. */
export const canvasLoad = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "load",
    layout: "fullscreen",
    render: () => <ReadPlan shapes={() => new Promise(() => {})} />,
    when: [
        {
            press: "r",
            then: [
                { count: { css: "[data-slot=loader]" }, is: 1 },
                { count: { css: "[data-value=select][aria-checked=true]" }, is: 1 },
                { count: { css: "[data-slot=canvas-toolbar][inert]" }, is: 1 },
            ],
        },
    ],
});

/** Refuse the shapes of a canvas, which shows no canvas. */
export const canvasRefuse = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "refuse",
    layout: "fullscreen",
    render: () => (
        <AsyncBoundary fallback={null} failure={ViewErrored}>
            <ReadPlan
                shapes={() =>
                    Promise.reject(
                        new CallError("FORBIDDEN", {
                            reason: "FORBIDDEN",
                            domain: "http",
                            message: "permission denied",
                        }),
                    )
                }
            />
        </AsyncBoundary>
    ),
    then: [
        { count: PLANE, is: 0 },
        { count: { role: "alert" }, is: 1 },
    ],
});

/** A canvas without shapes. */
export const canvasEmpty = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "empty",
    layout: "fullscreen",
    render: () => <Plan shapes={[]} />,
    then: [{ count: { css: "[data-slot=loader]" }, is: 0 }],
});

/** Render a plan once its shapes are read. */
function ReadPlan(properties: {
    /** Read the shapes. */
    readonly shapes: () => Promise<readonly CanvasShape[]>;
}): JSX.Element {
    const shapes = createMemo(() => properties.shapes());

    return (
        <Canvas
            shapes={shapes()}
            name="Plan"
            newId={() => "shape"}
            onShapesChange={() => new Submission(Promise.resolve(), Promise.resolve())}
        >
            <CanvasViewport>
                <CanvasShapes />
                <CanvasSelection />
            </CanvasViewport>
            <CanvasFooter>
                <CanvasZoom />
                <CanvasToolbar />
            </CanvasFooter>
        </Canvas>
    );
}

/** Search the plan for a word two shapes have, step through them, and close the bar. */
export const canvasSearch = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "search",
    layout: "fullscreen",
    render: () => (
        <Plan>
            <CanvasSearch />
        </Plan>
    ),
    when: [
        { focus: PLANE },
        { press: "ControlOrMeta+f", then: [{ count: { role: "search" }, is: 1 }] },
        {
            fill: { css: "[data-slot=canvas-search] input" },
            value: "ship",
            then: [{ texts: { css: "[data-slot=canvas-search] [role=status]" }, is: ["1 of 3"] }],
        },
        {
            press: "Enter",
            then: [{ texts: { css: "[data-slot=canvas-search] [role=status]" }, is: ["2 of 3"] }],
        },
        {
            click: { role: "button", name: "Previous" },
            then: [{ texts: { css: "[data-slot=canvas-search] [role=status]" }, is: ["1 of 3"] }],
        },
        {
            click: { role: "button", name: "Close" },
            then: [{ count: { role: "search" }, is: 0 }],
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

/** Build a note of a width at a place across. */
function shapeOf(id: string, x: number, label: string, width: number): CanvasShape {
    const [first] = PLAN;

    return {
        ...present(first, "a shape of the plan"),
        id,
        parent: null,
        x,
        y: 0,
        rotation: 0,
        label,
        form: { kind: "note", width, height: 100 },
    };
}

/** Two notes in a group. */
const GROUPED: readonly CanvasShape[] = [
    { ...shapeOf("group", 0, "", 0), form: { kind: "group" } },
    { ...shapeOf("one", 0, "One", 100), parent: "group" },
    { ...shapeOf("two", 300, "Two", 100), parent: "group" },
];

/** Drag a corner of a group out through several moves, which scale what is in it once. */
export const canvasResizeGroup = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "resizeGroup",
    layout: "fullscreen",
    render: () => <Plan shapes={GROUPED} />,
    when: [
        { click: { text: "One" }, then: [{ count: { css: "[data-handle=bottom-right]" }, is: 1 }] },
        { pointerMove: { css: "[data-handle=bottom-right]" } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 700, y: 500 } },
        { pointerMove: PLANE, position: { x: 600, y: 560 } },
        { pointerMove: PLANE, position: { x: 800, y: 600 } },
        { pointerMove: PLANE, position: { x: 760, y: 640 } },
        {
            pointerUp: {},
            then: [
                { style: "width", of: { css: "[data-shape=one]" }, is: "80px" },
                { style: "width", of: { css: "[data-shape=two]" }, is: "80px" },
            ],
        },
    ],
});

/** Draw a line freehand and a dot, then point with the laser until its line faded. */
export const canvasInk = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "ink",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        // draw a line, thin at its end once the pen is up
        { focus: PLANE },
        { press: "d" },
        { pointerMove: PLANE, position: { x: 120, y: 690 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 200, y: 760 } },
        { pointerMove: PLANE, position: { x: 320, y: 700 } },
        { pointerUp: {}, then: [{ count: { css: "[data-stroke=shape-1]" }, is: 1 }] },

        // draw a dot
        { click: PLANE, position: { x: 400, y: 700 } },

        // point with the laser, which leaves nothing behind
        { press: "k", then: [{ count: { css: "[data-stroke=shape-2]" }, is: 1 }] },
        { pointerMove: PLANE, position: { x: 500, y: 690 } },
        { pointerDown: {} },
        {
            pointerMove: PLANE,
            position: { x: 640, y: 760 },
            then: [{ count: { css: "[data-slot=canvas-laser]" }, is: 1 }],
        },
        { pointerUp: {} },
        { wait: 1500, then: [{ count: { css: "[data-slot=canvas-laser]" }, is: 0 }] },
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

/** Erase what a fast pointer passes between two events. */
export const canvasErase = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "erase",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { focus: PLANE },
        { press: "e" },
        { pointerMove: PLANE, position: { x: 340, y: 200 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 340, y: 480 } },
        { pointerUp: {}, then: [{ count: { css: "[data-shape=draft-review]" }, is: 0 }] },
    ],
});

/** Draw a stroke to the edge without scrolling, a second beside it, then frame that one. */
export const canvasStrokes = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "strokes",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { focus: PLANE },
        { press: "d" },
        { pointerMove: PLANE, position: { x: 120, y: 690 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 220, y: 760 } },
        { wait: 100 },
        {
            pointerUp: {},
            then: [
                { count: { css: "[data-shape=shape-1]" }, is: 1 },
                {
                    style: "transform",
                    of: { css: "[data-slot=canvas-world]" },
                    is: "matrix(0.993103, 0, 0, 0.993103, 64, 251.034)",
                },
            ],
        },
        { pointerMove: PLANE, position: { x: 260, y: 690 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 360, y: 730 } },
        {
            pointerUp: {},
            then: [
                { count: { css: "[data-shape=shape-2]" }, is: 1 },
                { count: { css: "[data-handle]" }, is: 0 },
            ],
        },
        { press: "v", then: [{ count: { css: "[data-handle]" }, is: 0 }] },
        {
            click: PLANE,
            position: { x: 310, y: 710 },
            then: [{ count: { css: "[data-handle=top-left]" }, is: 1 }],
        },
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
        const svg = new CanvasSvg(canvas, view).write(canvas.exportable(), true);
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

/** Embeds of a flag of four colors: whole, mirrored, its right half, and turned with a crop. */
const FLAGS: readonly CanvasShape[] = [
    { crop: ImageCrop.whole, isMirrored: false, radius: 8, rotation: 0 },
    { crop: ImageCrop.whole, isMirrored: true, radius: 8, rotation: 0 },
    { crop: { x: 0.5, y: 0, width: 0.5, height: 1 }, isMirrored: false, radius: 80, rotation: 0 },
    {
        crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
        isMirrored: true,
        radius: 8,
        rotation: Math.PI / 8,
    },
].map(({ rotation, ...form }, index) => ({
    ...present(PLAN[0], "a shape of the plan"),
    id: `flag-${String(index)}`,
    parent: null,
    x: index * 200,
    y: 0,
    rotation,
    form: CanvasForm.parse({
        kind: "embed",
        width: 160,
        height: 80,
        object: ObjectReference.parse({
            packageId: "package-01996ab0-0000-7000-8000-000000000001",
            type: "file",
            scope: "space-01996ab0-0000-7000-8000-000000000320",
            id: "file-01996ab0-0000-7000-8000-000000000002",
        }),
        ...form,
    }),
}));

/** Show an SVG document of the embedded flags. */
function FlagPicture(): JSX.Element {
    // draw the flags on a canvas
    const [source, setSource] = createSignal<string | undefined>(undefined);
    const canvas = new CanvasState({
        shapes: FLAGS,
        images: new Map(
            FLAGS.map(({ id }) => [id, { width: 64, height: 32, source: FLAG }] as const),
        ),
        name: "Flags",
        newId: () => "flag",
        onShapesChange: () => new Submission(Promise.resolve(), Promise.resolve()),
    });

    // write it once the page can read colors
    const write = (view: HTMLElement): void => {
        const images = new Map(FLAGS.map(({ id }) => [id, FLAG] as const));
        const svg = new CanvasSvg(canvas, view, images).write(FLAGS, true);
        setSource(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    };

    return (
        <button type="button" onClick={(event) => write(event.currentTarget)}>
            <Show when={source()} fallback="Write SVG">
                {(address) => <img alt="Flags" src={address()} />}
            </Show>
        </button>
    );
}

/** Write embedded pictures into an SVG document, cut, mirrored and turned as on the canvas. */
export const canvasSvgPictures = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "svgPictures",
    render: () => <FlagPicture />,
    when: [
        {
            click: { role: "button", name: "Write SVG" },
            then: [{ count: { role: "img", name: "Flags" }, is: 1 }],
        },
    ],
});

/** The toolbar beside the selection. */
const SELECTED = { css: "[data-slot=canvas-selection-toolbar]" };

/** Color a step from its toolbar, which is away while the step moves, then select several. */
export const canvasToolbar = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "toolbar",
    layout: "fullscreen",
    render: () => <Plan />,
    when: [
        { click: { text: "Reviewed?" }, then: [{ count: SELECTED, is: 1 }] },
        { click: { role: "button", name: "Color", within: SELECTED } },
        {
            click: { role: "button", name: "Green" },
            then: [{ count: { role: "button", name: "Green", pressed: true }, is: 1 }],
        },
        { press: "Escape" },
        { pointerMove: { text: "Reviewed?" } },
        { pointerDown: {} },
        {
            pointerMove: PLANE,
            position: { x: 340, y: 480 },
            then: [{ count: SELECTED, is: 0 }],
        },
        { pointerUp: {}, then: [{ count: SELECTED, is: 1 }] },
        { click: { role: "button", name: "Fill", within: SELECTED } },
        { pointerMove: { role: "menuitemradio", name: "Solid" } },
        { click: { role: "menuitemradio", name: "Solid" } },
        { press: "ControlOrMeta+a", then: [{ count: SELECTED, is: 1 }] },
        { click: { role: "button", name: "More", within: SELECTED } },
        { press: "Escape" },
        {
            click: { role: "button", name: "Fill", within: SELECTED },
            then: [{ count: { css: "[data-slot=menu-choice]" }, is: 2 }],
        },
        { press: "Escape" },
        {
            click: { role: "button", name: "Group", within: SELECTED },
            then: [{ count: { role: "button", name: "Ungroup", within: SELECTED }, is: 1 }],
        },
    ],
});

/** Pick a tool from the canvas menu on a phone. */
export const canvasPhone = defineScenario({
    of: Canvas,
    interaction: viewInteraction,
    name: "phone",
    layout: "fullscreen",
    globals: { device: "phone" },
    render: () => <Plan />,
    then: [
        { count: { role: "radio", name: "Select" }, is: 1 },
        { count: { role: "radio", name: "Draw" }, is: 1 },
        { count: { role: "radio", name: "Note" }, is: 1 },
        { count: { role: "button", name: "Undo" }, is: 1 },
    ],
    when: [
        { click: { role: "button", name: "Canvas menu" } },
        {
            click: { role: "menuitemcheckbox", name: "Laser pointer" },
            then: [{ count: { role: "radio", name: "Laser pointer", checked: true }, is: 1 }],
        },
    ],
});
