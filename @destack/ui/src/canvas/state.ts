import { Opacity, SwatchName } from "@destack/style";
import { Search } from "@destack/db";
import { isSameList, JsonValue, present, schema } from "@destack/schema";
import {
    type Action,
    type ActionInputs,
    ImageAdjustment,
    ImageCrop,
    type ImageSize,
    type Preset,
    type ValuesOf,
} from "@destack/object";
import type { Submission } from "@destack/object/client";
import { ObjectReference } from "@destack/sync";
import { ObjectPath } from "@destack/view/declare";
import { placeItems } from "../action/place.ts";
import { Scroll } from "../position/index.ts";
import { Outline } from "./outline.ts";
import { Snap } from "./snap.ts";
import { CanvasPath } from "./path.ts";
import { type CanvasCrop, CanvasPicture, LEAST_SIDE } from "./picture.ts";
import {
    clearSelection,
    duplicateItems,
    removeItems,
    selectAll,
    zoomIn,
    zoomOut,
    zoomToFit,
    resetZoom,
    zoomToSelection,
} from "../action/action.ts";
import {
    adjustPictures,
    copyLook,
    lockTool,
    clearFill,
    fillShapes,
    pasteLook,
    snapToGrid,
    setStart,
    clearStart,
    tidyShapes,
    alignShapes,
    arrangeShapes,
    CanvasPoint,
    distributeShapes,
    editShape,
    flipShapes,
    cropPicture,
    resetPictureSize,
    resizeShapes,
    roundCorners,
    styleAlign,
    styleColor,
    styleDash,
    styleFill,
    styleFont,
    styleStroke,
    styleText,
    uncropPictures,
    swapShapeSides,
    groupShapes,
    type LaserPoint,
    lockShapes,
    nudgeShapes,
    ungroupShapes,
    useTool,
} from "./action.ts";
import {
    type Accessor,
    action,
    createContext,
    createEffect,
    createMemo,
    createOptimistic,
    createSignal,
    flush,
    handle,
    type QueryStatus,
    until,
    untrack,
    useContext,
} from "@destack/view";

/** The canvas pixels of an embedded object's card, as wide as a note and one chip high. */
export const EMBED_CARD = { width: 240, height: 56 };

/** The corner radius of a new embed in canvas pixels, as a card's. */
const EMBED_RADIUS = 8;

/** The breaks between lines of text. */
const LINES = /\s*\n\s*/u;

/** The least zoom, a tenth, where a wall of diagrams fits one screen. */
const LEAST_ZOOM = 0.1;

/** The most zoom, eight times, where a person places the ends of a small arrow. */
const MOST_ZOOM = 8;

/** The step of the zoom buttons and keys, a quarter more or less each press. */
const ZOOM_STEP = 1.25;

/** The canvas pixels an arrow stops short of a shape it points at. */
const ARROW_GAP = 8;

/** The halvings that cut a bent arrow at an outline, to a millionth of its curve. */
const CUT_STEPS = 20;

/** The screen pixels from its line within which a bent arrow snaps straight, as shapes snap. */
const STRAIGHT_DISTANCE = 6;

/** A label's text in canvas pixels: the body's 16, one size down, two up, each about half again. */
export const TEXT_SIZES = { small: 12, medium: 16, large: 24, huge: 36 } as const;

/** The line height of labels, a ratio of their text size that reads well in short lines. */
export const TEXT_LINE = 1.4;

/** The canvas pixels one letter takes on average at the medium text size. */
const LETTER_WIDTH = 8.5;

/** The screen pixels around the shapes a fit leaves free. */
const FIT_MARGIN = 64;

/** The screen pixels within which a path or a stroke closes at its start, a fingertip's width. */
export const CLOSE_DISTANCE = 12;

/** The screen pixels within which two presses of a double click land. */
const REPEAT_DISTANCE = 4;

/** The canvas pixels of each edge thickness. */
export const STROKES = { small: 1.5, medium: 2.5, large: 4 } as const;

/** The runs of each kind of edge, in shares of its thickness: a dash and the gap after it. */
export const DASHES = {
    solid: [],
    dashed: [3, 2.5],
    dotted: [0.004, 2.5],
} as const satisfies Record<CanvasStyle["dash"], readonly number[]>;

/** The percent of its swatch's fill a highlight shows beneath every shape, to read as a marker. */
export const HIGHLIGHT_UNDER = 80;

/** The canvas pixels of a step of the grid on a canvas without a backdrop. */
const GRID = 24;

/** The screen pixels from a shape's side to the handle that draws another shape beside it. */
export const GROW_OFFSET = 24;

/** The tools that draw one stroke after another. */
const STROKE_TOOLS: ReadonlySet<CanvasTool> = new Set(["draw", "highlighter"]);

/** The pixels between a shape and the comments and reactions below it, clear of its handles. */
export const ROW_OFFSET = 12;

/** The height of the comments and reactions below a shape in pixels, a small avatar's. */
export const ROW_HEIGHT = 24;

/** The pixels between a shape and the handle below it, which clears the row between them. */
export const GROW_OFFSET_BELOW = ROW_OFFSET + ROW_HEIGHT + GROW_OFFSET;

/** The canvas pixels between a shape and one drawn beside it, with an arrow or as a note. */
const GROW_GAPS = { arrow: 96, note: 24 } as const;

/** The most of a view's side a fit leaves free, a tenth, for views as small as a card. */
const FIT_SHARE = 0.1;

/** The rounding of a new box's corners in canvas pixels, soft at any size it starts with. */
const CORNER_RADIUS = 8;

/** What has a look of its own for new ones: notes, highlights, and every other shape. */
type CanvasLook = "note" | "highlight" | "shape";

/** The yellow of new notes and highlights, as paper notes and markers come. */
const YELLOW: Partial<CanvasStyle> = { color: "yellow", background: "yellow" };

/** The size a click gives each kind of new shape, in canvas pixels. */
const SIZES = {
    box: { width: 160, height: 96 },
    note: { width: 200, height: 200 },
    text: { width: 240, height: TEXT_SIZES.medium * TEXT_LINE },
    frame: { width: 480, height: 320 },
} as const;

/** The size of a note dragged from what it is about, three lines that grow with the text. */
const NOTE_SIZE = { width: 200, height: 72 } as const;

/** The bend of a dragged note's arrow, as a share of its length. */
const NOTE_BEND = 0.15;

/** The values a frame's size sets. */
const FrameValues = schema.object({
    form: schema.object({
        kind: schema.literal("frame"),
        width: schema.number(),
        height: schema.number(),
    }),
});

/** The screen pixels a nudge moves the selection: one, or ten for a large step. */
const NUDGES = { small: 1, large: 10 } as const;

/** The canvas pixels a copy lands from its original, a third of the grid's step. */
const COPY_OFFSET = 8;

/** The canvas pixels between embeds placed together, one step of the grid. */
const EMBED_GAP = 24;

/** The screen pixels within which a moved edge or middle snaps to another shape's. */
const SNAP_DISTANCE = 8;

/** The screen pixels within which a snapped line meets another shape's, half a pixel. */
const GUIDE_DISTANCE = 0.5;

/** The turn a held Shift rounds rotations and lines to, a twelfth of a half turn. */
const ANGLE_STEP = Math.PI / 12;

/** The kinds a person turns: those drawn in a box of their own, or by their points. */
const ROTATABLE_KINDS: ReadonlySet<CanvasForm["kind"]> = new Set([
    "box",
    "note",
    "text",
    "embed",
    "stroke",
    "path",
]);

/** The kinds drawn in a box of their own size, which a person resizes rather than scales. */
const SIZED_KINDS: ReadonlySet<CanvasForm["kind"]> = new Set([
    "box",
    "note",
    "frame",
    "embed",
    "text",
]);

/** The indent of a canvas's exported JSON. */
const JSON_INDENT = 2;

/** The attribute of the copied markup that has the shapes, which every clipboard keeps. */
const CLIP_ATTRIBUTE = "data-canvas";

/** The middle of a shape's box, where arrows bind unless a person asks for a place. */
const MIDDLE: CanvasPoint = { x: 0.5, y: 0.5 };

/** The look of new shapes until a person picks another. */
const FIRST_STYLE: CanvasStyle = {
    color: "foreground",
    background: "foreground",
    fill: "none",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    verticalAlign: "middle",
    opacity: 1,
};

export { CanvasPoint };

