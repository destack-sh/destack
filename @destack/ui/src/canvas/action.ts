import { argument, select, t } from "@destack/locale";
import { defineAction, definePlaceKey, field, ImageAdjustment } from "@destack/object";
import { schema } from "@destack/schema";
import { DIRECTIONS } from "../action/action.ts";
import type { CanvasOutline, CanvasTool } from "./state.ts";
import { SwatchName } from "@destack/style";

/** A point in canvas or screen pixels. */
export const CanvasPoint = schema
    .object({
        /** The distance from the left. */
        x: schema.number(),
        /** The distance from the top. */
        y: schema.number(),
    })
    .readonly();
/** A point in canvas or screen pixels. */
export type CanvasPoint = schema.Infer<typeof CanvasPoint>;

/** The titles and icons of the tools a press on a canvas works with. */
export const TOOLS = {
    select: { title: t.context("option")`Select`, icon: "mouse-pointer-2" },
    hand: { title: t.context("option")`Hand`, icon: "hand" },
    box: { title: t.context("option")`Box`, icon: "square" },
    note: { title: t.context("option")`Note`, icon: "sticky-note" },
    text: { title: t.context("option")`Text`, icon: "type" },
    arrow: { title: t.context("option")`Arrow`, icon: "move-up-right" },
    line: { title: t.context("option")`Line`, icon: "slash" },
    pen: { title: t.context("option")`Pen`, icon: "pen-tool" },
    draw: { title: t.context("option")`Draw`, icon: "pencil" },
    highlighter: { title: t.context("option")`Highlighter`, icon: "highlighter" },
    eraser: { title: t.context("option")`Eraser`, icon: "eraser" },
    frame: { title: t.context("option")`Frame`, icon: "frame" },
    laser: { title: t.context("option")`Laser pointer`, icon: "wand" },
} as const satisfies Record<CanvasTool, { readonly title: unknown; readonly icon: string }>;

/** The titles and icons of the outlines a box draws. */
export const OUTLINES = {
    rectangle: { title: t.context("option")`Rectangle`, icon: "square" },
    ellipse: { title: t.context("option")`Ellipse`, icon: "circle" },
    diamond: { title: t.context("option")`Diamond`, icon: "diamond" },
    triangle: { title: t.context("option")`Triangle`, icon: "triangle" },
    hexagon: { title: t.context("option")`Hexagon`, icon: "hexagon" },
    star: { title: t.context("option")`Star`, icon: "star" },
    pentagon: { title: t.context("option")`Pentagon`, icon: "pentagon" },
    cloud: { title: t.context("option")`Cloud`, icon: "cloud" },
} as const satisfies Record<CanvasOutline, { readonly title: unknown; readonly icon: string }>;

/** Where a person's pointer rests on a canvas, which the others on its object see. */
export const pointer = definePlaceKey({ name: "pointer", schema: CanvasPoint, isShared: true });

/** The box of a canvas a person sees, which the others on its object follow. */
export const viewport = definePlaceKey({
    name: "viewport",
    schema: CanvasPoint.unwrap()
        .extend({
            /** The width. */
            width: schema.number().positive(),
            /** The height. */
            height: schema.number().positive(),
        })
        .readonly(),
    isShared: true,
});

/** A point the laser pointer was at. */
export const LaserPoint = CanvasPoint.unwrap()
    .extend({
        /** When it was there, in milliseconds that compare with the line's other points alone. */
        time: schema.number(),
        /** Whether a line starts here, apart from the one before. */
        isStart: schema.boolean(),
    })
    .readonly();
/** A point the laser pointer was at. */
export type LaserPoint = schema.Infer<typeof LaserPoint>;

/** The line a person's laser pointer leaves on a canvas, which the others on its object see. */
export const laser = definePlaceKey({
    name: "trail",
    schema: schema.array(LaserPoint),
    isShared: true,
});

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
        { keys: "p", input: { tool: "pen" } },
        { keys: "d", input: { tool: "draw" } },
        { keys: "shift+d", input: { tool: "highlighter" } },
        { keys: "e", input: { tool: "eraser" } },
        { keys: "f", input: { tool: "frame" } },
        { keys: "k", input: { tool: "laser" } },
    ],
    input: {
        tool: field.enum(TOOLS).labeled(t.context("label")`tool`),
        outline: field
            .enum(OUTLINES)
            .optional()
            .labeled(t.context("label")`outline`),
        size: field
            .string()
            .optional()
            .labeled(t.context("label")`size`),
    },
});

/** Keep a tool in hand after it draws, or go back to selecting. */
export const lockTool = defineAction({
    name: "canvas.lockTool",
    title: t.context("action")`Lock tool`,
    icon: "lock",
    category: t.context("title")`Canvas`,
    keybinding: "q",
});

