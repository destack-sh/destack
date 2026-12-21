import { argument, t } from "@destack/locale";
import { defineAction, definePlaceKey, field } from "@destack/object";
import { DIRECTIONS } from "../action/action.ts";
import { CanvasPoint, type CanvasTool } from "./state.ts";

/** The titles and icons of the tools a press on a canvas works with. */
export const TOOLS = {
    select: { title: t.context("option")`Select`, icon: "mouse-pointer-2" },
    hand: { title: t.context("option")`Hand`, icon: "hand" },
    box: { title: t.context("option")`Box`, icon: "square" },
    note: { title: t.context("option")`Note`, icon: "sticky-note" },
    text: { title: t.context("option")`Text`, icon: "type" },
    arrow: { title: t.context("option")`Arrow`, icon: "move-up-right" },
    line: { title: t.context("option")`Line`, icon: "slash" },
    draw: { title: t.context("option")`Draw`, icon: "pencil" },
    highlighter: { title: t.context("option")`Highlighter`, icon: "highlighter" },
    eraser: { title: t.context("option")`Eraser`, icon: "eraser" },
    frame: { title: t.context("option")`Frame`, icon: "frame" },
} as const satisfies Record<CanvasTool, { readonly title: unknown; readonly icon: string }>;

/** Where a person's pointer rests on a canvas, which the others on its object see. */
export const pointer = definePlaceKey({ name: "pointer", schema: CanvasPoint, isShared: true });

/** The steps a nudge moves shapes by: one pixel, or ten. */
export const STEPS = field
    .enum({
        small: { title: t.context("option")`Small` },
        large: { title: t.context("option")`Large` },
    })
    .labeled(t.context("label")`step`);

/** The places shapes move to in the order they draw in. */
export const ORDERS = field
    .enum({
        forward: { title: t.context("option")`Forward`, icon: "chevron-up" },
        backward: { title: t.context("option")`Backward`, icon: "chevron-down" },
        front: { title: t.context("option")`To front`, icon: "arrow-up-to-line" },
        back: { title: t.context("option")`To back`, icon: "arrow-down-to-line" },
    })
    .labeled(t.context("label")`order`);

/** Pick what a press on the canvas does. */
export const useTool = defineAction({
    name: "canvas.tool",
    title: t.context("action")`Use tool`,
    icon: "mouse-pointer",
    summary: t.context("action")`Use ${argument("tool")}`,
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "v", input: { tool: "select" } },
        { keys: "h", input: { tool: "hand" } },
        { keys: "r", input: { tool: "box" } },
        { keys: "n", input: { tool: "note" } },
        { keys: "t", input: { tool: "text" } },
        { keys: "a", input: { tool: "arrow" } },
        { keys: "l", input: { tool: "line" } },
        { keys: "d", input: { tool: "draw" } },
        { keys: "shift+d", input: { tool: "highlighter" } },
        { keys: "e", input: { tool: "eraser" } },
        { keys: "f", input: { tool: "frame" } },
    ],
    input: { tool: field.enum(TOOLS).labeled(t.context("label")`tool`) },
});

/** Move the selected shapes a step in a direction. */
export const nudgeShapes = defineAction({
    name: "canvas.nudge",
    title: t.context("action")`Nudge`,
    icon: "move",
    summary: t.context("action")`Nudge ${argument("direction")}`,
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "up", input: { direction: "up", step: "small" } },
        { keys: "down", input: { direction: "down", step: "small" } },
        { keys: "left", input: { direction: "left", step: "small" } },
        { keys: "right", input: { direction: "right", step: "small" } },
        { keys: "shift+up", input: { direction: "up", step: "large" } },
        { keys: "shift+down", input: { direction: "down", step: "large" } },
        { keys: "shift+left", input: { direction: "left", step: "large" } },
        { keys: "shift+right", input: { direction: "right", step: "large" } },
    ],
    input: { direction: DIRECTIONS, step: STEPS },
});

/** Move the selected shapes forward or back in the order they draw in. */
export const arrangeShapes = defineAction({
    name: "canvas.arrange",
    title: t.context("action")`Arrange`,
    icon: "layers",
    summary: t.context("action")`Move ${argument("order")}`,
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "]", input: { order: "forward" } },
        { keys: "[", input: { order: "backward" } },
        { keys: "mod+]", input: { order: "front" } },
        { keys: "mod+[", input: { order: "back" } },
    ],
    input: { order: ORDERS },
});