/** A box in canvas or screen pixels. */
export interface CanvasBox extends CanvasPoint {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** How a shape is drawn, the same across its kinds. */
export const CanvasStyle = schema
    .object({
        /** The swatch of its line and its text. */
        color: SwatchName,
        /** The swatch it is filled in. */
        background: SwatchName,
        /** How much of its background fills it. */
        fill: schema.enum(["none", "semi", "solid"]),
        /** How its edge is drawn. */
        dash: schema.enum(["solid", "dashed", "dotted"]),
        /** How thick its edge is. */
        stroke: schema.enum(["small", "medium", "large"]),
        /** How large its text is. */
        text: schema.enum(["small", "medium", "large", "huge"]),
        /** The face its text is set in. */
        font: schema.enum(["sans", "serif", "mono"]),
        /** The side its text lines up at. */
        align: schema.enum(["start", "center", "end"]),
        /** Where its text stands between top and bottom. */
        verticalAlign: schema.enum(["top", "middle", "bottom"]),
        /** How much of what is under it it covers. */
        opacity: Opacity,
    })
    .readonly();
/** How a shape is drawn. */
export type CanvasStyle = schema.Infer<typeof CanvasStyle>;

/** What lies behind the shapes of a canvas. */
export const CanvasBackdrop = schema
    .object({
        /** The swatch whose tint covers it. */
        color: SwatchName,
        /** What repeats over it, a step of the grid apart. */
        pattern: schema.enum(["none", "dots", "lines"]),
        /** The canvas pixels of a step of the grid, which shapes snap to when asked. */
        grid: schema.number().positive(),
    })
    .readonly();
/** What lies behind the shapes of a canvas. */
export type CanvasBackdrop = schema.Infer<typeof CanvasBackdrop>;

/** Where an arrow ends: at a point from the arrow's origin, or on a shape at a share of its box. */
export const CanvasEnd = schema.discriminatedUnion("kind", [
    schema.object({ kind: schema.literal("free"), point: CanvasPoint }).readonly(),
    schema
        .object({ kind: schema.literal("bound"), shape: schema.string(), anchor: CanvasPoint })
        .readonly(),
]);
/** Where an arrow ends. */
export type CanvasEnd = schema.Infer<typeof CanvasEnd>;

/** The outlines a box draws. */
export const CanvasOutline = schema.enum([
    "rectangle",
    "ellipse",
    "diamond",
    "triangle",
    "hexagon",
    "star",
    "pentagon",
    "cloud",
]);
/** The outline a box draws. */
export type CanvasOutline = schema.Infer<typeof CanvasOutline>;

/** How an arrow runs between its ends: one curve, or straight lines turning at right angles. */
export const CanvasRoute = schema.enum(["arc", "elbow"]);
/** How an arrow runs between its ends. */
export type CanvasRoute = schema.Infer<typeof CanvasRoute>;

/** What an arrow draws at one of its ends. */
export const CanvasHead = schema.enum(["none", "arrow", "triangle", "dot", "bar"]);
/** What an arrow draws at one of its ends. */
export type CanvasHead = schema.Infer<typeof CanvasHead>;

/** The pen a freehand stroke draws with: ink, or a wide translucent highlighter. */
export const CanvasPen = schema.enum(["ink", "highlighter"]);
/** The pen a freehand stroke draws with: ink, or a wide translucent highlighter. */
export type CanvasPen = schema.Infer<typeof CanvasPen>;

/** A line a snap shows: on an axis at a position, from one end to the other, in canvas pixels. */
export interface CanvasGuide {
    /** The axis the line marks a position on: "x" for an upright line, "y" for a level one. */
    readonly axis: "x" | "y";
    /** The position on the axis. */
    readonly at: number;
    /** Where the line starts on the other axis. */
    readonly from: number;
    /** Where the line ends on the other axis. */
    readonly to: number;
}

/** How a snap moves a box, and the lines it meets once moved. */
export interface CanvasSnap {
    /** The shift that snaps the box, zero on an axis without a line nearby. */
    readonly by: CanvasPoint;
    /** The lines the snapped box meets. */
    readonly guides: readonly CanvasGuide[];
}

/** An arrow's path on the canvas: its ends, the middle its label sits on, an elbow's corners. */
export interface CanvasLine {
    /** Where it leaves its start. */
    readonly start: CanvasPoint;
    /** Where its label sits, halfway along. */
    readonly middle: CanvasPoint;
    /** Where it meets its end. */
    readonly end: CanvasPoint;
    /** Where an elbow turns, in order from the start, empty for a curve. */
    readonly corners: readonly CanvasPoint[];
}

/** A shape's kind, and what that kind draws. */
export const CanvasForm = schema.discriminatedUnion("kind", [
    schema
        .object({
            kind: schema.literal("box"),
            width: schema.number(),
            height: schema.number(),
            outline: CanvasOutline,
            radius: schema.number().min(0),
        })
        .readonly(),
    schema
        .object({ kind: schema.literal("note"), width: schema.number(), height: schema.number() })
        .readonly(),
    schema.object({ kind: schema.literal("text"), width: schema.number() }).readonly(),
    schema
        .object({
            kind: schema.literal("arrow"),
            start: CanvasEnd,
            end: CanvasEnd,
            bend: schema.number(),
            route: CanvasRoute,
            startHead: CanvasHead,
            endHead: CanvasHead,
        })
        .readonly(),
    schema
        .object({
            kind: schema.literal("stroke"),
            points: schema.array(schema.number()).readonly(),
            isClosed: schema.boolean(),
            pen: CanvasPen,
        })
        .readonly(),
    schema
        .object({
            kind: schema.literal("path"),
            nodes: schema.array(schema.number()).readonly(),
            isClosed: schema.boolean(),
        })
        .readonly(),
    schema
        .object({ kind: schema.literal("frame"), width: schema.number(), height: schema.number() })
        .readonly(),
    schema
        .object({
            kind: schema.literal("embed"),
            width: schema.number(),
            height: schema.number(),
            object: ObjectReference,
            radius: schema.number().min(0).default(EMBED_RADIUS),
            crop: ImageCrop.default(ImageCrop.whole),
            isMirrored: schema.boolean().default(false),
            exposure: ImageAdjustment.unwrap().shape.exposure.default(
                ImageAdjustment.none.exposure,
            ),
            contrast: ImageAdjustment.unwrap().shape.contrast.default(
                ImageAdjustment.none.contrast,
            ),
            saturation: ImageAdjustment.unwrap().shape.saturation.default(
                ImageAdjustment.none.saturation,
            ),
        })
        .readonly(),
    schema.object({ kind: schema.literal("group") }).readonly(),
]);
/** A shape's kind, and what that kind draws. */
export type CanvasForm = schema.Infer<typeof CanvasForm>;

/** An object to embed and the size it shows at, as an embed's form gives them. */
export type CanvasEmbed = Pick<
    Extract<CanvasForm, { readonly kind: "embed" }>,
    "object" | "width" | "height"
>;

/** One thing drawn on a canvas, in its parent's coordinates or the canvas's. */
export const CanvasShape = schema
    .object({
        /** The shape's identifier. */
        id: schema.string(),
        /** The frame or group it sits in, null at the top. */
        parent: schema.string().nullable(),
        /** Its left edge from its parent's. */
        x: schema.number(),
        /** Its top edge from its parent's. */
        y: schema.number(),
        /** Its turn around its center, in radians. */
        rotation: schema.number(),
        /** Whether edits leave it where it is. */
        isLocked: schema.boolean(),
        /** How it is drawn. */
        style: CanvasStyle,
        /** Its text as plain lines. */
        label: schema.string(),
        /** Its kind, and what that kind draws. */
        form: CanvasForm,
    })
    .readonly();
/** One thing drawn on a canvas. */
export type CanvasShape = schema.Infer<typeof CanvasShape>;

/** Shapes on the clipboard: the copied ones at the top, and the shapes inside them. */
export const CanvasClip = schema.object({
    /** The shapes, parents before the shapes inside them. */
    shapes: schema.array(CanvasShape).readonly(),
});
/** Shapes on the clipboard, or in a canvas's exported file. */
export type CanvasClip = schema.Infer<typeof CanvasClip>;

/** A shape a person draws, before it has an identifier. */
export type CanvasDraft = Omit<CanvasShape, "id">;

/** A shape drawn after a sibling, first among its siblings for null. */
export interface CanvasMove {
    /** The shape. */
    readonly id: string;
    /** The sibling it draws after, null for the first. */
    readonly after: string | null;
}

/** An edit of a shape: its identifier, and the value of each field it changes. */
export type CanvasEdit = Pick<CanvasShape, "id"> & Partial<CanvasShape>;

/** The fields of a shape an edit changes. */
const EDIT_FIELDS = CanvasShape.unwrap().omit({ id: true }).keyof().options;

/** The verbs of canvas edits. */
export const CanvasEdit = {
    /** Read the edit that turns one state of a shape into another. */
    between(from: CanvasShape, to: CanvasShape): CanvasEdit {
        // take each field that differs
        const edit: { -readonly [Field in keyof CanvasShape]?: CanvasShape[Field] } = {};
        const take = <Field extends keyof CanvasShape>(
            into: { [Key in Field]?: CanvasShape[Key] },
            field: Field,
        ): void => {
            if (!JsonValue.equals(from[field], to[field])) {
                into[field] = to[field];
            }
        };
        EDIT_FIELDS.forEach((field) => take(edit, field));

        return { ...edit, id: to.id };
    },
};

/** The sides of a shape, in order around it. */
export const SIDES = ["top", "right", "bottom", "left"] as const;

/** A side of a shape. */
export type CanvasSide = (typeof SIDES)[number];

/** The path a person draws with the pen, before it is a shape. */
export interface CanvasSketch {
    /** Where the shape starts, in its parent's coordinates. */
    readonly start: CanvasPoint & { readonly parent: string | null };
    /** The canvas point the path's points count from. */
    readonly from: CanvasPoint;
    /** The points so far. */
    readonly path: CanvasPath;
}

/** A shape as a person edits it. */
interface CanvasPreview {
    /** The shape the edit started from, undefined for one not on the canvas yet. */
    readonly from: CanvasShape | undefined;
    /** The shape as edited so far. */
    readonly shape: CanvasShape;
}

/** A write of one shape to a canvas's owner, which the canvas shows until the owner does. */
type CanvasWrite =
    | { readonly kind: "add"; readonly shape: CanvasShape }
    | { readonly kind: "update"; readonly edit: CanvasEdit }
    | { readonly kind: "remove" };

/** One gesture's writes to a canvas's shapes, which their owner applies as one. */
export interface CanvasChange {
    /** The shapes drawn, parents before the shapes inside them and arrows last. */
    readonly added: readonly CanvasShape[];
    /** The edits of shapes. */
    readonly updated: readonly CanvasEdit[];
    /** The shapes removed, each with the shapes inside it. */
    readonly removed: readonly string[];
    /** The shapes that draw after another sibling. */
    readonly moves: readonly CanvasMove[];
}

/** The verbs of canvas changes. */
export const CanvasChange = {
    /** Read a change of some parts, the others empty. */
    of(parts: Partial<CanvasChange>): CanvasChange {
        return { added: [], updated: [], removed: [], moves: [], ...parts };
    },

    /** Read shapes after a change, back to front. */
    apply(change: CanvasChange, shapes: readonly CanvasShape[]): readonly CanvasShape[] {
        // add and update the shapes
        const updated = new Map(change.updated.map((edit) => [edit.id, edit]));
        let next = [...shapes, ...change.added].map((shape) => ({
            ...shape,
            ...updated.get(shape.id),
        }));

        // take each moved shape out, and put it back after its sibling, first for none
        for (const { id, after } of change.moves) {
            const moved = present(
                next.find((shape) => shape.id === id),
                `shape '${id}'`,
            );
            const rest = next.filter((shape) => shape.id !== id);
            const index = after === null ? 0 : rest.findIndex((shape) => shape.id === after) + 1;
            next = rest.toSpliced(index, 0, moved);
        }

        // remove the shapes and the shapes inside them
        const parents = new Map(next.map(({ id, parent }) => [id, parent]));
        const removed = new Set(change.removed);
        const isRemoved = (id: string | null): boolean =>
            id !== null && (removed.has(id) || isRemoved(parents.get(id) ?? null));

        return next.filter(({ id }) => !isRemoved(id));
    },

    /** Report whether shapes have a change: what it set as it set it, without what it removed. */
    isIn(change: CanvasChange, shapes: readonly CanvasShape[]): boolean {
        const { added, updated, removed } = change;
        const byId = new Map(shapes.map((shape) => [shape.id, shape]));

        return (
            [...added, ...updated].every((edit) => {
                const shape = byId.get(edit.id);

                return (
                    removed.includes(edit.id) ||
                    (shape !== undefined && JsonValue.equals({ ...shape, ...edit }, shape))
                );
            }) && removed.every((id) => !byId.has(id))
        );
    },
};

/** The parts of a style each kind of shape draws. */
export const CANVAS_STYLES: Readonly<Record<CanvasForm["kind"], ReadonlySet<keyof CanvasStyle>>> = {
    box: new Set([
        "color",
        "background",
        "fill",
        "dash",
        "stroke",
        "text",
        "font",
        "align",
        "verticalAlign",
        "opacity",
    ]),
    note: new Set(["color", "fill", "text", "font", "align", "verticalAlign", "opacity"]),
    text: new Set(["color", "text", "font", "align", "opacity"]),
    arrow: new Set(["color", "dash", "stroke", "text", "font", "opacity"]),
    stroke: new Set(["color", "background", "fill", "stroke", "opacity"]),
    path: new Set(["color", "background", "fill", "dash", "stroke", "opacity"]),
    frame: new Set(),
    embed: new Set(),
    group: new Set(),
};

/** What a press on the canvas does, in the toolbar's order. */
export const CANVAS_TOOLS = [
    "select",
    "hand",
    "box",
    "note",
    "text",
    "arrow",
    "line",
    "pen",
    "draw",
    "highlighter",
    "eraser",
    "frame",
    "laser",
] as const;

/** The kind of shape each drawing tool makes. */
const TOOL_KINDS: Readonly<Partial<Record<CanvasTool, CanvasForm["kind"]>>> = {
    box: "box",
    note: "note",
    text: "text",
    arrow: "arrow",
    line: "arrow",
    pen: "path",
    draw: "stroke",
    highlighter: "stroke",
    frame: "frame",
};

/** The tools that only look around a canvas, the ones it offers while read only. */
const VIEW_TOOLS: ReadonlySet<CanvasTool> = new Set(["select", "hand", "laser"]);

/** What a press on the canvas does. */
export type CanvasTool = (typeof CANVAS_TOOLS)[number];

/** Where the canvas stands on screen: its origin's screen point and its zoom. */
export interface CanvasCamera extends CanvasPoint {
    /** The screen pixels of one canvas pixel. */
    readonly zoom: number;
}

/** The side or corner of a box a handle moves. */
export type CanvasHandle =
    | "top"
    | "top-right"
    | "right"
    | "bottom-right"
    | "bottom"
    | "bottom-left"
    | "left"
    | "top-left";

/** Read which look a tool draws in. */
function lookOf(tool: CanvasTool): CanvasLook {
    return tool === "note" ? "note" : tool === "highlighter" ? "highlight" : "shape";
}

/** Read which look a form has. */
function lookOfForm(form: CanvasForm): CanvasLook {
    const isHighlight = form.kind === "stroke" && form.pen === "highlighter";

    return form.kind === "note" ? "note" : isHighlight ? "highlight" : "shape";
}

/** The shapes of a canvas, and what it tells their owner. */
export interface CanvasOptions {
    /** The shapes, back to front, which may still be on their way. */
    readonly shapes: readonly CanvasShape[];
    /** Whether those are all of its shapes, as the query of them says, complete by default. */
    readonly status?: QueryStatus | undefined;
    /** The name its exported files take, such as its title. */
    readonly name: string;
    /** Create the identifier of a new shape. */
    readonly newId: () => string;
    /** Submit one gesture's change as one write, the canvas read only without it. */
    readonly onShapesChange?: ((change: CanvasChange) => Submission<unknown>) | undefined;
    /** Tell the owner the shapes a person selects, as they change. */
    readonly onShapeSelect?: (identifiers: readonly string[]) => void;
    /** The shapes the owner selects, such as by an outline beside the canvas, none for its own. */
    readonly selected?: readonly string[] | undefined;
    /** The images among the embedded objects by shape, each once it loaded. */
    readonly images?: ReadonlyMap<string, ImageSize & { readonly source: string }> | undefined;
    /** The sizes a new frame takes by name, none to offer no sizes. */
    readonly frameSizes?: Preset | undefined;
    /** What lies behind the shapes, null for what the page shows there, dots by default. */
    readonly backdrop?: CanvasBackdrop | null | undefined;
    /** The tools it offers, every tool by default. */
    readonly tools?: readonly CanvasTool[] | undefined;
    /** Whether the camera stays, each canvas pixel on its screen pixel. */
    readonly isFixed?: boolean | undefined;
    /** The area it opens at, every shape by default. */
    readonly start?: CanvasBox | undefined;
    /** Submit the area it opens at, null for every shape, the area fixed without it. */
    readonly onStartChange?: ((start: CanvasBox | null) => void) | undefined;
}

/** Report whether a form has the look of a picture, which a canvas of an earlier kit lacks. */
export function isPictureForm(
    form: CanvasForm,
): form is Extract<CanvasForm, { readonly kind: "embed" }> {
    return form.kind === "embed" && "crop" in form;
}

/** Report whether a form has corners to round. */
function isCorneredForm(
    form: CanvasForm,
): form is Extract<CanvasForm, { readonly radius: number }> {
    return (
        isPictureForm(form) ||
        (form.kind === "box" && form.outline !== "ellipse" && form.outline !== "cloud")
    );
}

/** Report whether a shape has a width and height of its own, which swap. */
function isSwappable(shape: CanvasShape): shape is CanvasShape & {
    readonly form: Extract<CanvasForm, { readonly width: number; readonly height: number }>;
} {
    const { form } = shape;

    return "width" in form && "height" in form;
}

/** The shapes of a canvas as a person sees and edits them, with the camera and the tool. */
export class CanvasState {
    /** The options. */
    readonly options: CanvasOptions;
    /** The shapes as they stand, a person's edits in flight over the owner's. */
    readonly shapes: Accessor<readonly CanvasShape[]>;
    /** Whether the owner's shapes are still on their way, which leaves the canvas inert. */
    readonly isLoading: Accessor<boolean>;
    /** The shapes by identifier. */
    readonly byId: Accessor<ReadonlyMap<string, CanvasShape>>;
    /** The shapes in each parent, null for the top. */
    readonly children: Accessor<ReadonlyMap<string | null, readonly CanvasShape[]>>;
    /** Where the canvas stands on screen. */
    readonly camera: Accessor<CanvasCamera>;
    /** What a press does. */
    readonly tool: Accessor<CanvasTool>;
    /** The outline a new box draws. */
    readonly outline: Accessor<CanvasOutline>;
    /** The name of the size a new frame takes, none for the default. */
    readonly frameSize: Accessor<string | undefined>;
    /** The selected shapes' identifiers, without the shapes that are gone. */
    readonly selection: Accessor<readonly string[]>;
    /** The shape whose text a person edits. */
    readonly editing: Accessor<string | undefined>;
    /** Whether a person drags on the canvas, past a hand's tremor. */
    readonly isDragging: Accessor<boolean>;
    /** Set whether a person drags. */
    readonly #setDragging: (isDragging: boolean) => void;
    /** Whether every shape renders, those far from the view too, as while a picture is drawn. */
    readonly isWhole: Accessor<boolean>;
    /** Set whether every shape renders. */
    readonly #setWhole: (isWhole: boolean) => void;
    /** The box a person drags out to select, in canvas pixels. */
    readonly marquee: Accessor<CanvasBox | undefined>;
    /** The values of each part of the look: of the selected shapes, else of the next one. */
    readonly looks: Accessor<Readonly<Record<keyof CanvasStyle, readonly JsonValue[]>>>;
    /** The look new shapes take. */
    readonly style: Accessor<CanvasStyle>;
    /** The size of the viewport in screen pixels. */
    readonly view: Accessor<CanvasBox>;
    /** The lines the shapes a person moves snap to. */
    readonly guides: Accessor<readonly CanvasGuide[]>;
    /** The shapes the eraser passed over, which its release removes. */
    readonly erasing: Accessor<readonly string[]>;
    /** The shapes a person edits in flight, which the next commit settles. */
    readonly #previews = new Map<string, CanvasPreview>();
    /** Show the shapes in flight. */
    readonly #showPreviews: (previews: ReadonlyMap<string, CanvasPreview>) => void;
    /** The owner's shapes with the writes to it, by identifier. */
    readonly #stored: Accessor<ReadonlyMap<string, CanvasShape>>;
    /** Notify the owner of a change, shown until the owner shows it. */
    readonly #notify: (change: CanvasChange) => Promise<void>;
    /** The identifier of the person whose view the camera follows, null for none. */
    readonly following: Accessor<string | null>;
    /** Set the person the camera follows. */
    readonly #setFollowing: (person: string | null) => void;
    /** What the camera fits: the shapes as they arrive, then each size of the view, or nothing. */
    #fitting: "shapes" | "sizes" | "none" = "shapes";
    /** Set the camera. */
    readonly #setCamera: (camera: CanvasCamera) => void;
    /** Set the tool. */
    readonly #setTool: (tool: CanvasTool) => void;
    /** Pick the outline a new box draws. */
    readonly #setOutline: (outline: CanvasOutline) => void;
    /** Pick the size a new frame takes. */
    readonly #setFrameSize: (size: string | undefined) => void;
    /** The path the pen draws, none between paths. */
    readonly sketch: Accessor<CanvasSketch | undefined>;
    /** Where the pointer rests on the canvas, none away from it. */
    readonly pointer: Accessor<CanvasPoint | null>;
    /** Set where the pointer rests. */
    readonly #setPointer: (at: CanvasPoint | null) => void;
    /** The shape the pointer rests on or on what stands below it, none elsewhere. */
    readonly pointed: Accessor<string | undefined>;
    /** Set the shape the pointer rests on. */
    readonly #setPointed: (id: string | undefined) => void;
    /** The picked point of the path under edit, by its place in the path. */
    readonly node: Accessor<number | undefined>;
    /** Whether a tool stays active after it draws a shape. */
    readonly isToolLocked: Accessor<boolean>;
    /** The points the laser pointer was at a moment ago. */
    readonly trail: Accessor<readonly LaserPoint[]>;
    /** Replace the points of the laser pointer. */
    readonly #setTrail: (trail: readonly LaserPoint[]) => void;
    /** Whether shapes snap to the grid instead of to each other. */
    readonly isGridOn: Accessor<boolean>;
    /** Snap to the grid, or to other shapes. */
    readonly #setGridOn: (isGridOn: boolean) => void;
    /** The look a person copied, none before. */
    #look: CanvasStyle | undefined;
    /** The fill a person took away last, which filling gives back. */
    #fill: CanvasStyle["fill"] = "semi";
    /** Replace the path the pen draws. */
    readonly #setSketch: (sketch: CanvasSketch | undefined) => void;
    /** Pick a point of the path under edit. */
    readonly #setNode: (index: number | undefined) => void;
    /** Set whether a tool stays active after it draws a shape. */
    readonly #setToolLocked: (isLocked: boolean) => void;
    /** The gesture under way: what stops it, and the selection and previews before it. */
    #gesture:
        | {
              readonly stop: () => void;
              readonly selection: readonly string[];
              readonly shapes: ReadonlyMap<string, CanvasShape>;
              readonly previews: ReadonlyMap<string, CanvasPreview>;
          }
        | undefined;
    /** Set the selection. */
    readonly #setSelection: (selection: readonly string[]) => void;
    /** Set the shapes the eraser passed over. */
    readonly #setErasing: (erasing: readonly string[]) => void;
    /** Set the shape whose text a person edits. */
    readonly #setEditing: (editing: string | undefined) => void;
    /** Set the selecting box. */
    readonly #setMarquee: (marquee: CanvasBox | undefined) => void;
    /** The look of new shapes. */
    readonly #styles: Accessor<Readonly<Record<CanvasLook, CanvasStyle>>>;
    /** Change the look of new shapes. */
    readonly #restyleNew: (change: Partial<CanvasStyle>, look: CanvasLook) => void;
    /** Set the size of the viewport. */
    readonly #setView: (view: CanvasBox) => void;
    /** Set the lines the moved shapes snap to. */
    readonly #setGuides: (guides: readonly CanvasGuide[]) => void;