/** Snap shapes to the grid, or to each other. */
export const snapToGrid = defineAction({
    name: "canvas.grid",
    title: t.context("action")`Snap to grid`,
    icon: "magnet",
    category: t.context("title")`Canvas`,
    keybinding: "mod+'",
});

/** Open the canvas at the area in view from now on. */
export const setStart = defineAction({
    name: "canvas.setStart",
    title: t.context("action")`Start at this view`,
    icon: "scan",
    category: t.context("title")`Canvas`,
});

/** Open the canvas with every shape in view again. */
export const clearStart = defineAction({
    name: "canvas.clearStart",
    title: t.context("action")`Start with everything`,
    icon: "undo",
    category: t.context("title")`Canvas`,
});

/** Color the lines, the texts and the fills of the selected shapes. */
export const styleColor = defineAction({
    name: "canvas.styleColor",
    title: t.context("action")`Color`,
    icon: "palette",
    category: t.context("title")`Canvas`,
    input: { color: field.enum(SwatchName.choices).labeled(t.context("label")`color`) },
});

/** Set how much of its color fills each selected shape. */
export const styleFill = defineAction({
    name: "canvas.styleFill",
    title: t.context("action")`Fill`,
    icon: "paint-bucket",
    category: t.context("title")`Canvas`,
    input: {
        fill: field
            .enum({
                none: { title: t.context("option")`None`, icon: "square" },
                semi: { title: t.context("option")`Semi`, icon: "blend" },
                solid: { title: t.context("option")`Solid`, icon: "paint-bucket" },
            })
            .labeled(t.context("label")`fill`),
    },
});

/** Set how thick the edges of the selected shapes are. */
export const styleStroke = defineAction({
    name: "canvas.styleStroke",
    title: t.context("action")`Thickness`,
    icon: "pencil",
    category: t.context("title")`Canvas`,
    input: {
        stroke: field
            .enum({
                small: { title: t.context("option")`Small`, icon: "circle-small" },
                medium: { title: t.context("option")`Medium`, icon: "circle" },
                large: { title: t.context("option")`Large`, icon: "circle-dot" },
            })
            .labeled(t.context("label")`thickness`),
    },
});

/** Set how the edges of the selected shapes are drawn. */
export const styleDash = defineAction({
    name: "canvas.styleDash",
    title: t.context("action")`Edge`,
    icon: "minus",
    category: t.context("title")`Canvas`,
    input: {
        dash: field
            .enum({
                solid: { title: t.context("option")`Solid`, icon: "minus" },
                dashed: { title: t.context("option")`Dashed`, icon: "ellipsis" },
                dotted: { title: t.context("option")`Dotted`, icon: "grip-horizontal" },
            })
            .labeled(t.context("label")`edge`),
    },
});

/** Set how large the texts of the selected shapes are. */
export const styleText = defineAction({
    name: "canvas.styleText",
    title: t.context("action")`Text size`,
    icon: "a-large-small",
    category: t.context("title")`Canvas`,
    input: {
        text: field
            .enum({
                small: { title: t.context("option")`Small` },
                medium: { title: t.context("option")`Medium` },
                large: { title: t.context("option")`Large` },
                huge: { title: t.context("option")`Huge` },
            })
            .labeled(t.context("label")`text size`),
    },
});

/** Set the face of the selected shapes' texts. */
export const styleFont = defineAction({
    name: "canvas.styleFont",
    title: t.context("action")`Font`,
    icon: "type",
    category: t.context("title")`Canvas`,
    input: {
        font: field
            .enum({
                sans: { title: t.context("option")`Sans` },
                serif: { title: t.context("option")`Serif` },
                mono: { title: t.context("option")`Mono` },
            })
            .labeled(t.context("label")`font`),
    },
});

/** Set the side the selected shapes' texts line up at. */
export const styleAlign = defineAction({
    name: "canvas.styleAlign",
    title: t.context("action")`Align text`,
    icon: "text-align-center",
    category: t.context("title")`Canvas`,
    input: {
        align: field
            .enum({
                start: { title: t.context("option")`Start`, icon: "text-align-start" },
                center: { title: t.context("option")`Center`, icon: "text-align-center" },
                end: { title: t.context("option")`End`, icon: "text-align-end" },
            })
            .labeled(t.context("label")`alignment`),
    },
});

/** Copy the look of the selected shape. */
export const copyLook = defineAction({
    name: "canvas.copyLook",
    title: t.context("action")`Copy style`,
    icon: "pipette",
    category: t.context("title")`Canvas`,
    keybinding: "mod+alt+c",
});