/** Write the selected shape's text. */
export const editShape = defineAction({
    name: "canvas.edit",
    title: t.context("action")`Edit text`,
    icon: "type",
    category: t.context("title")`Canvas`,
    keybinding: "enter",
});

/** The edges and middles shapes line up along. */
export const ALIGNMENTS = field
    .enum({
        left: { title: t.context("option")`Left`, icon: "align-start-vertical" },
        center: { title: t.context("option")`Center`, icon: "align-center-vertical" },
        right: { title: t.context("option")`Right`, icon: "align-end-vertical" },
        top: { title: t.context("option")`Top`, icon: "align-start-horizontal" },
        middle: { title: t.context("option")`Middle`, icon: "align-center-horizontal" },
        bottom: { title: t.context("option")`Bottom`, icon: "align-end-horizontal" },
    })
    .labeled(t.context("label")`alignment`);

/** The axes shapes spread out along. */
export const AXES = field
    .enum({
        horizontal: {
            title: t.context("option")`Horizontally`,
            icon: "align-horizontal-distribute-center",
        },
        vertical: {
            title: t.context("option")`Vertically`,
            icon: "align-vertical-distribute-center",
        },
    })
    .labeled(t.context("label")`axis`);

/** Gather the selected shapes into a group. */
export const groupShapes = defineAction({
    name: "canvas.group",
    title: t.context("action")`Group`,
    icon: "group",
    category: t.context("title")`Canvas`,
    keybinding: "mod+g",
});

/** Break the selected groups up into their shapes. */
export const ungroupShapes = defineAction({
    name: "canvas.ungroup",
    title: t.context("action")`Ungroup`,
    icon: "ungroup",
    category: t.context("title")`Canvas`,
    keybinding: "mod+shift+g",
});

/** Lock the selected shapes where they are, or unlock them once all are locked. */
export const lockShapes = defineAction({
    name: "canvas.lock",
    title: t.context("action")`Lock or unlock`,
    icon: "lock",
    category: t.context("title")`Canvas`,
    keybinding: "mod+shift+l",
});

/** Line the selected shapes up along an edge or middle of the box around them. */
export const alignShapes = defineAction({
    name: "canvas.align",
    title: t.context("action")`Align`,
    summary: t.context("action")`Align ${argument("alignment")}`,
    icon: "align-start-vertical",
    category: t.context("title")`Canvas`,
    input: { alignment: ALIGNMENTS },
});

/** Spread the selected shapes out with equal gaps along an axis. */
export const distributeShapes = defineAction({
    name: "canvas.distribute",
    title: t.context("action")`Distribute`,
    summary: t.context("action")`Distribute ${argument("axis")}`,
    icon: "align-horizontal-distribute-center",
    category: t.context("title")`Canvas`,
    input: { axis: AXES },
});

/** Mirror the selected shapes across the middle of the box around them. */
export const flipShapes = defineAction({
    name: "canvas.flip",
    title: t.context("action")`Flip`,
    summary: t.context("action")`Flip ${argument("axis")}`,
    icon: "flip-horizontal",
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "shift+h", input: { axis: "horizontal" } },
        { keys: "shift+v", input: { axis: "vertical" } },
    ],
    input: { axis: AXES },
});

/** The files a canvas exports to: its shapes as JSON, or a picture of what the person sees. */
export const FORMATS = field
    .enum({
        json: { title: t.context("option")`JSON`, icon: "braces" },
        png: { title: t.context("option")`PNG image`, icon: "image" },
    })
    .labeled(t.context("label")`format`);

/** Save the canvas as a file: its shapes as JSON, or a picture of the view. */
export const exportShapes = defineAction({
    name: "canvas.export",
    title: t.context("action")`Export`,
    summary: t.context("action")`Export as ${argument("format")}`,
    icon: "download",
    category: t.context("title")`File`,
    input: { format: FORMATS },
});

/** Draw the shapes of a canvas's JSON file, or embed image files, in the canvas. */
export const importShapes = defineAction({
    name: "canvas.import",
    title: t.context("action")`Import`,
    icon: "upload",
    category: t.context("title")`File`,
});