    /** Follow a canvas's shapes. */
    constructor(options: CanvasOptions) {
        // keep the camera, tool, selection and edits in flight here, the shapes with the owner
        const owned = { ownedWrite: true };
        const [previews, showPreviews] = createSignal<ReadonlyMap<string, CanvasPreview>>(
            new Map(),
            owned,
        );
        const [writes, setWrites] = createOptimistic<ReadonlyMap<string, CanvasWrite>>(new Map());
        const [camera, setCamera] = createSignal<CanvasCamera>({ x: 0, y: 0, zoom: 1 }, owned);
        const [tool, setTool] = createSignal<CanvasTool>("select", owned);
        const [outline, setOutline] = createSignal<CanvasOutline>("rectangle", owned);
        const [frameSize, setFrameSize] = createSignal<string | undefined>(undefined, owned);
        const [selection, setSelection] = createSignal<readonly string[]>([], owned);
        const [editing, setEditing] = createSignal<string | undefined>(undefined, owned);
        const [isDragging, setDragging] = createSignal(false, owned);
        const [isWhole, setWhole] = createSignal(false, owned);
        const [marquee, setMarquee] = createSignal<CanvasBox | undefined>(undefined, owned);
        const [styles, setStyles] = createSignal<Readonly<Record<CanvasLook, CanvasStyle>>>(
            {
                note: { ...FIRST_STYLE, ...YELLOW, fill: "semi" },
                highlight: { ...FIRST_STYLE, ...YELLOW },
                shape: FIRST_STYLE,
            },
            owned,
        );
        const [view, setView] = createSignal<CanvasBox>({ x: 0, y: 0, width: 0, height: 0 }, owned);
        const [guides, setGuides] = createSignal<readonly CanvasGuide[]>([], owned);
        const [erasing, setErasing] = createSignal<readonly string[]>([], owned);
        const [sketch, setSketch] = createSignal<CanvasSketch | undefined>(undefined, owned);
        const [pointer, setPointer] = createSignal<CanvasPoint | null>(null, owned);
        const [pointed, setPointed] = createSignal<string | undefined>(undefined, owned);
        const [node, setNode] = createSignal<number | undefined>(undefined, owned);
        const [isToolLocked, setToolLocked] = createSignal(false, owned);
        const [isGridOn, setGridOn] = createSignal(false, owned);
        const [trail, setTrail] = createSignal<readonly LaserPoint[]>([], owned);
        const [following, setFollowing] = createSignal<string | null>(null, owned);
        const told: (readonly string[])[] = [];
        const adding = new Map<string, Promise<unknown> | undefined>();
        this.options = options;
        this.following = following;
        this.#setFollowing = (next) => void setFollowing(next);
        this.sketch = sketch;
        this.pointer = pointer;
        this.#setPointer = (next) => void setPointer(next);
        this.pointed = pointed;
        this.#setPointed = (next) => void setPointed(next);
        this.node = node;
        this.isToolLocked = isToolLocked;
        this.isGridOn = isGridOn;
        this.trail = trail;
        this.#setTrail = (next) => void setTrail(next);
        this.#setGridOn = (next) => void setGridOn(next);
        this.#setSketch = (next) => void setSketch(next);
        this.#setNode = (next) => void setNode(next);
        this.#setToolLocked = (next) => void setToolLocked(next);
        this.camera = camera;
        this.tool = tool;
        this.outline = outline;
        this.frameSize = frameSize;
        this.#setFrameSize = (next) => void setFrameSize(next);
        this.editing = editing;
        this.isDragging = isDragging;
        this.#setDragging = (next) => void setDragging(next);
        this.isWhole = isWhole;
        this.#setWhole = (next) => void setWhole(next);
        this.marquee = marquee;
        this.style = createMemo(() => styles()[lookOf(this.tool())], {
            equals: (one, other) => JsonValue.equals(one, other),
        });
        this.#styles = styles;
        this.view = view;
        this.guides = guides;
        this.erasing = erasing;
        this.#showPreviews = (next) => void showPreviews(next);
        this.#notify = action(function* (change: CanvasChange) {
            // show each shape written over the ones before
            const { added, updated, removed } = change;
            setWrites((before) => {
                // draw the added shapes
                const next = new Map(before);
                for (const shape of added) {
                    next.set(shape.id, { kind: "add", shape });
                }

                // add each edit to the write before it, then mark the removed shapes
                for (const edit of updated) {
                    const write = next.get(edit.id);
                    next.set(
                        edit.id,
                        write?.kind === "add"
                            ? { kind: "add", shape: { ...write.shape, ...edit } }
                            : {
                                  kind: "update",
                                  edit:
                                      write?.kind === "update" ? { ...write.edit, ...edit } : edit,
                              },
                    );
                }
                for (const id of removed) {
                    next.set(id, { kind: "remove" });
                }

                return next;
            });
            const submission = options.onShapesChange?.(change);

            // wait until the owner can read the shapes
            for (const { id } of added) {
                adding.set(id, submission?.predicted);
            }
            try {
                yield submission?.predicted;
            } finally {
                for (const { id } of added) {
                    adding.delete(id);
                }
            }

            // keep them until the owner's shapes have the change, or its home answered
            const answered = new AbortController();
            const settle = () => answered.abort();
            submission?.then(settle, settle);
            const { signal } = answered;
            yield until(() => CanvasChange.isIn(change, options.shapes), { signal }).catch(
                (error: unknown) => {
                    if (!signal.aborted) {
                        throw error;
                    }
                },
            );
        });
        this.#setCamera = (next) => {
            if (options.isFixed !== true) {
                setCamera(next);
            }
        };
        this.#setTool = (next) => void setTool(next);
        this.#setOutline = (next) => void setOutline(next);
        this.#setSelection = (next) => {
            // skip the same selection
            if (isSameList(next, untrack(this.selection))) {
                return;
            }
            setSelection(next);

            // report the selection, new shapes once the owner can read them
            const report = () => {
                if (untrack(() => options.selected) !== undefined) {
                    told.push(next);
                }
                options.onShapeSelect?.(next);
            };
            const added = next.flatMap((id) => adding.get(id) ?? []);
            if (added.length === 0) {
                report();
            }
            // leave a refused shape to the write, which reports it
            else {
                Promise.all(added).then(
                    () => {
                        if (isSameList(next, untrack(this.selection))) {
                            report();
                        }
                    },
                    () => undefined,
                );
            }
        };
        this.#setEditing = (next) => void setEditing(next);
        this.#setMarquee = (next) => void setMarquee(next);
        this.#restyleNew = (change, look) =>
            void setStyles((before) => ({ ...before, [look]: { ...before[look], ...change } }));
        this.#setView = (next) => void setView(next);
        this.#setGuides = (next) => void setGuides(next);
        this.#setErasing = (next) => void setErasing(next);

        // draw no shapes until the owner's arrive
        const arrived = createMemo(() => options.shapes, { loadingValue: undefined });
        this.isLoading = createMemo(() => arrived() === undefined);

        // lay the writes over the owner's shapes, by identifier
        this.#stored = createMemo(() => {
            const shapes = new Map(arrived()?.map((shape) => [shape.id, shape]));
            for (const [id, write] of writes()) {
                // draw an added shape whole
                const shape = shapes.get(id);
                if (write.kind === "add") {
                    shapes.set(id, write.shape);
                }
                // change the edited fields of a shape the owner still has
                else if (write.kind === "update" && shape !== undefined) {
                    shapes.set(id, { ...shape, ...write.edit });
                }
                // leave out a removed shape
                else if (write.kind === "remove") {
                    shapes.delete(id);
                }
            }

            return shapes;
        });

        // read the shapes with the edits in flight over them, and index them
        this.shapes = createMemo(
            () => {
                const shapes = new Map(this.#stored());
                for (const [id, { from, shape }] of previews()) {
                    // draw a new shape whole
                    const stored = shapes.get(id);
                    if (from === undefined) {
                        shapes.set(id, shape);
                    }
                    // change the edited fields of a shape that is still there
                    else if (stored !== undefined) {
                        shapes.set(id, { ...stored, ...CanvasEdit.between(from, shape) });
                    }
                }

                return [...shapes.values()];
            },
            { equals: isSameList },
        );
        this.byId = createMemo(() => new Map(this.shapes().map((shape) => [shape.id, shape])));
        const kept = createMemo<{
            readonly chosen: readonly string[];
            readonly left: readonly string[];
        }>((before) => {
            // leave out shapes that are gone, also once they come back
            const chosen = selection();
            const last = before?.chosen === chosen ? before : { chosen, left: chosen };
            const left = last.left.filter((id) => this.byId().has(id));

            return left.length === last.left.length ? last : { chosen, left };
        });
        this.selection = createMemo(() => kept().left, { equals: isSameList });
        createEffect(
            () => options.selected,
            (next) => {
                // skip the owner's echo of a selection the canvas told it
                const echo = told.findIndex((each) => isSameList(each, next ?? []));
                if (echo !== -1) {
                    told.splice(0, echo + 1);
                } else if (next !== undefined && !isSameList(next, untrack(this.selection))) {
                    setSelection(next);
                }
            },
        );
        createEffect(kept, ({ chosen, left }) => {
            // tell the owner once selected shapes are gone
            if (left !== chosen) {
                options.onShapeSelect?.(left);
            }
        });
        this.children = createMemo(() => {
            const grouped = new Map<string | null, CanvasShape[]>();
            for (const shape of this.shapes()) {
                grouped.set(shape.parent, [...(grouped.get(shape.parent) ?? []), shape]);
            }

            return grouped;
        });
        this.looks = createMemo(
            () => {
                // read each part of the next shape, else of the stored ones, none where none draws it
                const valuesOf = (part: keyof CanvasStyle): readonly JsonValue[] => {
                    if (this.selection().length === 0) {
                        return this.isDrawn(part) ? [this.style()[part]] : [];
                    }
                    const looks = this.styled(part).flatMap(({ id }) => {
                        const shape = this.#stored().get(id);

                        return shape === undefined ? [] : [shape.style[part]];
                    });

                    return [...new Set(looks)];
                };

                return {
                    color: valuesOf("color"),
                    background: valuesOf("background"),
                    fill: valuesOf("fill"),
                    dash: valuesOf("dash"),
                    stroke: valuesOf("stroke"),
                    text: valuesOf("text"),
                    font: valuesOf("font"),
                    align: valuesOf("align"),
                    verticalAlign: valuesOf("verticalAlign"),
                    opacity: valuesOf("opacity"),
                };
            },
            { equals: (one, other) => JsonValue.equals(one, other) },
        );

        // draw new shapes in the look of a lone selected shape, also after an inspector changes it
        createEffect(
            () => {
                const [lone, ...others] = this.selection();
                const shape =
                    lone === undefined || others.length > 0 ? undefined : this.#stored().get(lone);

                return shape && { style: shape.style, look: lookOfForm(shape.form) };
            },
            (next) => {
                if (next !== undefined) {
                    this.#restyleNew(next.style, next.look);
                }
            },
        );
    }

    // ================================================================================
    // Geometry
    // ================================================================================

    /** Read where a shape's own coordinates start on the canvas, its parents' added up. */
    origin(shape: CanvasShape): CanvasPoint {
        const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);
        const base = parent === undefined ? { x: 0, y: 0 } : this.origin(parent);

        return { x: base.x + shape.x, y: base.y + shape.y };
    }

    /** Read the box a shape covers on the canvas. */
    box(shape: CanvasShape): CanvasBox {
        const { x, y } = this.origin(shape);
        const { form } = shape;

        // take the size of a box, note, frame or embed
        if (
            form.kind === "box" ||
            form.kind === "note" ||
            form.kind === "frame" ||
            form.kind === "embed"
        ) {
            return { x, y, width: form.width, height: form.height };
        }
        // take a text's width and the lines its words wrap to
        else if (form.kind === "text") {
            return {
                x,
                y,
                width: form.width,
                height: CanvasState.textHeight(shape.label, form.width, shape.style.text),
            };
        }
        // take the box around an arrow's ends and its bend
        else if (form.kind === "arrow") {
            const { start, middle, end, corners } = this.arrow(shape);

            return CanvasState.around([start, middle, end, ...corners]);
        }
        // take the box around a stroke's points
        else if (form.kind === "stroke") {
            const points: CanvasPoint[] = [];
            for (let i = 0; i + 1 < form.points.length; i += 3) {
                points.push({ x: x + (form.points[i] ?? 0), y: y + (form.points[i + 1] ?? 0) });
            }

            return CanvasState.around(points.length === 0 ? [{ x, y }] : points);
        }
        // take the box around a path's line
        else if (form.kind === "path") {
            const points = CanvasPath.of(form.nodes, form.isClosed).points();

            return CanvasState.around(
                points.length === 0
                    ? [{ x, y }]
                    : points.map((point) => ({ x: x + point.x, y: y + point.y })),
            );
        }
        // take the box around a group's shapes
        else {
            const inside = (this.children().get(shape.id) ?? []).map((child) => this.box(child));

            return inside.length === 0 ? { x, y, width: 0, height: 0 } : CanvasState.union(inside);
        }
    }

    /** Read the box a shape covers on the canvas once turned, around its turned corners. */
    bounds(shape: CanvasShape): CanvasBox {
        const box = this.box(shape);

        return CanvasState.turn(box, CanvasState.center(box), shape.rotation);
    }

    /** Read an arrow's ends, the middle its label sits on, and the corners an elbow turns at. */
    arrow(shape: CanvasShape): CanvasLine {
        // read where its ends aim
        const { form } = shape;
        if (form.kind !== "arrow") {
            throw new TypeError(`shape '${shape.id}' is invalid: not an arrow`);
        }
        const { from, to, fromCenter, toCenter, across } = this.#aim(shape, form);

        // turn an elbow at right angles between the sides that face each other
        if (form.route === "elbow") {
            return this.#elbow(from, to, fromCenter, toCenter);
        }
        // meet a straight arrow's outlines exactly, where the line between the centers leaves them
        else if (form.bend === 0) {
            const start = this.#edge(from, toCenter);
            const end = this.#edge(to, fromCenter);
            const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };

            return { start, middle, end, corners: [] };
        }

        // bend one curve from center to center, out to the side by the bend at its middle
        const pull = {
            x: (fromCenter.x + toCenter.x) / 2 + 2 * across.x * form.bend,
            y: (fromCenter.y + toCenter.y) / 2 + 2 * across.y * form.bend,
        };
        const at = (t: number): CanvasPoint => ({
            x: (1 - t) ** 2 * fromCenter.x + 2 * t * (1 - t) * pull.x + t ** 2 * toCenter.x,
            y: (1 - t) ** 2 * fromCenter.y + 2 * t * (1 - t) * pull.y + t ** 2 * toCenter.y,
        });
        const cut = (bound: CanvasShape, inside: number, outside: number) => {
            // halve the span between a point inside and one outside, below a pixel's share
            let [within, beyond] = [inside, outside];
            for (let step = 0; step < CUT_STEPS; step += 1) {
                const half = (within + beyond) / 2;
                [within, beyond] = this.#isNear(bound, at(half)) ? [half, beyond] : [within, half];
            }

            return beyond;
        };

        // cut the curve at each end shape's outline, its middle halfway between the cuts
        const first = "form" in from ? cut(from, 0, 0.5) : 0;
        const last = "form" in to ? cut(to, 1, 0.5) : 1;
        const start = at(first);
        const end = at(last);
        const middle = at((first + last) / 2);

        return { start, middle, end, corners: [] };
    }

    /** Read what an arrow's ends aim at, the middles it runs between and the direction across. */
    #aim(shape: CanvasShape, form: Extract<CanvasForm, { readonly kind: "arrow" }>) {
        // read each end where it stands: a point from the arrow, or a share of a shape's box
        const origin = this.origin(shape);
        const target = (end: CanvasEnd): CanvasPoint | CanvasShape => {
            // aim at the bound shape, else at the free point
            const bound = end.kind === "bound" ? this.byId().get(end.shape) : undefined;
            if (end.kind === "free" || bound === undefined) {
                const point = end.kind === "free" ? end.point : { x: 0, y: 0 };

                return { x: origin.x + point.x, y: origin.y + point.y };
            }

            // aim at its middle, else at its anchor turned with it
            const box = this.box(bound);
            const anchor = {
                x: box.x + end.anchor.x * box.width,
                y: box.y + end.anchor.y * box.height,
            };

            return CanvasState.isCentered(end.anchor)
                ? bound
                : CanvasState.rotated(anchor, CanvasState.center(box), bound.rotation);
        };
        const from = target(form.start);
        const to = target(form.end);

        // run from center to center, a bound shape's center for its middle
        const centerOf = (at: CanvasPoint | CanvasShape) =>
            "form" in at ? CanvasState.center(this.box(at)) : at;
        const fromCenter = centerOf(from);
        const toCenter = centerOf(to);

        // read the direction across the line between them
        const length = Math.hypot(toCenter.x - fromCenter.x, toCenter.y - fromCenter.y) || 1;
        const across = {
            x: -(toCenter.y - fromCenter.y) / length,
            y: (toCenter.x - fromCenter.x) / length,
        };

        return { from, to, fromCenter, toCenter, across };
    }

    /** Route an elbow between two ends: a zigzag between shapes side by side, else one turn. */
    #elbow(
        from: CanvasPoint | CanvasShape,
        to: CanvasPoint | CanvasShape,
        fromCenter: CanvasPoint,
        toCenter: CanvasPoint,
    ): CanvasLine {
        // read each end's box, a point as one of no size
        const fromBox = "form" in from ? this.box(from) : CanvasState.#dot(fromCenter);
        const toBox = "form" in to ? this.box(to) : CanvasState.#dot(toCenter);
        const dx = toCenter.x - fromCenter.x;
        const dy = toCenter.y - fromCenter.y;

        // zigzag across between boxes that overlap down, or down between ones overlapping across
        const isBeside = fromBox.y < toBox.y + toBox.height && toBox.y < fromBox.y + fromBox.height;
        const isAbove = fromBox.x < toBox.x + toBox.width && toBox.x < fromBox.x + fromBox.width;
        if (isBeside || isAbove) {
            const axis = isBeside && (!isAbove || Math.abs(dx) >= Math.abs(dy)) ? "x" : "y";
            const sign = Math.sign(axis === "x" ? dx : dy) || 1;
            const start = CanvasState.#side(fromBox, fromCenter, axis, sign);
            const end = CanvasState.#side(toBox, toCenter, axis, -sign);
            const half = axis === "x" ? (start.x + end.x) / 2 : (start.y + end.y) / 2;
            const isStraight = axis === "x" ? start.y === end.y : start.x === end.x;
            const turns =
                axis === "x"
                    ? [
                          { x: half, y: start.y },
                          { x: half, y: end.y },
                      ]
                    : [
                          { x: start.x, y: half },
                          { x: end.x, y: half },
                      ];
            const middle =
                axis === "x"
                    ? { x: half, y: (start.y + end.y) / 2 }
                    : { x: (start.x + end.x) / 2, y: half };

            return { start, middle, end, corners: isStraight ? [] : turns };
        }

        // turn once between diagonal boxes, leaving along the longer distance
        const isAcross = Math.abs(dx) >= Math.abs(dy);
        const start = isAcross
            ? CanvasState.#side(fromBox, fromCenter, "x", Math.sign(dx))
            : CanvasState.#side(fromBox, fromCenter, "y", Math.sign(dy));
        const end = isAcross
            ? CanvasState.#side(toBox, toCenter, "y", -Math.sign(dy))
            : CanvasState.#side(toBox, toCenter, "x", -Math.sign(dx));
        const corner = isAcross ? { x: end.x, y: start.y } : { x: start.x, y: end.y };

        // sit the label halfway along the longer run
        const first = Math.hypot(corner.x - start.x, corner.y - start.y);
        const second = Math.hypot(end.x - corner.x, end.y - corner.y);
        const [runStart, runEnd] = first >= second ? [start, corner] : [corner, end];
        const middle = { x: (runStart.x + runEnd.x) / 2, y: (runStart.y + runEnd.y) / 2 };

        return { start, middle, end, corners: [corner] };
    }

    /** Read a point as a box of no size. */
    static #dot(point: CanvasPoint): CanvasBox {
        return { ...point, width: 0, height: 0 };
    }

    /** Leave or enter a box from the middle of a side along an axis, a gap away. */
    static #side(box: CanvasBox, center: CanvasPoint, axis: "x" | "y", sign: number): CanvasPoint {
        // go out to the side, adding the gap only for a shape
        const half = (axis === "x" ? box.width : box.height) / 2;
        const gap = half === 0 ? 0 : ARROW_GAP;

        return axis === "x"
            ? { x: center.x + sign * (half + gap), y: center.y }
            : { x: center.x, y: center.y + sign * (half + gap) };
    }

    /** Find where a line from a shape's middle toward a point leaves its outline, plus a gap. */
    #edge(at: CanvasPoint | CanvasShape, toward: CanvasPoint): CanvasPoint {
        // walk to the outline in the shape's own frame, then turn back to the canvas
        if (!("form" in at)) {
            return at;
        }
        const box = this.box(at);
        const middle = CanvasState.center(box);
        const local = CanvasState.rotated(toward, middle, -at.rotation);
        const edge = CanvasState.edge(box, local, CanvasState.#outline(at));

        return CanvasState.rotated(edge, middle, at.rotation);
    }

    /** Decide whether a point lies within a shape's outline, or within an arrow's gap of it. */
    #isNear(shape: CanvasShape, point: CanvasPoint): boolean {
        // measure the point from the middle in the shape's own frame
        const box = this.box(shape);
        const middle = CanvasState.center(box);
        const local = CanvasState.rotated(point, middle, -shape.rotation);
        const distance = Math.hypot(local.x - middle.x, local.y - middle.y);
        if (distance === 0) {
            return true;
        }

        // compare it with the outline's extent that way
        const direction = {
            x: (local.x - middle.x) / distance,
            y: (local.y - middle.y) / distance,
        };
        const extent = Outline.extent(box, direction, CanvasState.#outline(shape));

        return distance < extent + ARROW_GAP;
    }

    /** Find the topmost shape an arrow binds to at a canvas point, besides some shapes. */
    shapeAt(point: CanvasPoint, besides: ReadonlySet<string>): CanvasShape | undefined {
        return this.#bindable(besides).findLast((shape) =>
            CanvasState.contains(this.box(shape), point),
        );
    }

    /** List the shapes an arrow binds to, besides some shapes, the topmost last. */
    #bindable(besides: ReadonlySet<string>): CanvasShape[] {
        return this.shapes().filter(
            ({ id, form }) =>
                !["arrow", "stroke", "path", "group"].includes(form.kind) && !besides.has(id),
        );
    }

    /** Find the frame a shape sits in, the innermost one, through its groups. */
    frameOf(shape: CanvasShape): CanvasShape | undefined {
        const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);

        return parent === undefined || parent.form.kind === "frame" ? parent : this.frameOf(parent);
    }

    /** Read where a shape starts at a canvas point: in the frame there, else at the top. */
    startAt(point: CanvasPoint): CanvasPoint & { readonly parent: string | null } {
        const frame = this.frameAt(point, new Set());
        const base = frame === undefined ? { x: 0, y: 0 } : this.origin(frame);

        return { parent: frame?.id ?? null, x: point.x - base.x, y: point.y - base.y };
    }

    /** Find the frame a canvas point lies in, the innermost first, besides some shapes. */
    frameAt(point: CanvasPoint, besides: ReadonlySet<string>): CanvasShape | undefined {
        return this.shapes().findLast(
            (shape) =>
                shape.form.kind === "frame" &&
                !besides.has(shape.id) &&
                !this.isWithin(shape, besides) &&
                CanvasState.contains(this.box(shape), point),
        );
    }

    /** Decide whether a shape sits inside any of some shapes, at any depth. */
    isWithin(shape: CanvasShape, ancestors: ReadonlySet<string>): boolean {
        const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);

        return (
            parent !== undefined && (ancestors.has(parent.id) || this.isWithin(parent, ancestors))
        );
    }

    /** List the shapes of a selection that move: unlocked, besides those inside others of it. */
    movable(selection: readonly string[]): CanvasShape[] {
        const selected = new Set(selection);

        return [...selected]
            .flatMap((id) => {
                const shape = this.byId().get(id);

                return shape === undefined || shape.isLocked ? [] : [shape];
            })
            .filter((shape) => !this.isWithin(shape, selected));
    }

    /** Render every shape while some work runs, such as drawing a picture of them. */
    async whole<Value>(work: () => Promise<Value>): Promise<Value> {
        this.#setWhole(true);
        flush();
        try {
            return await work();
        } finally {
            this.#setWhole(false);
        }
    }

    /** Read the box around the shapes of a selection, undefined without any. */
    selected(selection: readonly string[]): CanvasBox | undefined {
        const boxes = selection.flatMap((id) => {
            const shape = this.byId().get(id);

            return shape === undefined ? [] : [this.bounds(shape)];
        });

        return boxes.length === 0 ? undefined : CanvasState.union(boxes);
    }

    /** Read a canvas point from a screen point in the viewport. */
    toCanvas(screen: CanvasPoint): CanvasPoint {
        const { x, y, zoom } = this.camera();

        return { x: (screen.x - x) / zoom, y: (screen.y - y) / zoom };
    }

    /** Write the transform that draws canvas units where the camera stands. */
    transform(): string {
        const { x, y, zoom } = this.camera();

        return `translate(${String(x)}px, ${String(y)}px) scale(${String(zoom)})`;
    }

    /** Read a screen box in the viewport from a canvas box. */
    toScreen(box: CanvasBox): CanvasBox {
        const { x, y, zoom } = this.camera();

        return {
            x: box.x * zoom + x,
            y: box.y * zoom + y,
            width: box.width * zoom,
            height: box.height * zoom,
        };
    }

    // ================================================================================
    // Camera, tool and selection
    // ================================================================================

    /** Take the viewport's size, fitting the shapes to it again until a person moves the camera. */
    measure(view: CanvasBox): void {
        this.#setView(view);

        // fit again only once the shapes arrived
        if (this.#fitting === "sizes") {
            this.#open(view);
        }
    }

    /** Leave the camera to the person, once they work on the canvas. */
    stopFitting(): void {
        // fit the shapes still on their way as they arrive
        if (!untrack(this.isLoading)) {
            this.#fitting = "none";
        }
        this.#setFollowing(null);
    }

    /** Follow the view of another person on the canvas, null to stop. */
    follow(person: string | null): void {
        this.stopFitting();
        this.#setFollowing(person);
    }

    /** Read the box of the canvas in view, in whole canvas pixels, none before it has a size. */
    seen(): CanvasBox | undefined {
        // read nothing without a size
        const { width, height } = this.view();
        if (width === 0 || height === 0) {
            return undefined;
        }

        // read the view's corner and size on the canvas
        const from = this.toCanvas({ x: 0, y: 0 });
        const { zoom } = this.camera();

        return {
            x: Math.round(from.x),
            y: Math.round(from.y),
            width: Math.max(1, Math.round(width / zoom)),
            height: Math.max(1, Math.round(height / zoom)),
        };
    }

    /** Read the camera that shows a whole box edge to edge in the middle of the view. */
    cameraOf(box: CanvasBox, { width, height }: CanvasBox = this.view()): CanvasCamera {
        // fit the box in the view
        const fitting = Math.min(width / box.width, height / box.height);
        const zoom = Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, fitting));

        return {
            x: width / 2 - (box.x + box.width / 2) * zoom,
            y: height / 2 - (box.y + box.height / 2) * zoom,
            zoom,
        };
    }

    /** Move the camera a share of the way to another, all of it at one. */
    approach(camera: CanvasCamera, share: number): void {
        // move each part by the same share
        const from = untrack(this.camera);
        const between = (start: number, end: number) => start + (end - start) * share;
        this.#setCamera({
            x: between(from.x, camera.x),
            y: between(from.y, camera.y),
            zoom: between(from.zoom, camera.zoom),
        });
    }

    /** Move the camera by screen pixels. */
    pan(by: CanvasPoint): void {
        const camera = untrack(this.camera);
        this.stopFitting();
        this.#setCamera({ ...camera, x: camera.x + by.x, y: camera.y + by.y });
    }

    /** Zoom by a factor around a screen point, the view's center by default, panned there first. */
    zoomBy(factor: number, around?: CanvasPoint, by: CanvasPoint = { x: 0, y: 0 }): void {
        // move the camera, then scale it around the point
        const from = untrack(this.camera);
        const camera = { ...from, x: from.x + by.x, y: from.y + by.y };
        const view = untrack(this.view);
        const point = around ?? { x: view.width / 2, y: view.height / 2 };
        const zoom = Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, camera.zoom * factor));
        const scale = zoom / camera.zoom;
        this.stopFitting();
        this.#setCamera({
            x: point.x - (point.x - camera.x) * scale,
            y: point.y - (point.y - camera.y) * scale,
            zoom,
        });
    }

    /** Read the pixels a drag from one screen point scrolls the view each frame at another. */
    scrollAt(from: CanvasPoint, point: CanvasPoint): CanvasPoint {
        // scroll toward an edge a drag moves closer to, also from a press near it
        const { width, height } = untrack(this.view);
        const speedOf = (axis: "x" | "y", end: number): number => {
            const speed = Scroll.edgeSpeed(point[axis], 0, end);

            return Math.sign(speed) === Math.sign(point[axis] - from[axis]) ? speed : 0;
        };

        return { x: speedOf("x", width), y: speedOf("y", height) };
    }

    /** Zoom one step in or out. */
    step(direction: 1 | -1): void {
        this.zoomBy(direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP);
    }

    /** Whether a selected shape, else the next one, draws a part of a style. */
    isDrawn(part: keyof CanvasStyle): boolean {
        const next = TOOL_KINDS[this.tool()];

        return this.selection().length === 0
            ? next !== undefined && CANVAS_STYLES[next].has(part)
            : this.styled(part).length > 0;
    }

    /** List the unlocked selected shapes that draw a part of a style, those in a group for it. */
    styled(part: keyof CanvasStyle): CanvasShape[] {
        // read the shapes under each group
        const children = this.children();
        const drawn = (shape: CanvasShape): CanvasShape[] =>
            shape.isLocked
                ? []
                : shape.form.kind === "group"
                  ? (children.get(shape.id) ?? []).flatMap(drawn)
                  : [shape];
        const shapes = this.selection().flatMap((id) => this.byId().get(id) ?? []);

        // list each once, where a group is selected with a shape in it
        return [...new Set(shapes.flatMap(drawn))].filter(({ form }) =>
            CANVAS_STYLES[form.kind].has(part),
        );
    }

    /** Report whether one of the selected shapes has a fill. */
    isFilled(): boolean {
        return this.selection().some((id) => {
            const shape = this.byId().get(id);

            return (
                shape !== undefined &&
                CANVAS_STYLES[shape.form.kind].has("fill") &&
                shape.style.fill !== "none"
            );
        });
    }

    /** Take the fill of the selected shapes away, and remember the first. */
    clearFill(): void {
        const fills = untrack(this.selection).flatMap(
            (id) => untrack(this.byId).get(id)?.style.fill ?? [],
        );
        this.#fill = fills.find((fill) => fill !== "none") ?? this.#fill;
        this.restyle({ fill: "none" });
    }

    /** Read the box around every shape, none on an empty canvas. */
    extent(): CanvasBox | undefined {
        const top = this.children().get(null) ?? [];

        return top.length === 0
            ? undefined
            : CanvasState.union(top.map((shape) => this.bounds(shape)));
    }

    /** Whether more of the canvas's shapes are on their way. */
    isPartial(): boolean {
        return this.options.status === "pending";
    }

    /** Read the canvas pixels of a step of the grid. */
    grid(): number {
        return this.options.backdrop?.grid ?? GRID;
    }

    /** Show where the canvas opens until all of its shapes are here. */
    place(): void {
        if (this.#fitting === "shapes") {
            this.#open(untrack(this.view));
        }
    }

    /** Show the area the canvas opens at in a view, every shape without one. */
    #open(view: CanvasBox): void {
        // fit every shape
        const start = untrack(() => this.options.start);
        if (start === undefined || view.width === 0) {
            this.fit(view);
        }
        // show the area, again in each size of the view
        else {
            this.#settleFitting();
            this.#setCamera(this.cameraOf(start, view));
        }
    }

    /** Fit sizes alone from now on, unless a person moved the camera. */
    #settleFitting(): void {
        if (this.#fitting === "shapes" && !untrack(() => this.isPartial())) {
            this.#fitting = "sizes";
        }
    }

    /** Fit the shapes again, unless a person moved the camera. */
    refit(): void {
        if (this.#fitting !== "none") {
            this.fit();
        }
    }

    /** Fit every shape in a view, the viewport's by default, at most at their own size. */
    fit(view: CanvasBox = untrack(this.view)): void {
        // leave the view of another person
        this.#setFollowing(null);

        // center the camera when there is nothing to fit
        const box = untrack(() => this.extent());
        if (box === undefined || view.width === 0) {
            this.#setCamera({ x: view.width / 2, y: view.height / 2, zoom: 1 });
            return;
        }
        this.show(box, view);
    }

    /** Move the camera to show a box in the middle of the view, no closer than its own size. */
    show(box: CanvasBox, view: CanvasBox = untrack(this.view)): void {
        // leave the view of another person, and fit sizes alone from now on
        this.#setFollowing(null);
        this.#settleFitting();

        // leave a margin a small view can spare
        const margin = Math.min(FIT_MARGIN, view.width * FIT_SHARE, view.height * FIT_SHARE);
        const zoom = Math.min(
            1,
            (view.width - margin * 2) / Math.max(box.width, 1),
            (view.height - margin * 2) / Math.max(box.height, 1),
        );
        this.#setCamera({
            x: view.width / 2 - (box.x + box.width / 2) * zoom,
            y: view.height / 2 - (box.y + box.height / 2) * zoom,
            zoom: Math.max(LEAST_ZOOM, zoom),
        });
    }

    /** Whether a person may only view the shapes, without an owner to tell. */
    isReadOnly(): boolean {
        return this.options.onShapesChange === undefined;
    }

    /** Whether a person writes in a shape or draws strokes, which hides what selects. */
    isDrawing(): boolean {
        const isWriting = this.editing() !== undefined && this.editingPicture() === undefined;

        return isWriting || STROKE_TOOLS.has(this.tool());
    }

    /** Read the shape a target in the page belongs to. */
    static shapeAt(target: EventTarget | null): string | undefined {
        return target instanceof Element
            ? (target.closest("[data-shape]")?.getAttribute("data-shape") ?? undefined)
            : undefined;
    }

    /** Whether a person may change the shapes, once they are here. */
    isEditable(): boolean {
        return !this.isReadOnly() && !this.isLoading();
    }

    /** Whether presses go to the page behind, as the hand leaves them where the camera stays. */
    isPassing(): boolean {
        return this.options.isFixed === true && this.tool() === "hand";
    }

    /** List the tools the canvas offers, only the viewing ones while read only. */
    tools(): readonly CanvasTool[] {
        const tools = this.options.tools ?? CANVAS_TOOLS;

        return this.isReadOnly() ? tools.filter((tool) => VIEW_TOOLS.has(tool)) : tools;
    }

    /** Pick what a press does, keeping the selection but for a pen. */
    use(tool: CanvasTool, outline: CanvasOutline = untrack(this.outline)): void {
        // take the tool in hand
        this.#setTool(tool);
        this.#setOutline(outline);
        this.#setEditing(undefined);

        // draw freehand without a selection
        if (STROKE_TOOLS.has(tool)) {
            this.#setSelection([]);
        }
    }

    /** Pick the frame tool with the size a click gives a frame, none for the default. */
    useFrame(size: string | undefined): void {
        this.use("frame");
        this.#setFrameSize(size);
    }

    /** Select some shapes, or add them to the selection, answering the selection. */
    select(identifiers: readonly string[], isAdded = false): readonly string[] {
        // add to the selection, or replace it
        const current = untrack(this.selection);
        const next = isAdded
            ? [...current, ...identifiers.filter((id) => !current.includes(id))]
            : identifiers;
        this.#finishCrop(next.find((id) => id === untrack(this.editing)));
        this.#setSelection(next);
        if (!next.includes(untrack(this.editing) ?? "")) {
            this.#setEditing(undefined);
        }

        return next;
    }

    /** List the groups around a shape, outermost first, then the shape. */
    #path(id: string): readonly CanvasShape[] {
        const shape = untrack(this.byId).get(id);
        const parent =
            shape === undefined || shape.parent === null
                ? undefined
                : untrack(this.byId).get(shape.parent);

        return shape === undefined
            ? []
            : parent?.form.kind === "group"
              ? [...this.#path(parent.id), shape]
              : [shape];
    }

    /** Find what a press on a shape selects: the outermost group around it without a selection. */
    pick(id: string): string {
        // pass the groups a selected shape sits in
        const selected = untrack(this.selection).flatMap((each) => this.#path(each).slice(0, -1));
        const entered = new Set(selected.map((group) => group.id));

        return this.#path(id).find((shape) => !entered.has(shape.id))?.id ?? id;
    }

    /** Go into a shape: select the next shape inside a selected group, else write its text. */
    enter(id: string): void {
        // select the shape a level into the selected group
        const path = this.#path(id);
        const level = path.findIndex((shape) => untrack(this.selection).includes(shape.id));
        const inside = level === -1 ? undefined : path[level + 1];
        if (inside !== undefined) {
            this.select([inside.id]);
        }
        // write the text of a shape that has one, or edit a path's points
        else if (this.#isEdited(id)) {
            this.edit(id);
        }
    }

    /** Report whether a shape has a text to write, points to edit or a picture to crop. */
    #isEdited(id: string): boolean {
        // crop only a picture the person may change
        const shape = untrack(this.byId).get(id);
        const isCropped =
            this.isEditable() && shape?.isLocked === false && this.options.images?.has(id) === true;

        return (
            shape !== undefined &&
            !["stroke", "group"].includes(shape.form.kind) &&
            (shape.form.kind !== "embed" || isCropped)
        );
    }

    /** List the shapes a box touches inside a parent, a frame only when the box covers it. */
    #touched(box: CanvasBox, parent: string | null): readonly string[] {
        return (this.children().get(parent) ?? []).flatMap((shape) => {
            // compare the shape's bounds with the box
            const bounds = this.bounds(shape);
            const isTouched = CanvasState.overlaps(bounds, box);
            const isCovered = CanvasState.isSame(CanvasState.union([bounds, box]), box);

            return !isTouched
                ? []
                : shape.form.kind === "frame" && !isCovered
                  ? this.#touched(box, shape.id)
                  : [shape.id];
        });
    }

    /** Show the box a person drags out, and select the shapes it touches. */
    encircle(marquee: CanvasBox | undefined, isAdded: boolean, before: readonly string[]): void {
        this.#setMarquee(marquee);
        if (marquee !== undefined) {
            const touched = untrack(() => this.#touched(marquee, null));
            this.#setSelection(isAdded ? [...new Set([...before, ...touched])] : touched);
        }
    }

    /** Prepare a gesture's snapping to the edges and middles of shapes besides some. */
    snapper(besides: ReadonlySet<string>): (box: CanvasBox) => CanvasSnap {
        // read the boxes of the shapes to snap to once: drawn in a box or by a pen, outside those moved
        const { zoom } = untrack(this.camera);
        const distance = SNAP_DISTANCE / zoom;
        const tolerance = GUIDE_DISTANCE / zoom;
        const others = untrack(this.shapes)
            .filter(
                (shape) =>
                    shape.form.kind !== "arrow" &&
                    shape.form.kind !== "group" &&
                    !besides.has(shape.id) &&
                    !untrack(() => this.isWithin(shape, besides)),
            )
            .map((shape) => untrack(() => this.bounds(shape)));

        // snap to the grid while it is on, else to the shapes
        const grid = untrack(() => this.grid());

        return (box) =>
            untrack(this.isGridOn)
                ? Snap.toGrid(box, grid)
                : Snap.toBoxes(box, others, distance, tolerance);
    }

    /** Show the lines the moved shapes snap to, none once the gesture ends. */
    showGuides(guides: readonly CanvasGuide[]): void {
        this.#setGuides(guides);
    }

    /** Write the crop under way once a person edits another shape, or none. */
    #finishCrop(next: string | undefined): void {
        const cropped = untrack(() => this.editingPicture());
        if (cropped !== undefined && cropped.shape.id !== next) {
            this.commit();
        }
    }

    /** Start or stop editing a shape: its text, a path's points or a picture's crop. */
    edit(id: string | undefined): void {
        // write a crop it leaves
        this.#finishCrop(id);

        // edit the shape, which is then selected
        this.#setEditing(id);
        this.#setNode(undefined);
        if (id !== undefined) {
            this.#setSelection([id]);
        }
    }

    /** List what handles the canvas's actions, for its element's `ref`. */
    handleActions(): ((element: Element) => void)[] {
        // run an action on the selection, enabled while there is one outside a text editor
        const isSelected = () => this.selection().length > 0 && this.editing() === undefined;
        const isChangeable = () => this.isEditable() && isSelected();
        const isEditable = (id: string | undefined) => id !== undefined && this.#isEdited(id);

        return [
            // give the selection to the actions on it
            placeItems({ targets: () => this.selection() }),

            // pick the tool, and leave the selection, then the tool
            handle(useTool, {
                isEnabled: () => !this.isLoading(),
                current: (input) =>
                    input === "tool"
                        ? [this.tool()]
                        : input === "outline"
                          ? [this.outline()]
                          : undefined,
                run: ({ values }) => {
                    // take only a tool the canvas offers, after the path under the pen
                    if (this.tools().includes(values.tool)) {
                        this.finishPath();
                        this.use(values.tool, values.outline ?? undefined);
                    }

                    // take the size of new frames, an empty one for the default
                    if (values.tool === "frame" && typeof values.size === "string") {
                        this.useFrame(values.size === "" ? undefined : values.size);
                    }
                },
            }),
            handle(clearSelection, {
                isEnabled: () => this.selection().length > 0 || this.tool() !== "select",
                run: () => {
                    // end the pen's path, leave a path's points or the selection, else the tool
                    if (untrack(this.sketch) !== undefined) {
                        this.finishPath();
                    }
                    // drop the crop
                    else if (untrack(() => this.editingPicture()) !== undefined) {
                        this.revert();
                        this.edit(undefined);
                    } else if (untrack(this.editing) !== undefined) {
                        this.edit(undefined);
                    } else if (untrack(this.selection).length > 0) {
                        this.select([]);
                    } else {
                        this.use("select");
                    }
                },
            }),

            // set a part of the look, shown while a person points at its choices
            this.#handleLook("color", styleColor, ({ color }) =>
                color === undefined ? {} : { color, background: color },
            ),
            this.#handleLook("fill", styleFill, ({ fill }) => (fill === undefined ? {} : { fill })),
            this.#handleLook("stroke", styleStroke, ({ stroke }) =>
                stroke === undefined ? {} : { stroke },
            ),
            this.#handleLook("dash", styleDash, ({ dash }) => (dash === undefined ? {} : { dash })),
            this.#handleLook("text", styleText, ({ text }) => (text === undefined ? {} : { text })),
            this.#handleLook("font", styleFont, ({ font }) => (font === undefined ? {} : { font })),
            this.#handleLook("align", styleAlign, ({ align }) =>
                align === undefined ? {} : { align },
            ),

            handle(lockTool, {
                isEnabled: () => !this.isLoading(),
                run: () => this.#setToolLocked(!untrack(this.isToolLocked)),
            }),
            handle(snapToGrid, {
                isOn: this.isGridOn,
                run: () => this.#setGridOn(!untrack(this.isGridOn)),
            }),

            // open at the area in view, or with every shape
            handle(setStart, {
                isEnabled: () => this.options.onStartChange !== undefined && !this.isLoading(),
                run: () => {
                    const seen = untrack(() => this.seen());
                    if (seen !== undefined) {
                        this.options.onStartChange?.(seen);
                    }
                },
            }),
            handle(clearStart, {
                isEnabled: () =>
                    this.options.onStartChange !== undefined && this.options.start !== undefined,
                run: () => this.options.onStartChange?.(null),
            }),

            // copy the look of the first selected shape, and give it to others
            handle(copyLook, {
                isEnabled: isSelected,
                run: () => {
                    const [id] = untrack(this.selection);
                    this.#look = id === undefined ? undefined : untrack(this.byId).get(id)?.style;
                },
            }),
            handle(pasteLook, {
                isEnabled: () => isChangeable() && this.#look !== undefined,
                run: () => this.restyle(this.#look ?? {}),
            }),

            // select every shape at the top, and write a lone shape's text
            handle(selectAll, {
                run: () =>
                    void this.select((untrack(this.children).get(null) ?? []).map(({ id }) => id)),
            }),
            handle(editShape, {
                isEnabled: () =>
                    untrack(this.sketch) !== undefined ||
                    this.editingPicture() !== undefined ||
                    (isChangeable() &&
                        untrack(this.selection).length === 1 &&
                        isEditable(untrack(this.selection)[0])),
                run: () => {
                    // end the pen's path or the crop, else edit the shape
                    if (untrack(this.sketch) !== undefined) {
                        this.finishPath();
                    } else if (untrack(() => this.editingPicture()) !== undefined) {
                        this.edit(undefined);
                    } else {
                        this.edit(untrack(this.selection)[0]);
                    }
                },
            }),

            // move, copy, order and delete the selection
            handle(nudgeShapes, {
                isEnabled: () => isChangeable() || this.editingPicture() !== undefined,
                run: ({ values }) => this.nudge(values.direction, values.step),
            }),
            handle(duplicateItems, {
                isEnabled: isChangeable,
                run: () => void this.duplicate(),
            }),
            handle(arrangeShapes, {
                isEnabled: isChangeable,
                run: ({ values }) => this.arrange(values.order),
            }),
            handle(removeItems, {
                isEnabled: () => this.isEditable() && (isSelected() || this.node() !== undefined),
                run: () => {
                    // take the picked point out of a path, else the shapes
                    if (untrack(this.node) !== undefined) {
                        this.removeNode();
                    } else {
                        this.remove(untrack(this.selection));
                    }
                },
            }),

            // group, lock and line up the selection
            handle(groupShapes, {
                isEnabled: () =>
                    isChangeable() &&
                    untrack(() => this.isGroupable(this.movable(this.selection()))),
                run: () => this.group(),
            }),
            handle(ungroupShapes, {
                isEnabled: () =>
                    isChangeable() &&
                    untrack(() => this.movable(this.selection())).some(
                        (shape) => shape.form.kind === "group",
                    ),
                run: () => this.ungroup(),
            }),
            handle(lockShapes, { isEnabled: isChangeable, run: () => this.lock() }),
            handle(fillShapes, {
                isEnabled: () => isChangeable() && this.isDrawn("fill") && !this.isFilled(),
                run: () => this.restyle({ fill: this.#fill }),
            }),
            handle(clearFill, {
                isEnabled: () => isChangeable() && this.isDrawn("fill") && this.isFilled(),
                run: () => this.clearFill(),
            }),
            handle(flipShapes, {
                isEnabled: isChangeable,
                run: ({ values }) => this.flip(values.axis),
            }),
            handle(swapShapeSides, {
                isEnabled: () => isChangeable() && this.#swappable().length > 0,
                run: () => this.swapSides(),
            }),
            handle(resizeShapes, {
                isEnabled: () =>
                    isChangeable() &&
                    this.movable(this.selection()).some((shape) => isSwappable(shape)),
                run: ({ values }) => {
                    // move the end, the lower side or the corner between them
                    const { width = null, height = null } = values;
                    const isBoth = width !== null && height !== null;
                    const side = isBoth ? "bottom-right" : width === null ? "bottom" : "right";
                    const shapes = untrack(() => this.movable(this.selection()));
                    for (const shape of shapes.filter(isSwappable)) {
                        const box = this.box(shape);
                        const to = {
                            x: box.x + (width ?? box.width),
                            y: box.y + (height ?? box.height),
                        };
                        this.resize(shape, side, to, {
                            isProportional: !isBoth && this.isProportional([shape], false),
                            isCentered: false,
                        });
                    }
                    this.commit();
                },
            }),
            handle(roundCorners, {
                isEnabled: () => isChangeable() && this.cornered().length > 0,
                run: ({ values }) => {
                    this.round(values.radius);
                    this.commit();
                },
            }),
            handle(adjustPictures, {
                isEnabled: () => isChangeable() && this.pictures().length > 0,
                run: ({ values }) => {
                    this.adjust(values);
                    this.commit();
                },
            }),
            handle(cropPicture, {
                isOn: () => this.editingPicture() !== undefined,
                isEnabled: () =>
                    this.editingPicture() !== undefined ||
                    (isChangeable() &&
                        this.selection().length === 1 &&
                        this.pictures().length === 1),
                run: () => {
                    // finish the crop under way, else start one
                    const [id] = untrack(this.selection);
                    this.edit(untrack(() => this.editingPicture()) === undefined ? id : undefined);
                },
            }),
            handle(uncropPictures, {
                isEnabled: () =>
                    isChangeable() &&
                    this.pictures().some(
                        ({ shape }) =>
                            shape.form.kind === "embed" && !ImageCrop.isWhole(shape.form.crop),
                    ),
                run: () => this.uncrop(),
            }),
            handle(resetPictureSize, {
                isEnabled: () => isChangeable() && this.pictures().length > 0,
                run: () => this.resetPictureSize(),
            }),
            handle(alignShapes, {
                isEnabled: () =>
                    isChangeable() && untrack(() => this.movable(this.selection())).length > 1,
                run: ({ values }) => this.align(values.alignment),
            }),
            handle(distributeShapes, {
                isEnabled: () =>
                    isChangeable() && untrack(() => this.movable(this.selection())).length > 2,
                run: ({ values }) => this.distribute(values.axis),
            }),

            handle(tidyShapes, {
                isEnabled: () =>
                    isChangeable() && untrack(() => this.movable(this.selection())).length > 1,
                run: () => this.tidy(),
            }),

            // zoom in, out, to fit, or to the selection
            handle(zoomIn, { run: () => this.step(1) }),
            handle(zoomOut, { run: () => this.step(-1) }),
            handle(zoomToFit, { run: () => this.fit() }),
            handle(resetZoom, { run: () => this.zoomBy(1 / untrack(this.camera).zoom) }),
            handle(zoomToSelection, {
                isEnabled: isSelected,
                run: () => {
                    const box = untrack(() => this.selected(this.selection()));
                    if (box !== undefined) {
                        this.stopFitting();
                        this.show(box);
                    }
                },
            }),
        ];
    }

    // ================================================================================
    // Edits
    // ================================================================================

    /** Show shapes on whole canvas pixels as a person edits them. */
    preview(shapes: readonly CanvasShape[]): void {
        // compare each with the shape at the start of its gesture, or as it stands
        for (const each of shapes) {
            const shape = CanvasState.#settled(each);
            const { id } = shape;
            const before = this.#previews.get(id);
            const from =
                before === undefined
                    ? (this.#gesture?.shapes.get(id) ?? untrack(this.#stored).get(id))
                    : before.from;
            this.#previews.set(id, { from, shape });
        }

        this.#showPreviews(new Map(this.#previews));
    }

    /** Drop the shapes in flight, back to the writes over the owner's shapes. */
    revert(): void {
        // skip a canvas without edits
        if (this.#previews.size > 0) {
            // show the shapes without their edits
            this.#previews.clear();
            this.#showPreviews(new Map());
        }
    }

    /** Start a gesture, which `cancel` stops. */
    begin(stop: () => void): void {
        this.#gesture = {
            stop,
            selection: untrack(this.selection),
            shapes: untrack(this.#stored),
            previews: new Map(this.#previews),
        };
    }

    /** Drag on with the gesture under way. */
    drag(): void {
        this.#setDragging(true);
    }

    /** End the gesture under way. */
    end(): void {
        this.#gesture = undefined;
        this.#setDragging(false);
    }

    /** Drop the gesture under way: its shapes, guides, dragged box and marks. */
    cancel(): void {
        // stop it, selecting what was selected before
        const gesture = this.#gesture;
        if (gesture === undefined) {
            return;
        }
        this.end();
        gesture.stop();
        this.select(gesture.selection);

        // go back to the shapes before it, such as a crop under way
        this.revert();
        this.preview([...gesture.previews.values()].map(({ shape }) => shape));

        // clear each other part it shows
        this.showGuides([]);
        this.#setMarquee(undefined);
        this.#setErasing([]);
    }

    /** Tell the owner the shapes a person settled on, the ones that changed alone. */
    commit(): void {
        this.#write(CanvasChange.of({ updated: this.#edits() }));
    }

    /** List the edits in flight that change a shape. */
    #edits(): readonly CanvasEdit[] {
        // read what each changes, leaving out shapes that are gone
        const edits = [...this.#previews.values()].flatMap(({ from, shape }) =>
            from === undefined ? [] : [CanvasEdit.between(from, shape)],
        );

        return edits.filter((edit) => Object.keys(edit).length > 1);
    }

    /** Notify the owner of a change as one write, replacing the preview. */
    #write(change: CanvasChange): void {
        // skip a change of nothing, or a canvas without an owner to tell
        const { added, updated, removed, moves } = change;
        const count = added.length + updated.length + removed.length + moves.length;
        if (count === 0 || this.options.onShapesChange === undefined) {
            this.revert();
            return;
        }

        // tell the owner between flushes, so writes around it land at once
        // NOTE #Incomplete: a move's new order shows once the owner has it
        flush();
        this.#notify(change).catch(reportError);
        flush();

        // show the write in place of the preview
        this.revert();
        flush();
    }

    /** Change one shape at once. */
    change(shape: CanvasShape): void {
        this.preview([shape]);
        this.commit();
    }

    /** Create a shape a person drew: select it, edit a text or note, and leave a stroke. */
    create(shape: CanvasShape): void {
        // ask the owner to keep the shape
        if (!untrack(() => this.isEditable())) {
            return;
        }
        this.stopFitting();
        this.#write(CanvasChange.of({ added: [CanvasState.#settled(shape)] }));

        // write a text or note at once
        const isText = shape.form.kind === "text" || shape.form.kind === "note";
        if (isText) {
            this.edit(shape.id);
        }
        // select another shape, unless the pen draws on
        else if (!STROKE_TOOLS.has(untrack(this.tool))) {
            this.select([shape.id]);
        }
    }

    /** Round the edges of a shape to whole canvas pixels. */
    static #settled(shape: CanvasShape): CanvasShape {
        // round the far edges by the place
        const { form } = shape;
        const x = Math.round(shape.x);
        const y = Math.round(shape.y);
        const across = (length: number) => Math.round(shape.x + length) - x;
        const down = (length: number) => Math.round(shape.y + length) - y;
        const endOf = (end: CanvasEnd): CanvasEnd =>
            end.kind === "free"
                ? { kind: "free", point: { x: across(end.point.x), y: down(end.point.y) } }
                : end;

        // round the parts of each kind
        let settled: CanvasForm;
        // an arrow by its ends
        if (form.kind === "arrow") {
            settled = {
                ...form,
                start: endOf(form.start),
                end: endOf(form.end),
            };
        }
        // a text by its width
        else if (form.kind === "text") {
            settled = { ...form, width: across(form.width) };
        }
        // a stroke or a path by its points, a group by its shapes
        else if (form.kind === "stroke" || form.kind === "path" || form.kind === "group") {
            settled = form;
        }
        // a box, note, frame or embed by its box
        else {
            settled = { ...form, width: across(form.width), height: down(form.height) };
        }

        return { ...shape, x, y, form: settled };
    }

    /** Delete shapes and the shapes inside them, freeing the ends of arrows bound to them. */
    remove(identifiers: readonly string[]): void {
        // read the shapes and the shapes inside them
        const children = untrack(this.children);
        const removed = new Set<string>();
        const gather = (id: string): void => {
            removed.add(id);
            for (const child of children.get(id) ?? []) {
                gather(child.id);
            }
        };
        for (const id of identifiers) {
            gather(id);
        }

        // free each staying arrow's ends on removed shapes, at the points they last met
        for (const shape of untrack(this.shapes)) {
            const freed = untrack(() => this.#free(shape, (id) => removed.has(id)));
            if (freed !== shape && !removed.has(shape.id)) {
                this.preview([freed]);
            }
        }

        // remove the shapes with the freed arrows, and drop them from the selection
        this.#write(CanvasChange.of({ updated: this.#edits(), removed: identifiers }));
        if (identifiers.length > 0) {
            this.#setSelection(untrack(this.selection).filter((id) => !removed.has(id)));
            this.#setErasing([]);
        }
    }

    /** Mark a shape for the eraser to remove, by its outermost group, unless it is locked. */
    erase(id: string): void {
        // take the outermost group the shape sits in
        const [shape] = this.#path(id);

        // mark it once
        const erasing = untrack(this.erasing);
        if (shape !== undefined && !shape.isLocked && !erasing.includes(shape.id)) {
            this.#setErasing([...erasing, shape.id]);
        }
    }

    /** Free an arrow's ends bound to some shapes, at the points they meet them, else answer it. */
    #free(shape: CanvasShape, isFreed: (id: string) => boolean): CanvasShape {
        // leave other kinds, and arrows bound elsewhere
        const { form } = shape;
        if (form.kind !== "arrow") {
            return shape;
        }
        const line = this.arrow(shape);
        const origin = this.origin(shape);
        const free = (end: CanvasEnd, at: CanvasPoint): CanvasEnd =>
            end.kind === "bound" && isFreed(end.shape)
                ? { kind: "free", point: { x: at.x - origin.x, y: at.y - origin.y } }
                : end;
        const start = free(form.start, line.start);
        const end = free(form.end, line.end);

        return start === form.start && end === form.end
            ? shape
            : { ...shape, form: { ...form, start, end } };
    }

    /** Read the distance from a press on a handle to the side or corner of the box it moves. */
    handleOffset(box: CanvasBox, side: string, press: CanvasPoint, rotation = 0): CanvasPoint {
        // find the handle on the canvas, turned with its box
        const at = this.toCanvas(press);
        const edge = {
            x: side.endsWith("left") ? box.x : box.x + box.width,
            y: side.startsWith("top") ? box.y : box.y + box.height,
        };

        // measure from the press
        const turned = CanvasState.rotated(edge, CanvasState.center(box), rotation);

        return { x: turned.x - at.x, y: turned.y - at.y };
    }

    /** List the sides of a shape a person draws on from, without those something lies beside. */
    growSides(from: CanvasShape): readonly CanvasSide[] {
        // place a handle beside each side, turned with the shape
        const box = this.box(from);
        const middle = CanvasState.center(box);
        const away = this.#lengthOf(GROW_OFFSET);
        const places: Record<CanvasSide, CanvasPoint> = {
            top: { x: middle.x, y: box.y - away },
            right: { x: box.x + box.width + away, y: middle.y },
            bottom: { x: middle.x, y: box.y + box.height + this.#lengthOf(GROW_OFFSET_BELOW) },
            left: { x: box.x - away, y: middle.y },
        };

        // leave out the places near another shape or an arrow
        const near = this.#lengthOf(CLOSE_DISTANCE);
        const others = this.shapes().filter(
            ({ id, form }) => id !== from.id && form.kind !== "frame" && form.kind !== "group",
        );

        return SIDES.filter((side) => {
            const at = CanvasState.rotated(places[side], middle, from.rotation);

            return !others.some((other) => {
                const { x, y, width, height } = this.bounds(other);
                const wide = {
                    x: x - near,
                    y: y - near,
                    width: width + near * 2,
                    height: height + near * 2,
                };

                return CanvasState.contains(wide, at);
            });
        });
    }

    /** Draft a note dragged from a point to another, with an arrow back to what lies there. */
    draftNote(
        from: CanvasPoint,
        to: CanvasPoint,
        ids: { readonly note: string; readonly arrow: string },
    ): readonly CanvasShape[] {
        // put the middle of the note where the drag ends
        const { width, height } = NOTE_SIZE;
        const note = this.draft("note", {
            x: to.x - width / 2,
            y: to.y - height / 2,
            width,
            height,
        });

        // point from the note to the shape or the point
        const origin = this.startAt(from);
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        const arrow: CanvasDraft = {
            ...origin,
            rotation: 0,
            isLocked: false,
            style: { ...untrack(this.#styles).shape, dash: "solid" },
            label: "",
            form: {
                kind: "arrow",
                start: { kind: "bound", shape: ids.note, anchor: MIDDLE },
                end: this.endAt(origin, from, true),
                bend: Math.round(length * NOTE_BEND),
                route: "arc",
                startHead: "none",
                endHead: "arrow",
            },
        };

        return [
            { ...arrow, id: ids.arrow },
            { ...note, id: ids.note },
        ];
    }

    /** Create a note dragged from a point to another as one change, and write its text. */
    createNote(
        from: CanvasPoint,
        to: CanvasPoint,
        ids: { readonly note: string; readonly arrow: string },
    ): void {
        if (!untrack(() => this.isEditable())) {
            return;
        }
        this.stopFitting();
        const added = this.draftNote(from, to, ids).map((shape) => CanvasState.#settled(shape));
        this.#write(CanvasChange.of({ added }));
        this.edit(ids.note);
    }

    /** Draw a shape like another beside it, joined by an arrow unless both are notes. */
    grow(from: CanvasShape, side: CanvasSide): void {
        // place it a gap away on the side
        const box = untrack(() => this.box(from));
        const isNote = from.form.kind === "note";
        const gap = isNote ? GROW_GAPS.note : GROW_GAPS.arrow;
        const [across, down] = [box.width + gap, box.height + gap];
        const by = {
            top: { x: 0, y: 0 - down },
            right: { x: across, y: 0 },
            bottom: { x: 0, y: down },
            left: { x: 0 - across, y: 0 },
        }[side];
        const id = this.options.newId();
        const next = { ...from, id, label: "", x: from.x + by.x, y: from.y + by.y };
        const added: CanvasShape[] = [next];

        // join them from middle to middle, unless they are notes
        if (!isNote) {
            const { font, text, opacity, stroke } = from.style;
            const style = { ...untrack(this.style), font, text, opacity, stroke };
            added.push({
                id: this.options.newId(),
                parent: from.parent,
                x: from.x,
                y: from.y,
                rotation: 0,
                isLocked: false,
                style: { ...style, dash: "solid" },
                label: "",
                form: {
                    kind: "arrow",
                    start: { kind: "bound", shape: from.id, anchor: MIDDLE },
                    end: { kind: "bound", shape: id, anchor: MIDDLE },
                    bend: 0,
                    route: "arc",
                    startHead: "none",
                    endHead: "arrow",
                },
            });
        }

        // create them as one change, and write the new shape's text
        this.#write(CanvasChange.of({ added }));
        this.edit(id);
    }

    /** Write the note beside a note, creating it where none lies. */
    writeBeside(from: CanvasShape, side: CanvasSide): void {
        // find what lies a note further
        const box = untrack(() => this.box(from));
        const [across, down] = [box.width + GROW_GAPS.note, box.height + GROW_GAPS.note];
        const middle = CanvasState.center(box);
        const at = {
            top: { x: middle.x, y: middle.y - down },
            right: { x: middle.x + across, y: middle.y },
            bottom: { x: middle.x, y: middle.y + down },
            left: { x: middle.x - across, y: middle.y },
        }[side];
        const found = untrack(() => this.shapeAt(at, new Set([from.id])));

        // write on in the note there, else in a new one
        if (found?.form.kind === "note") {
            this.edit(found.id);
        } else {
            this.grow(from, side);
        }
    }

    /** Line the selected shapes up in rows with equal gaps, in the order they lie in. */
    tidy(): void {
        // gather shapes that overlap in height into rows, from the top
        const placed = untrack(() => this.movable(this.selection()))
            .filter((shape) => shape.form.kind !== "arrow")
            .map((shape) => ({ shape, box: untrack(() => this.bounds(shape)) }))
            .toSorted((one, other) => one.box.y - other.box.y);
        const rows: (typeof placed)[] = [];
        for (const each of placed) {
            const row = rows.at(-1);
            const first = row?.[0]?.box;
            if (
                row !== undefined &&
                first !== undefined &&
                each.box.y < first.y + first.height / 2
            ) {
                row.push(each);
            } else {
                rows.push([each]);
            }
        }

        // place each row under the one before, its shapes from the left
        const left = Math.min(...placed.map(({ box }) => box.x));
        let y = placed[0]?.box.y ?? 0;
        const moved = rows.flatMap((row) => {
            // start the row at the left, and the next one under its tallest shape
            let x = left;
            const top = y;
            y += Math.max(...row.map(({ box }) => box.height)) + GROW_GAPS.note;

            return row
                .toSorted((one, other) => one.box.x - other.box.x)
                .map(({ shape, box }) => {
                    // move the shape to the end of the row
                    const by = { x: x - box.x, y: top - box.y };
                    x += box.width + GROW_GAPS.note;

                    return { ...shape, x: shape.x + by.x, y: shape.y + by.y };
                });
        });
        this.preview(moved);
        this.commit();
    }

    /** Handle the action that sets a part of the look, showing a choice a person points at. */
    #handleLook<Inputs extends ActionInputs>(
        part: keyof CanvasStyle,
        styled: Action<Inputs>,
        read: (values: Partial<ValuesOf<Inputs>>) => Partial<CanvasStyle>,
    ): (element: Element) => void {
        return handle(styled, {
            isEnabled: () => this.isEditable() && this.looks()[part].length > 0,
            current: () => this.looks()[part],
            run: ({ values }) => this.restyle(read(values)),
            preview: (values) => {
                this.#previewStyle(read(values));

                return () => this.revert();
            },
        });
    }

    /** Show the selected shapes in another look, until the next commit. */
    #previewStyle(change: Partial<CanvasStyle>): void {
        // change each part on the shapes that draw it
        const parts = new Map<string, CanvasShape>();
        for (const part of CanvasStyle.unwrap().keyof().options) {
            const styled = part in change ? untrack(() => this.styled(part)) : [];
            for (const shape of styled) {
                const { style } = parts.get(shape.id) ?? shape;
                parts.set(shape.id, { ...shape, style: { ...style, [part]: change[part] } });
            }
        }
        this.preview([...parts.values()]);
    }

    /** Set the look of the selected shapes, and of new ones. */
    restyle(change: Partial<CanvasStyle>): void {
        // remember it for new shapes like the selected ones, or like the tool's
        const forms = untrack(this.selection).flatMap(
            (id) => untrack(this.byId).get(id)?.form ?? [],
        );
        const [look = lookOf(untrack(this.tool)), ...others] = new Set(forms.map(lookOfForm));
        this.#restyleNew(change, others.length > 0 ? "shape" : look);

        // set it on the selected shapes
        this.#previewStyle(change);
        this.commit();
    }

    /** Move the selected shapes a step in a direction, in screen pixels at the camera's zoom. */
    nudge(direction: "up" | "down" | "left" | "right", step: "small" | "large"): void {
        // move by the step's pixels in canvas pixels
        const distance = NUDGES[step] / untrack(this.camera).zoom;
        const by = {
            up: { x: 0, y: -distance },
            down: { x: 0, y: distance },
            left: { x: -distance, y: 0 },
            right: { x: distance, y: 0 },
        }[direction];

        // move the picture under edit within its box
        const cropped = untrack(() => this.editingPicture());
        if (cropped !== undefined) {
            this.slide(cropped, by);

            return;
        }

        // else move the selection
        this.move(
            untrack(() => this.movable(this.selection())),
            by,
            true,
        );
        this.commit();
    }

    /** Copy the selected shapes and the shapes inside them, select the copies, and answer them. */
    duplicate(): readonly string[] {
        const roots = untrack(() => this.movable(this.selection()));

        return this.#place(this.#gather(roots), true);
    }

    /** Report whether an unlocked shape is selected, as a copy leaves locked ones out. */
    isCopyable(): boolean {
        return untrack(() => this.movable(this.selection())).length > 0;
    }

    /** Write the selected shapes to a clipboard, answering whether there were any. */
    copy(transfer: Pick<DataTransfer, "setData">): boolean {
        // read the selected shapes and those inside them
        const roots = untrack(() => this.movable(this.selection()));
        if (roots.length === 0) {
            return false;
        }
        const shapes = this.#clip(roots);

        // write the shapes, and their text as plain lines
        const lines = shapes.map((shape) => shape.label).filter((label) => label !== "");
        const text = lines.join("\n");
        const clip = document.createElement("div");
        clip.setAttribute(CLIP_ATTRIBUTE, JSON.stringify({ shapes }));
        clip.textContent = text;
        transfer.setData("text/html", clip.outerHTML);
        transfer.setData("text/plain", text);

        return true;
    }

    /** List the shapes an export takes, back to front: the selected ones, or all without any. */
    exportable(): readonly CanvasShape[] {
        const selection = untrack(this.selection);
        const roots =
            selection.length === 0
                ? (untrack(this.children).get(null) ?? [])
                : this.#ordered().filter(
                      (shape) =>
                          selection.includes(shape.id) &&
                          !untrack(() => this.isWithin(shape, new Set(selection))),
                  );

        return this.#gather(roots);
    }

    /** List every shape in the order they draw in. */
    #ordered(): readonly CanvasShape[] {
        return this.#gather(untrack(this.children).get(null) ?? []);
    }

    /** Write the shapes an export takes as JSON. */
    exported(): string {
        const roots = CanvasState.#roots(this.exportable());

        return JSON.stringify({ shapes: this.#clip(roots) }, null, JSON_INDENT);
    }

    /** Draw the shapes of a canvas's JSON at their places. */
    import(json: string): readonly string[] {
        const clip = CanvasState.clipOf(json);
        if (clip === undefined) {
            throw new TypeError("file is invalid: not the JSON of a canvas");
        }

        return this.#place(clip.shapes, false);
    }

    /** Read a canvas's JSON, absent for other text. */
    static clipOf(text: string): CanvasClip | undefined {
        // read it as JSON, else as other text
        let json: unknown;
        try {
            json = JSON.parse(text);
        } catch {
            return undefined;
        }
        const read = CanvasClip.safeParse(json);

        return read.success ? read.data : undefined;
    }

    /** Copy shapes with the shapes inside them. */
    #clip(roots: readonly CanvasShape[]): CanvasShape[] {
        // gather them with the shapes inside them
        const shapes = this.#gather(roots);
        const copied = new Set(shapes.map((shape) => shape.id));
        const isRoot = new Set(roots.map((shape) => shape.id));

        // free arrow ends bound outside them
        return shapes.map((shape) => {
            const freed = untrack(() => this.#free(shape, (id) => !copied.has(id)));
            const origin = untrack(() => this.origin(shape));

            return isRoot.has(shape.id) ? { ...freed, parent: null, ...origin } : freed;
        });
    }

    /** Press the pen at a canvas point, adding a corner or closing the path at its first one. */
    pen(point: CanvasPoint): void {
        // start a path in the frame there
        const sketch = untrack(this.sketch);
        if (sketch === undefined) {
            const from = { x: Math.round(point.x), y: Math.round(point.y) };
            const start = this.startAt(from);
            const path = new CanvasPath([CanvasPath.corner({ x: 0, y: 0 })], false);
            this.#setSketch({ start, from, path });
            return;
        }

        // close it at its first point, else go on from the last one
        const at = { x: point.x - sketch.from.x, y: point.y - sketch.from.y };
        const isClosing =
            sketch.path.nodes.length > 1 && Math.hypot(at.x, at.y) < this.#lengthOf(CLOSE_DISTANCE);
        this.#setSketch({
            ...sketch,
            path: isClosing ? sketch.path.close() : sketch.path.add(CanvasPath.corner(at)),
        });
    }

    /** Pull the curve through the point the pen pressed last, the first one's while it closes. */
    pullPen(point: CanvasPoint): void {
        // leave a pen without a path alone
        const sketch = untrack(this.sketch);
        if (sketch === undefined) {
            return;
        }

        // pull the curve both ways, the point in the middle
        const { path, from } = sketch;
        const index = path.isClosed ? 0 : path.nodes.length - 1;
        const node = present(path.nodes[index], "the point the pen pressed");
        const after = {
            x: point.x - from.x - node.place.x,
            y: point.y - from.y - node.place.y,
        };
        const smooth = CanvasPath.smooth(node.place, after);
        const next = path.isClosed ? { ...node, before: smooth.before } : smooth;
        this.#setSketch({ ...sketch, path: path.with(index, next) });
    }

    /** Release the pen, ending a path it closed. */
    liftPen(): void {
        if (untrack(this.sketch)?.path.isClosed === true) {
            this.finishPath();
        }
    }

    /** Create the path the pen drew, or drop one of a single point. */
    finishPath(): void {
        // take the path from the pen
        const sketch = untrack(this.sketch);
        this.#setSketch(undefined);
        if (sketch === undefined) {
            return;
        }

        // drop the second point of a double click, which lies on the first
        const [last, before] = sketch.path.nodes.toReversed();
        const isRepeated =
            last !== undefined &&
            before !== undefined &&
            !sketch.path.isClosed &&
            Math.hypot(last.place.x - before.place.x, last.place.y - before.place.y) <
                this.#lengthOf(REPEAT_DISTANCE);
        const path = isRepeated ? sketch.path.without(sketch.path.nodes.length - 1) : sketch.path;
        if (path.nodes.length < 2) {
            return;
        }

        // create it as one shape
        const { start } = sketch;
        this.finish();
        this.create({
            id: this.options.newId(),
            ...start,
            rotation: 0,
            isLocked: false,
            style: untrack(this.style),
            label: "",
            form: { kind: "path", nodes: path.numbers(), isClosed: path.isClosed },
        });
    }

    /** Read the path a person edits the points of. */
    editingPath(): { readonly shape: CanvasShape; readonly path: CanvasPath } | undefined {
        const id = this.editing();
        const shape = id === undefined ? undefined : this.byId().get(id);

        return shape?.form.kind === "path"
            ? { shape, path: CanvasPath.of(shape.form.nodes, shape.form.isClosed) }
            : undefined;
    }

    /** Read the picture a person crops. */
    editingPicture(): CanvasPicture | undefined {
        const id = this.editing();

        return this.pictures().find(({ shape }) => shape.id === id);
    }

    /** Draw the laser pointer's points, none once they faded. */
    point(trail: readonly LaserPoint[]): void {
        this.#setTrail(trail);
    }

    /** Follow the pointer over the canvas and the shape below it, null once it leaves. */
    hover(at: CanvasPoint | null, shape?: string): void {
        this.#setPointer(at);
        this.#setPointed(shape);
    }

    /** Pick a point of the path under edit, none for undefined. */
    pickNode(index: number | undefined): void {
        this.#setNode(index);
    }

    /** Show a path with other points. */
    reshape(shape: CanvasShape, path: CanvasPath): void {
        if (shape.form.kind === "path") {
            const { isClosed } = path;
            this.preview([{ ...shape, form: { ...shape.form, nodes: path.numbers(), isClosed } }]);
        }
    }

    /** Take the picked point out of the path under edit, and the path with its last two. */
    removeNode(): void {
        // read the path and the point
        const shaped = untrack(() => this.editingPath());
        const index = untrack(this.node);
        if (shaped === undefined || index === undefined) {
            return;
        }

        // leave the path without the point, or remove one that would be a point
        const { shape, path } = shaped;
        this.#setNode(undefined);
        if (path.nodes.length > 2) {
            this.reshape(shape, path.without(index));
            this.commit();
        } else {
            this.remove([shape.id]);
        }
    }

    /** Read a distance on screen in canvas pixels. */
    #lengthOf(pixels: number): number {
        return pixels / untrack(this.camera).zoom;
    }

    /** Go back to selecting after a shape is drawn, unless the tool is locked. */
    finish(): void {
        if (!untrack(this.isToolLocked)) {
            this.use("select");
        }
    }

    /** List the shapes whose text a person looks for, from the top down, none for no text. */
    search(typed: string): readonly CanvasShape[] {
        // match the words as every search does
        const search = Search.of(typed);
        const found = search.isEmpty
            ? []
            : this.shapes().filter(({ label }) => search.isIn([label]));

        // read them as a page is, by where each stands on the canvas
        return found
            .map((shape) => ({ shape, box: this.bounds(shape) }))
            .toSorted((one, other) => one.box.y - other.box.y || one.box.x - other.box.x)
            .map(({ shape }) => shape);
    }

    /** Read the canvas point in the middle of the view. */
    middle(): CanvasPoint {
        const view = untrack(this.view);

        return this.toCanvas({ x: view.width / 2, y: view.height / 2 });
    }

    /** Draw copied shapes, linked objects or text, answering whether it drew any. */
    paste(transfer: Pick<DataTransfer, "getData">): boolean {
        // place copied shapes or pasted JSON
        const text = transfer.getData("text/plain").trim();
        const html = new DOMParser().parseFromString(transfer.getData("text/html"), "text/html");
        const copied = html.querySelector(`[${CLIP_ATTRIBUTE}]`)?.getAttribute(CLIP_ATTRIBUTE);
        const clip = CanvasState.clipOf(copied ?? text);
        if (clip !== undefined) {
            this.#place(clip.shapes, true);

            return true;
        }
        // embed the objects of copied links as cards
        const lines = text === "" ? [] : text.split(LINES);
        const linked = lines.flatMap((line) => ObjectPath.from(line) ?? []);
        if (lines.length > 0 && linked.length === lines.length) {
            this.embed(
                linked.map((object) => ({ object, ...EMBED_CARD })),
                this.middle(),
            );

            return true;
        }
        // write text in a text shape in the middle of the view
        else if (text !== "") {
            const middle = this.middle();
            const draft = untrack(() => this.draft("text", middle));
            const id = this.options.newId();
            const added = [CanvasState.#settled({ ...draft, id, label: text })];
            this.#write(CanvasChange.of({ added }));
            this.#setSelection([id]);

            return true;
        }

        return false;
    }

    /** Gather some shapes, each before the shapes inside it. */
    #gather(roots: readonly CanvasShape[]): CanvasShape[] {
        const children = untrack(this.children);
        const gather = (shape: CanvasShape): CanvasShape[] => [
            shape,
            ...(children.get(shape.id) ?? []).flatMap(gather),
        ];

        return roots.flatMap(gather);
    }

    /** Create copies of shapes, those at the top shifted past the shapes there if asked. */
    #place(shapes: readonly CanvasShape[], isShifted: boolean): readonly string[] {
        // shift the roots past the copies already there
        const roots = CanvasState.#roots(shapes);
        const shift = isShifted ? this.#shift(roots, COPY_OFFSET) : 0;

        // copy the roots there, the others where they stood in their copied parent
        const isRoot = new Set(roots.map((shape) => shape.id));

        return this.#create(
            shapes.map((shape) =>
                isRoot.has(shape.id) ? { ...shape, x: shape.x + shift, y: shape.y + shift } : shape,
            ),
            this.naming(),
        );
    }

    /** Read how far shapes shift from a start until none stands where a shape does. */
    #shift(shapes: readonly Pick<CanvasShape, "parent" | "x" | "y">[], start: number): number {
        // step on while one of their places has a shape
        const placed = new Set(
            untrack(this.shapes).map(({ parent, x, y }) => JSON.stringify([parent, x, y])),
        );
        let shift = start;
        while (
            shapes.some(({ parent, x, y }) =>
                placed.has(JSON.stringify([parent, x + shift, y + shift])),
            )
        ) {
            shift += COPY_OFFSET;
        }

        return shift;
    }

    /** Read a function that identifies the copy of each shape. */
    naming(): (id: string) => string {
        // create each identifier at its first use
        const copies = new Map<string, string>();

        return (id) => {
            const copy = copies.get(id) ?? this.options.newId();
            copies.set(id, copy);

            return copy;
        };
    }

    /** Create copies of shapes where they stand, select those at the top and answer them. */
    #create(shapes: readonly CanvasShape[], nameOf: (id: string) => string): readonly string[] {
        // write the copies as one change
        const added = CanvasState.#copied(shapes, nameOf).map((copy) => CanvasState.#settled(copy));
        this.#write(CanvasChange.of({ added }));

        // select the roots' copies
        const selected = CanvasState.#roots(shapes).map((shape) => nameOf(shape.id));
        this.#setSelection(selected);

        return selected;
    }

    /** List the shapes whose parents are not among them. */
    static #roots(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
        const listed = new Set(shapes.map((shape) => shape.id));

        return shapes.filter((shape) => shape.parent === null || !listed.has(shape.parent));
    }

    /** Copy shapes under new names, parents before their shapes and arrows bound to the copies. */
    static #copied(
        shapes: readonly CanvasShape[],
        nameOf: (id: string) => string,
    ): readonly CanvasShape[] {
        // copy arrows last, as they refer to the others
        const copies = new Map(shapes.map((shape) => [shape.id, nameOf(shape.id)]));
        const ordered = [
            ...shapes.filter((shape) => shape.form.kind !== "arrow"),
            ...shapes.filter((shape) => shape.form.kind === "arrow"),
        ];

        return ordered.map((shape) => ({
            ...shape,
            id: nameOf(shape.id),
            parent: shape.parent === null ? null : (copies.get(shape.parent) ?? shape.parent),
            form: CanvasState.#rebound(shape.form, copies),
        }));
    }

    /** Embed another object in a picture's place, showing the whole of it. */
    replace(id: string, object: ObjectReference): void {
        const shape = untrack(this.byId).get(id);
        if (shape?.form.kind === "embed") {
            const form = { ...shape.form, object, crop: ImageCrop.whole };
            this.preview([{ ...shape, form }]);
            this.commit();
        }
    }

    /** Embed objects in a row from a point on the canvas, selecting them. */
    embed(embeds: readonly CanvasEmbed[], at: CanvasPoint): readonly string[] {
        // center the row on the point, each embed a gap after the one before
        const width = embeds.reduce((sum, each) => sum + each.width + EMBED_GAP, -EMBED_GAP);
        let left = at.x - width / 2;
        const added = embeds.map((each) => {
            // put each in the frame its middle lands in
            const box = {
                x: Math.round(left),
                y: Math.round(at.y - each.height / 2),
                width: each.width,
                height: each.height,
            };
            left += each.width + EMBED_GAP;
            const draft = untrack(() => this.draft("box", box));

            return {
                ...draft,
                id: this.options.newId(),
                form: {
                    kind: "embed" as const,
                    ...each,
                    radius: EMBED_RADIUS,
                    crop: ImageCrop.whole,
                    isMirrored: false,
                    ...ImageAdjustment.none,
                },
            };
        });

        // shift them past the shapes already there
        const shift = this.#shift(added, 0);
        const shifted = added.map((each) => ({ ...each, x: each.x + shift, y: each.y + shift }));
        this.#write(CanvasChange.of({ added: shifted }));

        // select the embeds
        const ids = shifted.map((shape) => shape.id);
        this.#setSelection(ids);

        return ids;
    }

    /** Gather the selected shapes of one parent into a new group in their place, selecting it. */
    group(): void {
        // take two or more shapes of one parent
        const roots = untrack(() => this.movable(this.selection()));
        const [first] = roots;
        if (first === undefined || !untrack(() => this.isGroupable(roots))) {
            return;
        }

        // create the group at the top left of their boxes, in their parent
        const box = CanvasState.union(roots.map((shape) => untrack(() => this.box(shape))));
        const parent = first.parent === null ? undefined : untrack(this.byId).get(first.parent);
        const base = parent === undefined ? { x: 0, y: 0 } : untrack(() => this.origin(parent));
        const x = Math.round(box.x - base.x);
        const y = Math.round(box.y - base.y);
        const id = this.options.newId();
        const added = [
            {
                id,
                parent: first.parent,
                x,
                y,
                rotation: 0,
                isLocked: false,
                style: first.style,
                label: "",
                form: { kind: "group" as const },
            },
        ];

        // draw the group where the topmost of them drew
        const chosen = new Set(roots.map((shape) => shape.id));
        const siblings = untrack(this.children).get(first.parent) ?? [];
        const top = siblings.findLastIndex((shape) => chosen.has(shape.id));
        const after = siblings.slice(0, top).findLast((shape) => !chosen.has(shape.id));
        const moves = [{ id, after: after?.id ?? null }];

        // move the shapes into it where they stood, in one change, and select it
        this.preview(
            roots.map((shape) => ({ ...shape, parent: id, x: shape.x - x, y: shape.y - y })),
        );
        this.#write(CanvasChange.of({ added, updated: this.#edits(), moves }));
        this.#setSelection([id]);
    }

    /** Decide whether shapes make a group: two or more in one parent. */
    isGroupable(shapes: readonly CanvasShape[]): boolean {
        const [first] = shapes;

        return (
            first !== undefined &&
            shapes.length > 1 &&
            shapes.every((shape) => shape.parent === first.parent)
        );
    }

    /** Break the selected groups up into their shapes, in their places, selecting the shapes. */
    ungroup(): void {
        // move each group's shapes out to its parent, where they stood
        const groups = untrack(() => this.movable(this.selection())).filter(
            (shape) => shape.form.kind === "group",
        );
        const children = untrack(this.children);
        const freed = groups.flatMap((group) =>
            (children.get(group.id) ?? []).map((child) => ({
                ...child,
                parent: group.parent,
                x: child.x + group.x,
                y: child.y + group.y,
            })),
        );
        this.preview(freed);

        // delete the empty groups in the same change, and select their shapes
        const removed = groups.map((group) => group.id);
        this.#write(CanvasChange.of({ updated: this.#edits(), removed }));
        if (groups.length > 0) {
            this.#setSelection(freed.map((shape) => shape.id));
        }
    }

    /** Lock the selected shapes, or unlock them once all are locked. */
    lock(): void {
        // lock all unless all are locked
        const byId = untrack(this.byId);
        const shapes = untrack(this.selection).flatMap((id) => byId.get(id) ?? []);
        const isLocked = !shapes.every((shape) => shape.isLocked);
        this.preview(shapes.map((shape) => ({ ...shape, isLocked })));
        this.commit();
    }

    /** Line the selected shapes up along an edge or middle of the box around them. */
    align(alignment: "left" | "center" | "right" | "top" | "middle" | "bottom"): void {
        // read the box around the shapes that move
        const shapes = untrack(() => this.movable(this.selection()));
        const around = untrack(() => this.selected(shapes.map((shape) => shape.id)));
        if (around === undefined) {
            return;
        }

        // move each by the gap between its line and the box's
        const share = { left: 0, center: 0.5, right: 1, top: 0, middle: 0.5, bottom: 1 }[alignment];
        const axis =
            alignment === "left" || alignment === "center" || alignment === "right" ? "x" : "y";
        const size = axis === "x" ? "width" : "height";
        for (const shape of shapes) {
            const box = untrack(() => this.bounds(shape));
            const gap = around[axis] + around[size] * share - (box[axis] + box[size] * share);
            untrack(() => this.move([shape], { x: 0, y: 0, [axis]: gap }, true));
        }
        this.commit();
    }

    /** Spread the selected shapes out with equal gaps along an axis, the outer ones staying. */
    distribute(axis: "horizontal" | "vertical"): void {
        // order the shapes along the axis
        const along = axis === "horizontal" ? "x" : "y";
        const size = axis === "horizontal" ? "width" : "height";
        const placed = untrack(() => this.movable(this.selection()))
            .map((shape) => ({ shape, box: untrack(() => this.bounds(shape)) }))
            .toSorted((one, other) => one.box[along] - other.box[along]);
        const first = placed[0];
        const last = placed.at(-1);
        if (first === undefined || last === undefined || placed.length < 3) {
            return;
        }

        // place each after the one before it, one gap on
        const span = last.box[along] + last.box[size] - first.box[along];
        const filled = placed.reduce((sum, { box }) => sum + box[size], 0);
        const gap = (span - filled) / (placed.length - 1);
        let next = first.box[along];
        for (const { shape, box } of placed) {
            const shift = next - box[along];
            untrack(() => this.move([shape], { x: 0, y: 0, [along]: shift }, true));
            next += box[size] + gap;
        }
        this.commit();
    }

    /** List the movable selected shapes whose sides swap, none of them a picture. */
    #swappable() {
        return this.movable(this.selection())
            .filter(isSwappable)
            .filter(({ id }) => this.options.images?.has(id) !== true);
    }

    /** Swap the width and height of the selected shapes, each at its top left corner. */
    swapSides(): void {
        this.preview(
            untrack(() => this.#swappable()).map((shape) => {
                const { width, height } = shape.form;

                return { ...shape, form: { ...shape.form, width: height, height: width } };
            }),
        );
        this.commit();
    }

    /** List the pictures of the movable selected shapes. */
    pictures(): CanvasPicture[] {
        return this.movable(this.selection()).flatMap((shape) => {
            const size = this.options.images?.get(shape.id);
            const { form } = shape;

            return size === undefined || form.kind !== "embed"
                ? []
                : [new CanvasPicture(shape, form, this.box(shape), size)];
        });
    }

    /** Cut a picture by a side or corner dragged to a canvas point, until the person finishes. */
    crop(picture: CanvasPicture, side: CanvasHandle, point: CanvasPoint): void {
        // turn the point into the shape's own frame
        const middle = CanvasState.center(picture.box);
        const local = CanvasState.rotated(point, middle, -picture.shape.rotation);
        this.preview([this.#cropped(picture, picture.cut(side, local))]);
    }

    /** Move a picture within its box by canvas pixels, until the person finishes. */
    slide(picture: CanvasPicture, by: CanvasPoint): void {
        const local = CanvasState.rotated(by, { x: 0, y: 0 }, -picture.shape.rotation);
        this.preview([this.#cropped(picture, picture.slide(local))]);
    }

    /** Light and color the selected pictures, until the next commit. */
    adjust(change: Partial<ImageAdjustment>): void {
        this.preview(
            untrack(() => this.pictures()).map(({ shape, form }) => ({
                ...shape,
                form: { ...form, ...change },
            })),
        );
    }

    /** List the movable selected shapes with corners to round: straight outlines and embeds. */
    cornered(): CanvasShape[] {
        return this.movable(this.selection()).filter(({ form }) => isCorneredForm(form));
    }

    /** Read how round the corners of the first of those shapes are. */
    radius(): number {
        return (
            this.movable(this.selection()).flatMap(({ form }) =>
                isCorneredForm(form) ? [form.radius] : [],
            )[0] ?? 0
        );
    }

    /** Round the corners of the selected shapes, until the next commit. */
    round(radius: number): void {
        this.preview(
            untrack(() => this.movable(this.selection())).flatMap((shape) =>
                isCorneredForm(shape.form) ? [{ ...shape, form: { ...shape.form, radius } }] : [],
            ),
        );
    }

    /** Show the whole of the selected pictures, at the scale they are. */
    uncrop(): void {
        this.preview(
            untrack(() => this.pictures()).map((each) =>
                this.#cropped(each, { box: each.whole, crop: ImageCrop.whole }),
            ),
        );
        this.commit();
    }

    /** Give a shape a crop of its picture. */
    #cropped(picture: CanvasPicture, { box, crop }: CanvasCrop): CanvasShape {
        const { width, height } = box;
        const form = { ...picture.form, crop, width, height };

        return this.#boxed({ ...picture.shape, form }, picture.box, box);
    }

    /** Place a shape at a box in its own frame, turned around the middle of the one before. */
    #boxed(shape: CanvasShape, before: CanvasBox, after: CanvasBox): CanvasShape {
        // turn the new middle back to the canvas
        const middle = CanvasState.center(before);
        const turned = CanvasState.rotated(CanvasState.center(after), middle, shape.rotation);

        // keep its place within its parent
        return {
            ...shape,
            x: shape.x + (turned.x - after.width / 2 - before.x),
            y: shape.y + (turned.y - after.height / 2 - before.y),
        };
    }

    /** Decide whether shapes keep their ratio: with Shift, or a picture among them without it. */
    isProportional(shapes: readonly CanvasShape[], isShifted: boolean): boolean {
        return shapes.some(({ id }) => this.options.images?.has(id) === true) !== isShifted;
    }

    /** Give the selected pictures one canvas pixel for each of theirs, around their middles. */
    resetPictureSize(): void {
        this.preview(
            untrack(() => this.pictures()).map((each) => {
                // measure its crop, around the middle of its box
                const { box, size } = each;
                const { crop } = each.form;
                const width = size.width * crop.width;
                const height = size.height * crop.height;
                const x = box.x + (box.width - width) / 2;
                const y = box.y + (box.height - height) / 2;

                return this.#cropped(each, { box: { x, y, width, height }, crop });
            }),
        );
        this.commit();
    }

    /** Mirror the selection across the middle of its box, with the shapes inside it. */
    flip(axis: "horizontal" | "vertical"): void {
        // take the movable selection and the middle of its box
        const selection = untrack(this.selection);
        const roots = untrack(() => this.movable(selection));
        const around = untrack(() => this.selected(selection));
        if (roots.length === 0 || around === undefined) {
            return;
        }
        const middle = CanvasState.center(around);
        const isLevel = axis === "horizontal";
        const shapes = untrack(() => this.#gather(roots));
        const flipped = new Set(shapes.map((shape) => shape.id));

        // mirror points, box offsets and shares, and arrow ends by subtracting from zero, which avoids negative zero
        const mirror = (point: CanvasPoint): CanvasPoint =>
            isLevel
                ? { x: 2 * middle.x - point.x, y: point.y }
                : { x: point.x, y: 2 * middle.y - point.y };
        const turn = (offset: CanvasPoint): CanvasPoint =>
            isLevel ? { x: 0 - offset.x, y: offset.y } : { x: offset.x, y: 0 - offset.y };
        const shares = (anchor: CanvasPoint): CanvasPoint =>
            isLevel ? { x: 1 - anchor.x, y: anchor.y } : { x: anchor.x, y: 1 - anchor.y };
        const end = (each: CanvasEnd): CanvasEnd =>
            each.kind === "free"
                ? { kind: "free", point: turn(each.point) }
                : flipped.has(each.shape)
                  ? { ...each, anchor: shares(each.anchor) }
                  : each;

        // place each shape anew on the canvas, a sized one by its middle, others by their origin
        const placed = new Map<string, CanvasPoint>();
        for (const shape of shapes) {
            const box = untrack(() => this.box(shape));
            const center = mirror(CanvasState.center(box));
            placed.set(
                shape.id,
                CanvasState.isSized(shape)
                    ? { x: center.x - box.width / 2, y: center.y - box.height / 2 }
                    : mirror(untrack(() => this.origin(shape))),
            );
        }

        // keep each place within its parent, and mirror each form
        this.preview(
            shapes.map((shape) => {
                // read the new place against the parent's
                const to = present(placed.get(shape.id), `the place of '${shape.id}'`);
                const parent = shape.parent === null ? undefined : placed.get(shape.parent);
                const origin = untrack(() => this.origin(shape));
                const at =
                    parent === undefined
                        ? { x: shape.x + to.x - origin.x, y: shape.y + to.y - origin.y }
                        : { x: to.x - parent.x, y: to.y - parent.y };

                // mirror a stroke's points, a path, an arrow's ends and bend, and a picture
                const { form } = shape;
                const mirrored: CanvasForm =
                    form.kind === "path"
                        ? {
                              ...form,
                              nodes: CanvasPath.of(form.nodes, form.isClosed)
                                  .scale(turn({ x: 1, y: 1 }))
                                  .numbers(),
                          }
                        : form.kind === "stroke"
                          ? {
                                ...form,
                                points: form.points.map((value, index) =>
                                    index % 3 === (isLevel ? 0 : 1) ? 0 - value : value,
                                ),
                            }
                          : form.kind === "arrow"
                            ? {
                                  ...form,
                                  start: end(form.start),
                                  end: end(form.end),
                                  bend: 0 - form.bend,
                              }
                            : isPictureForm(form)
                              ? { ...form, isMirrored: !form.isMirrored }
                              : form;

                // turn a picture half around to mirror it top to bottom
                const isPicture = this.options.images?.has(shape.id) === true;
                const isTurned = isPicture && !isLevel;
                const rotation = (isTurned ? Math.PI : 0) - shape.rotation;

                return { ...shape, ...at, rotation, form: mirrored };
            }),
        );
        this.commit();
    }

    /** Move the selected shapes forward or back among their siblings in the drawing order. */
    arrange(order: "forward" | "backward" | "front" | "back"): void {
        // reorder the shapes of each parent with selected ones
        const selected = new Set(untrack(this.selection));
        const children = untrack(this.children);
        const moves: CanvasMove[] = [];
        for (const siblings of children.values()) {
            // place the selected siblings anew, the others staying in their order
            const isSelected = (shape: CanvasShape) => selected.has(shape.id);
            if (!siblings.some(isSelected)) {
                continue;
            }
            const next = CanvasState.#arranged(siblings, isSelected, order);

            // tell the owner each selected one whose sibling before it changed or moved itself
            const moved = new Set<string>();
            for (const [index, shape] of next.entries()) {
                const after = next[index - 1]?.id ?? null;
                const before = siblings[siblings.indexOf(shape) - 1]?.id ?? null;
                const isShifted = after !== before || (after !== null && moved.has(after));
                if (isSelected(shape) && isShifted) {
                    moved.add(shape.id);
                    moves.push({ id: shape.id, after });
                }
            }
        }

        // tell the owner every move as one change
        this.#write(CanvasChange.of({ moves }));
    }

    /** Report whether a dragged box is large enough for a shape. */
    static isDrawn(box: CanvasBox): boolean {
        return Math.max(box.width, box.height) > LEAST_SIDE;
    }

    /** Read a new shape of a tool's kind over a dragged box, or a click's default size. */
    draft(tool: "box" | "note" | "text" | "frame", box: CanvasBox | CanvasPoint): CanvasDraft {
        // span a dragged box, and center the default size on a click
        const size = tool === "frame" ? untrack(() => this.#newFrameSize()) : SIZES[tool];
        const placed =
            "width" in box
                ? {
                      ...box,
                      width: Math.max(LEAST_SIDE, box.width),
                      height: Math.max(LEAST_SIDE, box.height),
                  }
                : { x: box.x - size.width / 2, y: box.y - size.height / 2, ...size };

        // put it in the frame its middle lands in
        const frame =
            tool === "frame" ? undefined : this.frameAt(CanvasState.center(placed), new Set());
        const base = frame === undefined ? { x: 0, y: 0 } : this.origin(frame);
        const form: CanvasForm =
            tool === "text"
                ? { kind: "text", width: placed.width }
                : tool === "box"
                  ? {
                        kind: "box",
                        width: placed.width,
                        height: placed.height,
                        outline: untrack(this.outline),
                        radius: CORNER_RADIUS,
                    }
                  : { kind: tool, width: placed.width, height: placed.height };

        return {
            parent: frame?.id ?? null,
            x: placed.x - base.x,
            y: placed.y - base.y,
            rotation: 0,
            isLocked: false,
            // center a box's text, and start a note's or a text's at the top
            style: {
                ...untrack(tool === "note" ? () => this.#styles().note : this.style),
                align: tool === "box" ? "center" : "start",
                verticalAlign: tool === "box" ? "middle" : "top",
            },
            label: "",
            form,
        };
    }

    /** Read the size a click gives a new frame. */
    #newFrameSize(): Pick<CanvasBox, "width" | "height"> {
        // find the picked choice
        const size = this.frameSize();
        const choice =
            size === undefined ? undefined : this.options.frameSizes?.definition.choices[size];
        if (choice === undefined) {
            return SIZES.frame;
        }

        // read its size
        const { width, height } = FrameValues.parse(choice.values).form;

        return { width, height };
    }

    /** Move shapes from where they stood by a distance, settling each in the frame it lands in. */
    move(from: readonly CanvasShape[], by: CanvasPoint, isSettled: boolean): void {
        const moved = new Set(from.map((shape) => shape.id));
        this.preview(from.map((shape) => this.#moved(shape, by, isSettled, moved)));
    }

    /** Show copies of shapes moved by a distance, the shapes staying where they stood. */
    previewCopies(
        from: readonly CanvasShape[],
        by: CanvasPoint,
        nameOf: (id: string) => string,
    ): void {
        const moved = from.map((shape) => this.#moved(shape, by, false, new Set()));
        this.preview(CanvasState.#copied(this.#gather(moved), nameOf));
    }

    /** Create copies of shapes moved by a distance, settle each in its frame and select them. */
    moveCopies(
        from: readonly CanvasShape[],
        by: CanvasPoint,
        nameOf: (id: string) => string,
    ): void {
        const moved = from.map((shape) => this.#moved(shape, by, true, new Set()));
        this.#create(this.#gather(moved), nameOf);
    }

    /** Move a shape within its parent, or once settled into the frame its middle lands in. */
    #moved(
        shape: CanvasShape,
        by: CanvasPoint,
        isSettled: boolean,
        besides: ReadonlySet<string>,
    ): CanvasShape {
        // move it within its parent
        const shifted = { ...shape, x: shape.x + by.x, y: shape.y + by.y };
        if (!isSettled || shape.form.kind === "frame") {
            return shifted;
        }

        // keep it in its group
        const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);
        if (parent !== undefined && parent.form.kind === "group") {
            return shifted;
        }

        // find its middle there, from where it shows with the shapes in it
        const absolute = this.origin(shifted);
        const shown = this.byId().get(shape.id) ?? shape;
        const place = this.origin(shown);
        const center = CanvasState.center(this.box(shown));
        const middle = {
            x: center.x + absolute.x - place.x,
            y: center.y + absolute.y - place.y,
        };

        // move it into the frame its middle lands in, or out to the top
        const frame = this.frameAt(middle, besides);
        const base = frame === undefined ? { x: 0, y: 0 } : this.origin(frame);

        return {
            ...shifted,
            parent: frame?.id ?? null,
            x: absolute.x - base.x,
            y: absolute.y - base.y,
        };
    }

    /** Bend an arrow so its middle follows a drag, straight again near its line. */
    bend(arrow: CanvasShape, by: CanvasPoint): void {
        // leave shapes without a bend alone
        const { form } = arrow;
        if (form.kind !== "arrow") {
            return;
        }

        // measure the drag across the line between the ends' middles
        const { across } = this.#aim(arrow, form);
        const bend = form.bend + by.x * across.x + by.y * across.y;
        const isStraight = Math.abs(bend) * untrack(this.camera).zoom < STRAIGHT_DISTANCE;
        this.preview([{ ...arrow, form: { ...form, bend: isStraight ? 0 : Math.round(bend) } }]);
    }

    /** Turn shapes from where they stood by an angle around a canvas point. */
    rotate(from: readonly CanvasShape[], around: CanvasPoint, angle: number): void {
        this.preview(
            from.map((shape) => {
                // turn the points of a stroke or a path, which have no box of their own
                const { form } = shape;
                if (form.kind === "stroke" || form.kind === "path") {
                    const origin = this.origin(shape);
                    const start = CanvasState.rotated(origin, around, angle);
                    const turned =
                        form.kind === "stroke"
                            ? { ...form, points: CanvasState.#turned(form.points, 3, angle) }
                            : { ...form, nodes: CanvasState.#turned(form.nodes, 2, angle) };

                    return {
                        ...shape,
                        x: shape.x + start.x - origin.x,
                        y: shape.y + start.y - origin.y,
                        form: turned,
                    };
                }

                // carry its middle around the point, and turn it by the angle
                const middle = CanvasState.center(this.box(shape));
                const moved = CanvasState.rotated(middle, around, angle);

                return {
                    ...shape,
                    x: shape.x + (moved.x - middle.x),
                    y: shape.y + (moved.y - middle.y),
                    rotation: CanvasState.#normal(shape.rotation + angle),
                };
            }),
        );
    }

    /** Turn the points that start each run of some numbers around their origin. */
    static #turned(numbers: readonly number[], run: number, angle: number): readonly number[] {
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

        return numbers.map((value, index) => {
            // turn the first two numbers of a run, and keep the others
            const [x, y] =
                index % run === 0
                    ? [value, numbers[index + 1] ?? 0]
                    : [numbers[index - 1] ?? 0, value];

            return index % run === 0
                ? x * cos - y * sin
                : index % run === 1
                  ? x * sin + y * cos
                  : value;
        });
    }

    /** Decide whether a shape is drawn in a box of its own size, which a person resizes. */
    static isSized(shape: CanvasShape): boolean {
        return SIZED_KINDS.has(shape.form.kind);
    }

    /** Decide whether a person turns a shape: one drawn in a box of its own, or by its points. */
    static isRotatable(shape: CanvasShape): boolean {
        return ROTATABLE_KINDS.has(shape.form.kind);
    }

    /** Resize a shape by a side or corner, to where it goes in the shape's own frame. */
    resize(
        shape: CanvasShape,
        side: CanvasHandle,
        point: CanvasPoint,
        how: { readonly isProportional: boolean; readonly isCentered: boolean },
    ): void {
        // size the box
        const before = this.box(shape);
        const sized = CanvasState.sized(before, side, point, how.isProportional, how.isCentered);

        // place it, at a text's own height
        const { form } = shape;
        const after = form.kind === "text" ? { ...sized, height: before.height } : sized;
        const { width, height } = after;
        const placed = this.#boxed(shape, before, after);
        if (form.kind === "text") {
            this.preview([{ ...placed, form: { ...form, width } }]);
        } else if (
            form.kind === "box" ||
            form.kind === "note" ||
            form.kind === "frame" ||
            form.kind === "embed"
        ) {
            this.preview([{ ...placed, form: { ...form, width, height } }]);
        }
    }

    /** Scale shapes from the box around them before to the box a handle drags it to. */
    scale(
        from: readonly CanvasShape[],
        before: CanvasBox,
        side: CanvasHandle,
        point: CanvasPoint,
        isProportional: boolean,
        isCentered: boolean,
    ): void {
        // size the box, keeping a flat side flat
        const after = CanvasState.sized(before, side, point, isProportional, isCentered);
        const factor = {
            x: before.width === 0 ? 1 : after.width / before.width,
            y: before.height === 0 ? 1 : after.height / before.height,
        };

        // read the shapes in each group at the start, as the ones shown are scaled already
        const started = this.#gesture?.shapes ?? untrack(this.#stored);
        const children = Map.groupBy(started.values(), (shape) => shape.parent);

        // place each shape where its place falls in the new box, and scale its size and parts
        const placed = (at: CanvasPoint): CanvasPoint => ({
            x: after.x + (at.x - before.x) * factor.x,
            y: after.y + (at.y - before.y) * factor.y,
        });
        this.preview(
            from.flatMap((shape) => {
                // carry a turned shape by its middle, others by their origin
                const scaled = CanvasState.#scaled(shape, factor);
                const box = this.box(shape);
                const isTurned = shape.rotation !== 0;
                const at = isTurned ? CanvasState.center(box) : this.origin(shape);
                const to = placed(at);
                const size = this.box({ ...scaled, parent: null, x: 0, y: 0 });
                const shift = isTurned
                    ? { x: to.x - size.width / 2 - box.x, y: to.y - size.height / 2 - box.y }
                    : { x: to.x - at.x, y: to.y - at.y };

                return [
                    { ...scaled, x: shape.x + shift.x, y: shape.y + shift.y },
                    ...CanvasState.#scaledInside(shape, factor, children),
                ];
            }),
        );
    }

    /** Scale the shapes inside a group with it, each within its parent. */
    static #scaledInside(
        shape: CanvasShape,
        factor: CanvasPoint,
        children: ReadonlyMap<string | null, readonly CanvasShape[]>,
    ): CanvasShape[] {
        // scale a group's shapes, and theirs, leaving a frame's where they are
        if (shape.form.kind !== "group") {
            return [];
        }

        return (children.get(shape.id) ?? []).flatMap((child) => [
            { ...CanvasState.#scaled(child, factor), x: child.x * factor.x, y: child.y * factor.y },
            ...CanvasState.#scaledInside(child, factor, children),
        ]);
    }

    /** Scale the parts of a shape's form, its place left to the caller. */
    static #scaled(shape: CanvasShape, factor: CanvasPoint): CanvasShape {
        // scale a box's sides, a text's width, a stroke's points and an arrow's free ends
        const { form } = shape;
        const end = (each: CanvasEnd): CanvasEnd =>
            each.kind === "free"
                ? {
                      kind: "free",
                      point: { x: each.point.x * factor.x, y: each.point.y * factor.y },
                  }
                : each;
        if (
            form.kind === "box" ||
            form.kind === "note" ||
            form.kind === "frame" ||
            form.kind === "embed"
        ) {
            const width = Math.max(LEAST_SIDE, form.width * factor.x);
            const height = Math.max(LEAST_SIDE, form.height * factor.y);

            return { ...shape, form: { ...form, width, height } };
        } else if (form.kind === "text") {
            return {
                ...shape,
                form: { ...form, width: Math.max(LEAST_SIDE, form.width * factor.x) },
            };
        } else if (form.kind === "stroke") {
            const points = form.points.map((value, index) =>
                index % 3 === 0 ? value * factor.x : index % 3 === 1 ? value * factor.y : value,
            );

            return { ...shape, form: { ...form, points } };
        } else if (form.kind === "path") {
            const path = CanvasPath.of(form.nodes, form.isClosed).scale(factor);

            return { ...shape, form: { ...form, nodes: path.numbers() } };
        } else if (form.kind === "arrow") {
            const bend = form.bend * Math.sqrt(factor.x * factor.y);

            return {
                ...shape,
                form: { ...form, start: end(form.start), end: end(form.end), bend },
            };
        }

        return shape;
    }

    /** Size a box by dragging a handle to a point, keeping its ratio or its middle if asked. */
    static sized(
        before: CanvasBox,
        side: CanvasHandle,
        point: CanvasPoint,
        isProportional: boolean,
        isCentered: boolean,
    ): CanvasBox {
        // move the sides at the handle, both ways from the middle, keeping the least side
        const right = before.x + before.width;
        const bottom = before.y + before.height;
        const middle = CanvasState.center(before);
        const spanOf = (from: number, center: number, to: number): number =>
            Math.max(LEAST_SIDE, isCentered ? 2 * (to - center) : to - from);
        let width = side.endsWith("right")
            ? spanOf(before.x, middle.x, point.x)
            : side.endsWith("left")
              ? spanOf(-right, -middle.x, -point.x)
              : before.width;
        let height = side.startsWith("bottom")
            ? spanOf(before.y, middle.y, point.y)
            : side.startsWith("top")
              ? spanOf(-bottom, -middle.y, -point.y)
              : before.height;

        // keep the ratio, by the side moved or the one of a corner that grew the most
        const isLevel = side === "left" || side === "right";
        const isUpright = side === "top" || side === "bottom";
        const isScaled = isProportional && before.width > 0 && before.height > 0;
        if (isScaled) {
            const ratio = before.width / before.height;
            if (isLevel || (!isUpright && width / height > ratio)) {
                height = width / ratio;
            } else {
                width = height * ratio;
            }
        }

        // grow around the middle where the handle moves no side, else away from the sides across
        const x =
            isCentered || (isScaled && isUpright)
                ? middle.x - width / 2
                : side.endsWith("left")
                  ? right - width
                  : before.x;
        const y =
            isCentered || (isScaled && isLevel)
                ? middle.y - height / 2
                : side.startsWith("top")
                  ? bottom - height
                  : before.y;

        return { x, y, width, height };
    }

    /** Read an arrow's end at a point: bound to the shape there, or free beside its other end. */
    endAt(
        arrow: Pick<CanvasShape, "parent" | "x" | "y"> & { readonly id?: string },
        point: CanvasPoint,
        isExact: boolean,
        other?: CanvasEnd,
    ): CanvasEnd {
        // bind to the shape under the point, besides the arrow itself
        const besides = new Set(arrow.id === undefined ? [] : [arrow.id]);
        const under = this.shapeAt(point, besides);

        // bind an inexact end within an arrow's gap of a shape too, as a bound arrow stops there
        const beside = isExact
            ? undefined
            : this.#bindable(besides).findLast((shape) => this.#isNear(shape, point));
        const target = under ?? beside;

        // leave an inexact end free at its other end's shape, as both would meet in the middle
        const isMet = !isExact && other?.kind === "bound" && other.shape === target?.id;
        if (target !== undefined && !isMet) {
            // bind to the exact place in the shape's own frame, else to its middle
            const box = this.box(target);
            const at = CanvasState.rotated(point, CanvasState.center(box), -target.rotation);
            const share = {
                x: box.width === 0 ? 0.5 : (at.x - box.x) / box.width,
                y: box.height === 0 ? 0.5 : (at.y - box.y) / box.height,
            };

            return { kind: "bound", shape: target.id, anchor: isExact ? share : MIDDLE };
        }
        const parent = arrow.parent === null ? undefined : this.byId().get(arrow.parent);
        const base = parent === undefined ? { x: 0, y: 0 } : this.origin(parent);

        return {
            kind: "free",
            point: { x: point.x - base.x - arrow.x, y: point.y - base.y - arrow.y },
        };
    }

    // ================================================================================
    // Plane geometry
    // ================================================================================

    /** Order siblings with the selected ones moved forward, back, or to an end. */
    static #arranged(
        siblings: readonly CanvasShape[],
        isSelected: (shape: CanvasShape) => boolean,
        order: "forward" | "backward" | "front" | "back",
    ): CanvasShape[] {
        // move the selected to an end, keeping the order within each part
        const chosen = siblings.filter(isSelected);
        const others = siblings.filter((shape) => !isSelected(shape));
        if (order === "front") {
            return [...others, ...chosen];
        } else if (order === "back") {
            return [...chosen, ...others];
        }

        // swap each selected past the next unselected one in the direction
        const next = [...siblings];
        const step = order === "forward" ? 1 : -1;
        const indices = next.map((_shape, index) => index);
        for (const index of step === 1 ? indices.toReversed() : indices) {
            const shape = next[index];
            const neighbor = next[index + step];
            if (
                shape !== undefined &&
                neighbor !== undefined &&
                isSelected(shape) &&
                !isSelected(neighbor)
            ) {
                next[index] = neighbor;
                next[index + step] = shape;
            }
        }

        return next;
    }

    /** Bind a copied arrow's ends to the copies of the shapes they bind to. */
    static #rebound(form: CanvasForm, copies: ReadonlyMap<string, string>): CanvasForm {
        // leave other kinds as they are
        if (form.kind !== "arrow") {
            return form;
        }
        const rebind = (end: CanvasEnd): CanvasEnd =>
            end.kind === "bound" ? { ...end, shape: copies.get(end.shape) ?? end.shape } : end;

        return { ...form, start: rebind(form.start), end: rebind(form.end) };
    }

    /** Read an angle in [−π, π): a half turn back the least, short of a half turn on. */
    static #normal(angle: number): number {
        const turn = 2 * Math.PI;
        const within = (((angle + Math.PI) % turn) + turn) % turn;

        return within - Math.PI;
    }

    /** Round an angle to the step a held Shift snaps to. */
    static stepped(angle: number): number {
        return Math.round(angle / ANGLE_STEP) * ANGLE_STEP;
    }

    /** Turn a point around another by an angle, in radians clockwise on screen. */
    static rotated(point: CanvasPoint, around: CanvasPoint, angle: number): CanvasPoint {
        // rotate the offset from the point turned around
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const dx = point.x - around.x;
        const dy = point.y - around.y;

        return { x: around.x + dx * cos - dy * sin, y: around.y + dx * sin + dy * cos };
    }

    /** Read the box around a box turned about a point by an angle in radians. */
    static turn(box: CanvasBox, around: CanvasPoint, angle: number): CanvasBox {
        // take the box itself at no turn, else the box around its turned corners
        if (angle === 0) {
            return box;
        }
        const corners = [
            { x: box.x, y: box.y },
            { x: box.x + box.width, y: box.y },
            { x: box.x + box.width, y: box.y + box.height },
            { x: box.x, y: box.y + box.height },
        ];

        return CanvasState.around(
            corners.map((corner) => CanvasState.rotated(corner, around, angle)),
        );
    }

    /** Read the lines a text's words wrap to at a width, times the height of a line. */
    static textHeight(text: string, width: number, size: CanvasStyle["text"]): number {
        // count the letters a line has room for at the size
        const share = TEXT_SIZES[size] / TEXT_SIZES.medium;
        const perLine = Math.max(1, Math.floor(width / (LETTER_WIDTH * share)));
        const lines = text
            .split("\n")
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);

        return Math.max(1, lines) * TEXT_SIZES[size] * TEXT_LINE;
    }

    /** Grow a note or box to fit its text's height, never below its own. */
    static grow(shape: CanvasShape, height: number): CanvasShape {
        // leave other kinds, and boxes their text fits
        const { form } = shape;
        if ((form.kind !== "note" && form.kind !== "box") || height <= form.height) {
            return shape;
        }

        return { ...shape, form: { ...form, height: Math.ceil(height) } };
    }

    /** Read the box around some points. */
    static around(points: readonly CanvasPoint[]): CanvasBox {
        // span the least and most coordinates
        const xs = points.map((point) => point.x);
        const ys = points.map((point) => point.y);
        const x = Math.min(...xs);
        const y = Math.min(...ys);

        return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
    }

    /** Read the box around some boxes. */
    static union(boxes: readonly CanvasBox[]): CanvasBox {
        return CanvasState.around(
            boxes.flatMap((box) => [
                { x: box.x, y: box.y },
                { x: box.x + box.width, y: box.y + box.height },
            ]),
        );
    }

    /** Read a point, or a box's middle. */
    static center(at: CanvasPoint | CanvasBox): CanvasPoint {
        return "width" in at ? { x: at.x + at.width / 2, y: at.y + at.height / 2 } : at;
    }

    /** Decide whether two boxes, or the lack of one, are the same. */
    static isSame(one: CanvasBox | undefined, other: CanvasBox | undefined): boolean {
        return one === undefined || other === undefined
            ? one === other
            : one.x === other.x &&
                  one.y === other.y &&
                  one.width === other.width &&
                  one.height === other.height;
    }

    /** Decide whether a box holds a point. */
    static contains(box: CanvasBox, point: CanvasPoint): boolean {
        return (
            point.x >= box.x &&
            point.x <= box.x + box.width &&
            point.y >= box.y &&
            point.y <= box.y + box.height
        );
    }

    /** Decide whether two boxes share any point. */
    static overlaps(first: CanvasBox, second: CanvasBox): boolean {
        return (
            first.x <= second.x + second.width &&
            second.x <= first.x + first.width &&
            first.y <= second.y + second.height &&
            second.y <= first.y + first.height
        );
    }

    /** Decide whether an anchor is a shape's middle, where an arrow points at the shape itself. */
    static isCentered(anchor: CanvasPoint): boolean {
        return anchor.x === 0.5 && anchor.y === 0.5;
    }

    /** Find where a line from a box's middle toward a point leaves its outline, plus a gap. */
    static edge(box: CanvasBox, toward: CanvasPoint, outline: CanvasOutline): CanvasPoint {
        // walk from the middle toward the point
        const middle = CanvasState.center(box);
        const dx = toward.x - middle.x;
        const dy = toward.y - middle.y;
        const length = Math.hypot(dx, dy);
        if (length === 0) {
            return middle;
        }

        // stop past the outline by the gap, short of the point itself
        const direction = { x: dx / length, y: dy / length };
        const extent = Math.min(length, Outline.extent(box, direction, outline) + ARROW_GAP);

        return { x: middle.x + direction.x * extent, y: middle.y + direction.y * extent };
    }

    /** Read the outline an arrow meets on a shape, a box's own, else its box's rectangle. */
    static #outline(shape: CanvasShape): CanvasOutline {
        return shape.form.kind === "box" ? shape.form.outline : "rectangle";
    }
}

/** The canvas around its parts. */
export const CanvasContext = createContext<CanvasState | null>(null);

/** Read the canvas around a part, refusing a part outside one. */
export function useCanvas(): CanvasState {
    const canvas = useContext(CanvasContext);
    if (canvas === null) {
        throw new TypeError("a canvas part needs a canvas around it");
    }

    return canvas;
}