/** Give the selected shapes the look copied last. */
export const pasteLook = defineAction({
    name: "canvas.pasteLook",
    title: t.context("action")`Paste style`,
    icon: "paint-roller",
    category: t.context("title")`Canvas`,
    keybinding: "mod+alt+v",
});

/** Copy the selected shapes to the clipboard. */
export const copyShapes = defineAction({
    name: "canvas.copy",
    title: t.context("action")`Copy`,
    icon: "clipboard-copy",
    category: t.context("title")`Edit`,
});

/** Copy the selected shapes to the clipboard and remove them. */
export const cutShapes = defineAction({
    name: "canvas.cut",
    title: t.context("action")`Cut`,
    icon: "scissors",
    category: t.context("title")`Edit`,
});

/** Paste the shapes, text or images on the clipboard into the canvas. */
export const pasteShapes = defineAction({
    name: "canvas.paste",
    title: t.context("action")`Paste`,
    icon: "clipboard-paste",
    category: t.context("title")`Edit`,
});

/** Find shapes by their text. */
export const searchShapes = defineAction({
    name: "canvas.search",
    title: t.context("action")`Find on canvas`,
    icon: "search",
    category: t.context("title")`Canvas`,
    keybinding: "mod+f",
});

/** Embed an object in the middle of the view. */
export const embedObject = defineAction({
    name: "canvas.embed",
    title: t.context("action")`Add object`,
    icon: "app-window",
    category: t.context("title")`Canvas`,
    input: { object: field.reference().labeled(t.context("label")`object`) },
    keybinding: [{ keys: "shift+i", input: {} }],
});

/** Move the selected shapes a step in a direction. */
export const nudgeShapes = defineAction({
    name: "canvas.nudge",
    title: t.context("action")`Nudge`,
    icon: "move",
    summary: t.context("action")`${select(argument("direction"), {
        up: "Nudge up",
        down: "Nudge down",
        left: "Nudge left",
        other: "Nudge right",
    })}`,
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
    summary: t.context("action")`${select(argument("order"), {
        forward: "Move forward",
        backward: "Move backward",
        front: "Move to front",
        other: "Move to back",
    })}`,
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "]", input: { order: "forward" } },
        { keys: "[", input: { order: "backward" } },
        { keys: "mod+]", input: { order: "front" } },
        { keys: "mod+[", input: { order: "back" } },
    ],
    input: { order: ORDERS },
});

/** Comment on the selected shapes, else on a point. */
export const commentShapes = defineAction({
    name: "canvas.comment",
    title: t.context("action")`Comment`,
    icon: "message-square",
    category: t.context("title")`Canvas`,
    keybinding: "mod+shift+m",
    input: { point: CanvasPoint.exactOptional() },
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

/** The directions shapes mirror in. */
export const MIRRORS = field
    .enum({
        horizontal: { title: t.context("option")`Horizontally`, icon: "flip-horizontal" },
        vertical: { title: t.context("option")`Vertically`, icon: "flip-vertical" },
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
    summary: t.context("action")`${select(argument("alignment"), {
        left: "Align left",
        center: "Align center",
        right: "Align right",
        top: "Align top",
        middle: "Align middle",
        other: "Align bottom",
    })}`,
    icon: "align-start-vertical",
    category: t.context("title")`Canvas`,
    input: { alignment: ALIGNMENTS },
});

/** Spread the selected shapes out with equal gaps along an axis. */
export const distributeShapes = defineAction({
    name: "canvas.distribute",
    title: t.context("action")`Distribute`,
    summary: t.context("action")`${select(argument("axis"), {
        horizontal: "Distribute horizontally",
        other: "Distribute vertically",
    })}`,
    icon: "align-horizontal-distribute-center",
    category: t.context("title")`Canvas`,
    input: { axis: AXES },
});

/** Line the selected shapes up in rows with equal gaps. */
export const tidyShapes = defineAction({
    name: "canvas.tidy",
    title: t.context("action")`Tidy up`,
    icon: "layout-grid",
    category: t.context("title")`Canvas`,
});

/** Fill the selected shapes as they were filled last. */
export const fillShapes = defineAction({
    name: "canvas.fill",
    title: t.context("action")`Add fill`,
    icon: "paint-bucket",
    category: t.context("title")`Canvas`,
});

/** Take the fill of the selected shapes away. */
export const clearFill = defineAction({
    name: "canvas.clearFill",
    title: t.context("action")`Remove fill`,
    icon: "minus",
    category: t.context("title")`Canvas`,
});

/** Mirror the selected shapes across the middle of the box around them. */
export const flipShapes = defineAction({
    name: "canvas.flip",
    title: t.context("action")`Flip`,
    summary: t.context("action")`${select(argument("axis"), {
        horizontal: "Flip horizontally",
        other: "Flip vertically",
    })}`,
    icon: "flip-horizontal",
    category: t.context("title")`Canvas`,
    keybinding: [
        { keys: "shift+h", input: { axis: "horizontal" } },
        { keys: "shift+v", input: { axis: "vertical" } },
    ],
    input: { axis: MIRRORS },
});

/** Swap the width and height of the selected shapes. */
export const swapShapeSides = defineAction({
    name: "canvas.swapSides",
    title: t.context("action")`Swap width and height`,
    icon: "proportions",
    category: t.context("title")`Canvas`,
});

/** Resize the selected shapes to a width or a height, in canvas pixels. */
export const resizeShapes = defineAction({
    name: "canvas.resizeShapes",
    title: t.context("action")`Resize`,
    icon: "scaling",
    category: t.context("title")`Canvas`,
    input: {
        width: field
            .number()
            .labeled(t.context("label")`width`)
            .optional(),
        height: field
            .number()
            .labeled(t.context("label")`height`)
            .optional(),
    },
});

/** Round the corners of the selected shapes, in canvas pixels. */
export const roundCorners = defineAction({
    name: "canvas.roundCorners",
    title: t.context("action")`Corners`,
    icon: "square-round-corner",
    category: t.context("title")`Canvas`,
    input: {
        radius: field.number(schema.number().min(0)).labeled(t.context("label")`corner radius`),
    },
});

/** Light and color the selected pictures. */
export const adjustPictures = defineAction({
    name: "canvas.adjustPictures",
    title: t.context("action")`Adjust`,
    icon: "sliders-horizontal",
    category: t.context("title")`Canvas`,
    input: {
        exposure: field
            .number(ImageAdjustment.unwrap().shape.exposure)
            .labeled(t.context("label")`exposure`)
            .optional(),
        contrast: field
            .number(ImageAdjustment.unwrap().shape.contrast)
            .labeled(t.context("label")`contrast`)
            .optional(),
        saturation: field
            .number(ImageAdjustment.unwrap().shape.saturation)
            .labeled(t.context("label")`saturation`)
            .optional(),
    },
});

/** Crop the selected picture on the canvas, or finish. */
export const cropPicture = defineAction({
    name: "canvas.cropPicture",
    title: t.context("action")`Crop`,
    icon: "crop",
    category: t.context("title")`Canvas`,
});

/** Show the whole of the selected pictures again, at the size they are. */
export const uncropPictures = defineAction({
    name: "canvas.uncropPictures",
    title: t.context("action")`Remove crop`,
    icon: "fullscreen",
    category: t.context("title")`Canvas`,
});

/** Show the selected picture large. */
export const openPicture = defineAction({
    name: "canvas.openPicture",
    title: t.context("action")`Open`,
    icon: "expand",
    category: t.context("title")`Canvas`,
});

/** Embed another picture in place of the selected one. */
export const replacePicture = defineAction({
    name: "canvas.replacePicture",
    title: t.context("action")`Replace`,
    icon: "replace",
    category: t.context("title")`Canvas`,
});

/** Size the selected pictures by their own pixels. */
export const resetPictureSize = defineAction({
    name: "canvas.resetPictureSize",
    title: t.context("action")`Original size`,
    icon: "scaling",
    category: t.context("title")`Canvas`,
});

/** The formats a canvas exports to. */
export const FORMATS = field
    .enum({
        json: { title: t.context("option")`JSON`, icon: "braces" },
        png: { title: t.context("option")`PNG image`, icon: "image" },
        svg: { title: t.context("option")`SVG image`, icon: "pen-tool" },
    })
    .labeled(t.context("label")`format`);

/** Save the selected shapes as a file, or the whole canvas without any. */
export const exportShapes = defineAction({
    name: "canvas.export",
    title: t.context("action")`Export`,
    summary: t.context("action")`Export as ${argument("format")}`,
    icon: "download",
    category: t.context("title")`File`,
    input: {
        format: FORMATS,
        background: field
            .boolean({
                false: { title: t.context("option")`Without background`, icon: "square" },
                true: { title: t.context("option")`With background`, icon: "palette" },
            })
            .optional()
            .labeled(t.context("label")`background`),
    },
});

/** Copy a picture of the selected shapes, or of the whole canvas without any. */
export const copyImage = defineAction({
    name: "canvas.copyImage",
    title: t.context("action")`Copy as image`,
    icon: "image",
    category: t.context("title")`Canvas`,
    keybinding: "mod+shift+c",
});

/** Import a canvas's JSON or images into the canvas. */
export const importShapes = defineAction({
    name: "canvas.import",
    title: t.context("action")`Import`,
    icon: "upload",
    category: t.context("title")`File`,
});
