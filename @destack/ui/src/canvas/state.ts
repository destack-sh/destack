import { SwatchName } from "@destack/style";
import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { placeItems } from "../action/place.ts";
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
    alignShapes,
    arrangeShapes,
    distributeShapes,
    editShape,
    flipShapes,
    groupShapes,
    lockShapes,
    nudgeShapes,
    ungroupShapes,
    useTool,
} from "./action.ts";
import {
    type Accessor,
    action,
    createContext,
    createMemo,
    createOptimistic,
    createSignal,
    flush,
    handle,
    untrack,
    useContext,
} from "@destack/view";

/** The least zoom, a tenth, where a wall of diagrams fits one screen. */
const LEAST_ZOOM = 0.1;

/** The most zoom, eight times, where a person places the ends of a small arrow. */
const MOST_ZOOM = 8;

/** The step of the zoom buttons and keys, a quarter more or less each press. */
const ZOOM_STEP = 1.25;

/** The zoom a wheel's pixel gives with Control or a pinch, as in common canvas tools. */
const WHEEL_ZOOM = 0.01;

/** The canvas pixels a resize leaves on a shape's shortest side. */
const LEAST_SIDE = 8;

/** The canvas pixels an arrow stops short of a shape it points at. */
const ARROW_GAP = 8;

/** The halvings that cut a bent arrow at an outline, to a millionth of its curve. */
const CUT_STEPS = 20;

/** The canvas pixels of one line of a shape's text. */
const LINE_HEIGHT = 24;

/** The canvas pixels one letter of a shape's text takes on average, at its size. */
const LETTER_WIDTH = 8.5;

/** The screen pixels around the shapes a fit leaves free. */
const FIT_MARGIN = 64;

/** The most of a view's side a fit leaves free, a tenth, for views as small as a card. */
const FIT_SHARE = 0.1;

/** The size a click gives each kind of new shape, in canvas pixels. */
const SIZES = {
    box: { width: 160, height: 96 },
    note: { width: 200, height: 200 },
    text: { width: 240, height: LINE_HEIGHT },
    frame: { width: 480, height: 320 },
} as const;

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

/** The kinds a person turns: those drawn in a box of their own. */
const ROTATABLE_KINDS: ReadonlySet<CanvasForm["kind"]> = new Set(["box", "note", "text", "embed"]);

/** The kinds drawn in a box of their own size, which a person resizes rather than scales. */
const SIZED_KINDS: ReadonlySet<CanvasForm["kind"]> = new Set([
    "box",
    "note",
    "frame",
    "embed",
    "text",
]);

/** The spaces a canvas's exported JSON indents by, so people read and edit it. */
const JSON_INDENT = 2;

/** The clipboard type of copied shapes, with the shapes inside them. */
const CLIP_TYPE = "application/x-destack-canvas";

/** The look of new shapes until a person picks another. */
const FIRST_STYLE: CanvasStyle = {
    color: "foreground",
    fill: "none",
    dash: "solid",
    stroke: "medium",
    text: "medium",
};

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
        /** The swatch it is drawn in. */
        color: SwatchName,
        /** How much of its swatch fills it. */
        fill: schema.enum(["none", "semi", "solid"]),
        /** How its edge is drawn. */
        dash: schema.enum(["solid", "dashed", "dotted"]),
        /** How thick its edge is. */
        stroke: schema.enum(["small", "medium", "large"]),
        /** How large its text is. */
        text: schema.enum(["small", "medium", "large", "huge"]),
    })
    .readonly();
/** How a shape is drawn. */
export type CanvasStyle = schema.Infer<typeof CanvasStyle>;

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
export const CanvasOutline = schema.enum(["rectangle", "ellipse", "diamond", "triangle", "cloud"]);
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
    /** The shift that snaps the box, zero on an axis without a line in reach. */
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
        .object({ kind: schema.literal("frame"), width: schema.number(), height: schema.number() })
        .readonly(),
    schema
        .object({
            kind: schema.literal("embed"),
            width: schema.number(),
            height: schema.number(),
            object: ObjectReference,
        })
        .readonly(),
    schema.object({ kind: schema.literal("group") }).readonly(),
]);
/** A shape's kind, and what that kind draws. */
export type CanvasForm = schema.Infer<typeof CanvasForm>;

/** An object to embed and the size it shows at, as an embed's form gives them. */
export type CanvasEmbed = Omit<Extract<CanvasForm, { readonly kind: "embed" }>, "kind">;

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

/** A write of one shape to a canvas's owner, which the canvas shows until the write settles. */
type CanvasWrite =
    | { readonly kind: "set"; readonly id: string; readonly shape: CanvasShape }
    | { readonly kind: "remove"; readonly id: string };

/** One gesture's writes to a canvas's shapes, which their owner applies as one. */
export interface CanvasChange {
    /** The shapes drawn, parents before the shapes inside them and arrows last. */
    readonly added: readonly CanvasShape[];
    /** The shapes edited. */
    readonly updated: readonly CanvasShape[];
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
    "draw",
    "highlighter",
    "eraser",
    "frame",
] as const;

/** The tools that only look around a canvas, the ones it offers while read only. */
const VIEW_TOOLS: ReadonlySet<CanvasTool> = new Set(["select", "hand"]);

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

/** The shapes of a canvas, and what it tells their owner. */
export interface CanvasOptions {
    /** The shapes, back to front. */
    readonly shapes: readonly CanvasShape[];
    /** The name its exported files take, such as its title. */
    readonly name: string;
    /** Create the identifier of a new shape. */
    readonly newId: () => string;
    /** Apply one gesture's change as one write, the canvas read only without it. */
    readonly onShapesChange?: ((change: CanvasChange) => PromiseLike<unknown>) | undefined;
    /** Tell the owner the shapes a person selects, as they change. */
    readonly onShapeSelect?: (identifiers: readonly string[]) => void;
}

/** The shapes of a canvas as a person sees and edits them, with the camera and the tool. */
export class CanvasState {
    /** The options. */
    readonly options: CanvasOptions;
    /** The shapes as they stand, a person's edits in flight over the owner's. */
    readonly shapes: Accessor<readonly CanvasShape[]>;
    /** The shapes by identifier. */
    readonly byId: Accessor<ReadonlyMap<string, CanvasShape>>;
    /** The shapes in each parent, null for the top. */
    readonly children: Accessor<ReadonlyMap<string | null, readonly CanvasShape[]>>;
    /** Where the canvas stands on screen. */
    readonly camera: Accessor<CanvasCamera>;
    /** What a press does. */
    readonly tool: Accessor<CanvasTool>;
    /** The selected shapes' identifiers. */
    readonly selection: Accessor<readonly string[]>;
    /** The shape whose text a person edits. */
    readonly editing: Accessor<string | undefined>;
    /** The box a person drags out to select, in canvas pixels. */
    readonly marquee: Accessor<CanvasBox | undefined>;
    /** The look new shapes take. */
    readonly style: Accessor<CanvasStyle>;
    /** The size of the viewport in screen pixels. */
    readonly view: Accessor<CanvasBox>;
    /** The lines the shapes a person moves snap to. */
    readonly guides: Accessor<readonly CanvasGuide[]>;
    /** The shapes the eraser passed over, which its release removes. */
    readonly erasing: Accessor<readonly string[]>;
    /** The shapes a person edits in flight, which the next commit settles. */
    readonly #edits = new Map<string, CanvasShape>();
    /** Show the shapes in flight. */
    readonly #showEdits: (edits: ReadonlyMap<string, CanvasShape>) => void;
    /** The last write of each shape to the owner, shown until the write settles. */
    readonly #writes: Accessor<ReadonlyMap<string, CanvasWrite>>;
    /** Tell the owner a change, shown until the write settles. */
    readonly #tell: (change: CanvasChange) => Promise<void>;
    /** Whether the camera shows the shapes yet: after their first fit, or a person's move. */
    #isPlaced = false;
    /** Whether a person moved the camera, which stops a resize from fitting the shapes again. */
    #isMoved = false;
    /** Set the camera. */
    readonly #setCamera: (camera: CanvasCamera) => void;
    /** Set the tool. */
    readonly #setTool: (tool: CanvasTool) => void;
    /** Set the selection. */
    readonly #setSelection: (selection: readonly string[]) => void;
    /** Set the shapes the eraser passed over. */
    readonly #setErasing: (erasing: readonly string[]) => void;
    /** Set the shape whose text a person edits. */
    readonly #setEditing: (editing: string | undefined) => void;
    /** Set the selecting box. */
    readonly #setMarquee: (marquee: CanvasBox | undefined) => void;
    /** Set the look new shapes take. */
    readonly #setStyle: (style: CanvasStyle) => void;
    /** Set the size of the viewport. */
    readonly #setView: (view: CanvasBox) => void;
    /** Set the lines the moved shapes snap to. */
    readonly #setGuides: (guides: readonly CanvasGuide[]) => void;

    /** Follow a canvas's shapes. */
    constructor(options: CanvasOptions) {
        // keep the camera, tool, selection and edits in flight here, the shapes with the owner
        const owned = { ownedWrite: true };
        const [edits, showEdits] = createSignal<ReadonlyMap<string, CanvasShape>>(new Map(), owned);
        const [writes, setWrites] = createOptimistic<ReadonlyMap<string, CanvasWrite>>(new Map());
        const [camera, setCamera] = createSignal<CanvasCamera>({ x: 0, y: 0, zoom: 1 }, owned);
        const [tool, setTool] = createSignal<CanvasTool>("select", owned);
        const [selection, setSelection] = createSignal<readonly string[]>([], owned);
        const [editing, setEditing] = createSignal<string | undefined>(undefined, owned);
        const [marquee, setMarquee] = createSignal<CanvasBox | undefined>(undefined, owned);
        const [style, setStyle] = createSignal<CanvasStyle>(FIRST_STYLE, owned);
        const [view, setView] = createSignal<CanvasBox>({ x: 0, y: 0, width: 0, height: 0 }, owned);
        const [guides, setGuides] = createSignal<readonly CanvasGuide[]>([], owned);
        const [erasing, setErasing] = createSignal<readonly string[]>([], owned);
        this.options = options;
        this.camera = camera;
        this.tool = tool;
        this.selection = selection;
        this.editing = editing;
        this.marquee = marquee;
        this.style = style;
        this.view = view;
        this.guides = guides;
        this.erasing = erasing;
        this.#showEdits = (next) => void showEdits(next);
        this.#writes = writes;
        this.#tell = action(function* (change: CanvasChange) {
            // show each shape written over the ones before, until the write settles
            const { added, updated, removed } = change;
            setWrites((before) => {
                // set the added and updated shapes, then mark the removed ones
                const next = new Map(before);
                for (const shape of [...added, ...updated]) {
                    next.set(shape.id, { kind: "set", id: shape.id, shape });
                }
                for (const id of removed) {
                    next.set(id, { kind: "remove", id });
                }

                return next;
            });
            yield options.onShapesChange?.(change);
        });
        this.#setCamera = (next) => void setCamera(next);
        this.#setTool = (next) => void setTool(next);
        this.#setSelection = (next) => {
            // tell the owner a selection that changed
            const current = untrack(selection);
            const isSame =
                next.length === current.length && next.every((id, index) => id === current[index]);
            if (!isSame) {
                setSelection(next);
                options.onShapeSelect?.(next);
            }
        };
        this.#setEditing = (next) => void setEditing(next);
        this.#setMarquee = (next) => void setMarquee(next);
        this.#setStyle = (next) => void setStyle(next);
        this.#setView = (next) => void setView(next);
        this.#setGuides = (next) => void setGuides(next);
        this.#setErasing = (next) => void setErasing(next);

        // read the shapes with the edits in flight over them, and index them
        this.shapes = createMemo(() => {
            // lay the edits in flight over the writes, over the owner's shapes
            const written = [...writes().values()];
            const shapes = new Map([
                ...written.flatMap((write) =>
                    write.kind === "set" ? [[write.id, write.shape] as const] : [],
                ),
                ...edits(),
            ]);
            const removals = new Set(
                written
                    .filter((write) => write.kind === "remove" && !edits().has(write.id))
                    .map(({ id }) => id),
            );
            const owners = options.shapes.filter((shape) => !removals.has(shape.id));
            const known = new Set(owners.map((shape) => shape.id));
            const added = [...shapes.values()].filter(
                (shape) => !known.has(shape.id) && !removals.has(shape.id),
            );

            return [...owners.map((shape) => shapes.get(shape.id) ?? shape), ...added];
        });
        this.byId = createMemo(() => new Map(this.shapes().map((shape) => [shape.id, shape])));
        this.children = createMemo(() => {
            const grouped = new Map<string | null, CanvasShape[]>();
            for (const shape of this.shapes()) {
                grouped.set(shape.parent, [...(grouped.get(shape.parent) ?? []), shape]);
            }

            return grouped;
        });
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
                height: CanvasState.textHeight(shape.label, form.width),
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
        // take the box around a group's shapes
        else {
            const inside = (this.children().get(shape.id) ?? []).map((child) => this.box(child));

            return inside.length === 0 ? { x, y, width: 0, height: 0 } : CanvasState.union(inside);
        }
    }

    /** Read the box a shape covers on the canvas once turned, around its turned corners. */
    bounds(shape: CanvasShape): CanvasBox {
        // take the box of a shape at no turn, else the box around its turned corners
        const box = this.box(shape);
        if (shape.rotation === 0) {
            return box;
        }
        const middle = CanvasState.center(box);
        const corners = [
            { x: box.x, y: box.y },
            { x: box.x + box.width, y: box.y },
            { x: box.x + box.width, y: box.y + box.height },
            { x: box.x, y: box.y + box.height },
        ];

        return CanvasState.around(
            corners.map((corner) => CanvasState.rotated(corner, middle, shape.rotation)),
        );
    }

    /** Read an arrow's ends, the middle its label sits on, and the corners an elbow turns at. */
    arrow(shape: CanvasShape): CanvasLine {
        // read each end where it stands: a point from the arrow, or a share of a shape's box
        const { form } = shape;
        if (form.kind !== "arrow") {
            throw new TypeError(`shape '${shape.id}' is invalid: not an arrow`);
        }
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
        const length = Math.hypot(toCenter.x - fromCenter.x, toCenter.y - fromCenter.y) || 1;
        const across = {
            x: -(toCenter.y - fromCenter.y) / length,
            y: (toCenter.x - fromCenter.x) / length,
        };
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
        // reach the side, adding the gap only for a shape
        const reach = (axis === "x" ? box.width : box.height) / 2;
        const gap = reach === 0 ? 0 : ARROW_GAP;

        return axis === "x"
            ? { x: center.x + sign * (reach + gap), y: center.y }
            : { x: center.x, y: center.y + sign * (reach + gap) };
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
        const extent = CanvasState.extent(box, direction, CanvasState.#outline(shape));

        return distance < extent + ARROW_GAP;
    }

    /** Find the topmost shape an arrow binds to at a canvas point, besides some shapes. */
    shapeAt(point: CanvasPoint, besides: ReadonlySet<string>): CanvasShape | undefined {
        return this.shapes().findLast((shape) => {
            const { kind } = shape.form;
            const isBindable = kind !== "arrow" && kind !== "stroke" && kind !== "group";

            return (
                isBindable && !besides.has(shape.id) && CanvasState.contains(this.box(shape), point)
            );
        });
    }

    /** Find the frame a shape sits in, the innermost one, through its groups. */
    frameOf(shape: CanvasShape): CanvasShape | undefined {
        const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);

        return parent === undefined || parent.form.kind === "frame" ? parent : this.frameOf(parent);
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

        // fit again only once placed, as the shapes may not have arrived
        if (this.#isPlaced && !this.#isMoved) {
            this.fit(view);
        }
    }

    /** Move the camera by screen pixels. */
    pan(by: CanvasPoint): void {
        // move it as the person asks, which ends fitting on resize
        const camera = untrack(this.camera);
        this.#isPlaced = true;
        this.#isMoved = true;
        this.#setCamera({ ...camera, x: camera.x + by.x, y: camera.y + by.y });
    }

    /** Zoom by a factor around a screen point, the viewport's center by default. */
    zoomBy(factor: number, around?: CanvasPoint): void {
        // scale the camera around the point
        const camera = untrack(this.camera);
        const view = untrack(this.view);
        const point = around ?? { x: view.width / 2, y: view.height / 2 };
        const zoom = Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, camera.zoom * factor));
        const scale = zoom / camera.zoom;
        this.#isPlaced = true;
        this.#isMoved = true;
        this.#setCamera({
            x: point.x - (point.x - camera.x) * scale,
            y: point.y - (point.y - camera.y) * scale,
            zoom,
        });
    }

    /** Zoom by a wheel's turn around a screen point. */
    wheel(delta: number, around: CanvasPoint): void {
        this.zoomBy(Math.exp(-delta * WHEEL_ZOOM), around);
    }

    /** Zoom one step in or out. */
    step(direction: 1 | -1): void {
        this.zoomBy(direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP);
    }

    /** Whether a person styles shapes: some selected, or a drawing tool in hand. */
    isStyling(): boolean {
        const tool = this.tool();

        return this.selection().length > 0 || (tool !== "select" && tool !== "hand");
    }

    /** Fit the shapes until the camera shows them, as they may arrive after the view has a size. */
    place(): void {
        if (!this.#isPlaced) {
            this.fit();
        }
    }

    /** Fit every shape in a view, the viewport's by default, at most at their own size. */
    fit(view: CanvasBox = untrack(this.view)): void {
        // center the camera when there is nothing to fit
        const top = untrack(this.children).get(null) ?? [];
        if (top.length === 0 || view.width === 0) {
            this.#setCamera({ x: view.width / 2, y: view.height / 2, zoom: 1 });
            return;
        }
        this.show(CanvasState.union(top.map((shape) => untrack(() => this.bounds(shape)))), view);
    }

    /** Move the camera to show a box in the middle of the view, no closer than its own size. */
    show(box: CanvasBox, view: CanvasBox = untrack(this.view)): void {
        // leave a margin a small view can spare
        this.#isPlaced = true;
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

    /** Whether a person may change the shapes: only with an owner to tell. */
    isEditable(): boolean {
        return this.options.onShapesChange !== undefined;
    }

    /** List the tools the canvas offers, only the viewing ones while read only. */
    tools(): readonly CanvasTool[] {
        return this.isEditable()
            ? CANVAS_TOOLS
            : CANVAS_TOOLS.filter((tool) => VIEW_TOOLS.has(tool));
    }

    /** Pick what a press does, keeping the selection. */
    use(tool: CanvasTool): void {
        this.#setTool(tool);
        this.#setEditing(undefined);
    }

    /** Select some shapes, or add them to the selection, answering the selection. */
    select(identifiers: readonly string[], isAdded = false): readonly string[] {
        // add to the selection, or replace it
        const current = untrack(this.selection);
        const next = isAdded
            ? [...current, ...identifiers.filter((id) => !current.includes(id))]
            : identifiers;
        this.#setSelection(next);
        if (!next.includes(untrack(this.editing) ?? "")) {
            this.#setEditing(undefined);
        }

        // draw new shapes in the look of a lone selected shape
        const [lone] = next;
        const shape =
            next.length === 1 && lone !== undefined ? untrack(this.byId).get(lone) : undefined;
        if (shape !== undefined) {
            this.#setStyle(shape.style);
        }

        return next;
    }

    /** Show the box a person drags out, and select the top shapes it touches. */
    drag(marquee: CanvasBox | undefined, isAdded: boolean, before: readonly string[]): void {
        this.#setMarquee(marquee);
        if (marquee !== undefined) {
            const touched = (untrack(this.children).get(null) ?? [])
                .filter((shape) =>
                    CanvasState.overlaps(
                        untrack(() => this.bounds(shape)),
                        marquee,
                    ),
                )
                .map((shape) => shape.id);
            this.#setSelection(isAdded ? [...new Set([...before, ...touched])] : touched);
        }
    }

    /** Prepare a gesture's snapping to the edges and middles of shapes besides some. */
    snapper(besides: ReadonlySet<string>): (box: CanvasBox) => CanvasSnap {
        // read the boxes of the shapes to snap to once: drawn in a box or by a pen, outside those moved
        const { zoom } = untrack(this.camera);
        const reach = SNAP_DISTANCE / zoom;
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

        return (box) => CanvasState.#snap(box, others, reach, tolerance);
    }

    /** Snap a box to the nearest lines of others in reach, with the lines it meets. */
    static #snap(
        box: CanvasBox,
        others: readonly CanvasBox[],
        reach: number,
        tolerance: number,
    ): CanvasSnap {
        // shift each axis by the nearest line in reach
        const shiftOf = (axis: "x" | "y"): number => {
            // find the nearest pair of lines
            const lines = CanvasState.#lines(box, axis);
            let best = 0;
            let distance = reach;
            for (const other of others) {
                for (const line of CanvasState.#lines(other, axis)) {
                    for (const own of lines) {
                        if (Math.abs(line - own) < distance) {
                            distance = Math.abs(line - own);
                            best = line - own;
                        }
                    }
                }
            }

            return distance < reach ? best : 0;
        };
        const by = { x: shiftOf("x"), y: shiftOf("y") };
        const moved = { ...box, x: box.x + by.x, y: box.y + by.y };

        // draw a line along each of the moved box's lines another box meets, across both
        const guides = (["x", "y"] as const).flatMap((axis) => {
            const cross = axis === "x" ? "y" : "x";
            const size = axis === "x" ? "height" : "width";

            return CanvasState.#lines(moved, axis).flatMap((at) => {
                const met = others.filter((other) =>
                    CanvasState.#lines(other, axis).some((line) => Math.abs(line - at) < tolerance),
                );
                const ends = [moved, ...met].flatMap((each) => [
                    each[cross],
                    each[cross] + each[size],
                ]);

                return met.length === 0
                    ? []
                    : [{ axis, at, from: Math.min(...ends), to: Math.max(...ends) }];
            });
        });

        return { by, guides };
    }

    /** Show the lines the moved shapes snap to, none once the gesture ends. */
    showGuides(guides: readonly CanvasGuide[]): void {
        this.#setGuides(guides);
    }

    /** Start or stop editing a shape's text. */
    edit(id: string | undefined): void {
        this.#setEditing(id);
        if (id !== undefined) {
            this.#setSelection([id]);
        }
    }

    /** List what handles the canvas's actions, for its element's `ref`. */
    handleActions(): ((element: Element) => void)[] {
        // run an action on the selection, enabled while there is one outside a text editor
        const isSelected = () =>
            untrack(this.selection).length > 0 && untrack(this.editing) === undefined;
        const isEditable = (id: string | undefined) => {
            const shape = id === undefined ? undefined : untrack(this.byId).get(id);

            return shape !== undefined && !["stroke", "group", "embed"].includes(shape.form.kind);
        };

        return [
            // give the selection to the actions on it
            placeItems({ targets: () => this.selection() }),

            // pick the tool, and leave the selection, then the tool
            handle(useTool, {
                run: ({ values }) => {
                    // take only a tool the canvas offers
                    if (this.tools().includes(values.tool)) {
                        this.use(values.tool);
                    }
                },
            }),
            handle(clearSelection, {
                isEnabled: () =>
                    untrack(this.selection).length > 0 || untrack(this.tool) !== "select",
                run: () => {
                    // leave the selection, else go back to selecting
                    if (untrack(this.selection).length > 0) {
                        this.select([]);
                    } else {
                        this.use("select");
                    }
                },
            }),

            // select every shape at the top, and write a lone shape's text
            handle(selectAll, {
                run: () =>
                    void this.select((untrack(this.children).get(null) ?? []).map(({ id }) => id)),
            }),
            handle(editShape, {
                isEnabled: () =>
                    untrack(this.selection).length === 1 && isEditable(untrack(this.selection)[0]),
                run: () => this.edit(untrack(this.selection)[0]),
            }),

            // move, copy, order and delete the selection
            handle(nudgeShapes, {
                isEnabled: isSelected,
                run: ({ values }) => this.nudge(values.direction, values.step),
            }),
            handle(duplicateItems, {
                isEnabled: () => isSelected() && this.options.onShapesChange !== undefined,
                run: () => void this.duplicate(),
            }),
            handle(arrangeShapes, {
                isEnabled: () => isSelected() && this.options.onShapesChange !== undefined,
                run: ({ values }) => this.arrange(values.order),
            }),
            handle(removeItems, {
                isEnabled: () => isSelected() && this.options.onShapesChange !== undefined,
                run: () => this.remove(untrack(this.selection)),
            }),

            // group, lock and line up the selection
            handle(groupShapes, {
                isEnabled: () =>
                    isSelected() &&
                    this.options.onShapesChange !== undefined &&
                    untrack(() => this.isGroupable(this.movable(this.selection()))),
                run: () => this.group(),
            }),
            handle(ungroupShapes, {
                isEnabled: () =>
                    isSelected() &&
                    this.options.onShapesChange !== undefined &&
                    untrack(() => this.movable(this.selection())).some(
                        (shape) => shape.form.kind === "group",
                    ),
                run: () => this.ungroup(),
            }),
            handle(lockShapes, { isEnabled: isSelected, run: () => this.lock() }),
            handle(flipShapes, {
                isEnabled: isSelected,
                run: ({ values }) => this.flip(values.axis),
            }),
            handle(alignShapes, {
                isEnabled: () =>
                    isSelected() && untrack(() => this.movable(this.selection())).length > 1,
                run: ({ values }) => this.align(values.alignment),
            }),
            handle(distributeShapes, {
                isEnabled: () =>
                    isSelected() && untrack(() => this.movable(this.selection())).length > 2,
                run: ({ values }) => this.distribute(values.axis),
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
                        this.#isMoved = true;
                        this.show(box);
                    }
                },
            }),
        ];
    }

    // ================================================================================
    // Edits
    // ================================================================================

    /** Show shapes as a person edits them, before they settle. */
    preview(shapes: readonly CanvasShape[]): void {
        for (const shape of shapes) {
            this.#edits.set(shape.id, shape);
        }
        this.#showEdits(new Map(this.#edits));
    }

    /** Drop the shapes in flight, back to the writes over the owner's shapes. */
    revert(): void {
        this.#edits.clear();
        this.#showEdits(new Map());
    }

    /** Tell the owner the shapes a person settled on, the ones that changed alone. */
    commit(): void {
        this.#write(CanvasChange.of({ updated: this.#takeEdits() }));
    }

    /** Take the shapes in flight that differ from the ones under them, dropping the preview. */
    #takeEdits(): CanvasShape[] {
        // keep each shape that differs from the one under it
        const owners = new Map(this.options.shapes.map((shape) => [shape.id, shape]));
        const writes = untrack(this.#writes);
        const settled = [...this.#edits.values()]
            .map((shape) => CanvasState.#settle(shape))
            .filter((shape) => {
                const write = writes.get(shape.id);
                const under =
                    write === undefined
                        ? owners.get(shape.id)
                        : write.kind === "set"
                          ? write.shape
                          : undefined;

                return JSON.stringify(under) !== JSON.stringify(shape);
            });
        this.revert();

        return settled;
    }

    /** Tell the owner a change as one write, showing it until the write settles. */
    #write(change: CanvasChange): void {
        // skip a change of nothing, or a canvas without an owner to tell
        const { added, updated, removed, moves } = change;
        const count = added.length + updated.length + removed.length + moves.length;
        if (count === 0 || this.options.onShapesChange === undefined) {
            return;
        }

        // tell the owner between flushes, so writes around it land at once
        // NOTE #Incomplete: a move's new order shows once the owner has it
        flush();
        this.#tell(change).catch(reportError);
        flush();
    }

    /** Change one shape at once. */
    change(shape: CanvasShape): void {
        this.preview([shape]);
        this.commit();
    }

    /** Create a shape a person drew, select it, and edit its text when it is mostly text. */
    create(draft: CanvasDraft): void {
        // ask the owner to keep the shape
        if (this.options.onShapesChange === undefined) {
            return;
        }
        const id = this.options.newId();
        const added = [{ id, ...CanvasState.#settle(draft) }];
        this.#write(CanvasChange.of({ added }));

        // write a text or note at once, else select the shape
        const isText = draft.form.kind === "text" || draft.form.kind === "note";
        if (isText) {
            this.edit(id);
        } else {
            this.select([id]);
        }
    }

    /** Round a shape's place and size to whole canvas pixels, as a person sets them. */
    static #settle<Drawn extends CanvasDraft>(drawn: Drawn): Drawn {
        // round free arrow ends, and the size of the kinds with one
        const { form } = drawn;
        let settled: CanvasForm;
        // an arrow by its ends
        if (form.kind === "arrow") {
            settled = {
                ...form,
                start: CanvasState.#settleEnd(form.start),
                end: CanvasState.#settleEnd(form.end),
            };
        }
        // a text by its width
        else if (form.kind === "text") {
            settled = { ...form, width: Math.round(form.width) };
        }
        // a stroke by the points its simplification kept, a group by its shapes
        else if (form.kind === "stroke" || form.kind === "group") {
            settled = form;
        }
        // a box, note, frame or embed by its box
        else {
            settled = { ...form, width: Math.round(form.width), height: Math.round(form.height) };
        }

        return { ...drawn, x: Math.round(drawn.x), y: Math.round(drawn.y), form: settled };
    }

    /** Round a free arrow end to whole canvas pixels, a bound one staying at its anchor. */
    static #settleEnd(end: CanvasEnd): CanvasEnd {
        return end.kind === "free"
            ? { kind: "free", point: { x: Math.round(end.point.x), y: Math.round(end.point.y) } }
            : end;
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
        this.#write(CanvasChange.of({ updated: this.#takeEdits(), removed: identifiers }));
        if (identifiers.length > 0) {
            this.#setSelection(untrack(this.selection).filter((id) => !removed.has(id)));
            this.#setErasing([]);
        }
    }

    /** Mark a shape for the eraser to remove, by its outermost group, unless it is locked. */
    erase(id: string): void {
        // climb to the outermost group the shape sits in
        const byId = untrack(this.byId);
        const parentOf = (child: CanvasShape | undefined) =>
            child?.parent === null || child === undefined ? undefined : byId.get(child.parent);
        let shape = byId.get(id);
        while (parentOf(shape)?.form.kind === "group") {
            shape = parentOf(shape);
        }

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

    /** Set the look of the selected shapes, and of new ones. */
    restyle(change: Partial<CanvasStyle>): void {
        this.#setStyle({ ...untrack(this.style), ...change });
        for (const id of untrack(this.selection)) {
            const shape = untrack(this.byId).get(id);
            if (shape !== undefined) {
                this.preview([{ ...shape, style: { ...shape.style, ...change } }]);
            }
        }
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

        return this.#place(this.#gather(roots), COPY_OFFSET);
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
        const text = shapes.map((shape) => shape.label).filter((label) => label !== "");
        transfer.setData(CLIP_TYPE, JSON.stringify({ shapes }));
        transfer.setData("text/plain", text.join("\n"));

        return true;
    }

    /** Write every shape as the JSON a copy writes, which an import and a paste read back. */
    exported(): string {
        const roots = untrack(this.children).get(null) ?? [];

        return JSON.stringify({ shapes: this.#clip(roots) }, null, JSON_INDENT);
    }

    /** Draw the shapes of a canvas's JSON where they stood, selecting them. */
    import(json: string): readonly string[] {
        const clip = CanvasState.clipOf(json);
        if (clip === undefined) {
            throw new TypeError("file is invalid: not the JSON of a canvas");
        }

        return this.#place(clip.shapes, 0);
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

    /** Copy some shapes and those inside them, the given ones at the top at their places. */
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

    /** Draw copied shapes a step on, or text in the middle, answering whether it drew any. */
    paste(transfer: Pick<DataTransfer, "getData">): boolean {
        // place copied shapes, or a canvas's JSON as text, binding their arrows to the copies
        const text = transfer.getData("text/plain").trim();
        const clip = CanvasState.clipOf(transfer.getData(CLIP_TYPE)) ?? CanvasState.clipOf(text);
        if (clip !== undefined) {
            this.#place(clip.shapes, COPY_OFFSET);

            return true;
        }
        // write text in a text shape in the middle of the view
        else if (text !== "") {
            const view = untrack(this.view);
            const middle = this.toCanvas({ x: view.width / 2, y: view.height / 2 });
            const draft = untrack(() => this.draft("text", middle));
            const id = this.options.newId();
            const added = [{ ...draft, id, label: text }];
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

    /** Create copies of shapes, those at the top shifted by a step, select them and answer them. */
    #place(shapes: readonly CanvasShape[], step: number): readonly string[] {
        // copy the parents before the shapes inside them, and arrows last to bind to the copies
        const copied = new Set(shapes.map((shape) => shape.id));
        const roots = shapes.filter((shape) => shape.parent === null || !copied.has(shape.parent));
        const ordered = [
            ...shapes.filter((shape) => shape.form.kind !== "arrow"),
            ...shapes.filter((shape) => shape.form.kind === "arrow"),
        ];

        // copy each, the roots shifted, the others where they stood in their copied parent
        const copies = new Map(ordered.map((shape) => [shape.id, this.options.newId()]));
        const isRoot = new Set(roots.map((shape) => shape.id));
        const added = ordered.map((shape) => {
            const shift = isRoot.has(shape.id) ? step : 0;
            const parent =
                shape.parent === null ? null : (copies.get(shape.parent) ?? shape.parent);

            return {
                ...shape,
                id: present(copies.get(shape.id), `the copy of shape '${shape.id}'`),
                parent,
                form: CanvasState.#rebound(shape.form, copies),
                x: shape.x + shift,
                y: shape.y + shift,
            };
        });
        this.#write(CanvasChange.of({ added }));

        // select the roots' copies
        const selected = roots.flatMap((shape) => copies.get(shape.id) ?? []);
        this.#setSelection(selected);

        return selected;
    }

    /** Embed objects in a row from a point on the canvas, selecting them. */
    embed(embeds: readonly CanvasEmbed[], at: CanvasPoint): readonly string[] {
        // center the row on the point, each embed a gap after the one before
        const width = embeds.reduce((sum, each) => sum + each.width + EMBED_GAP, -EMBED_GAP);
        let left = at.x - width / 2;
        const added = embeds.map((each) => {
            // put each in the frame its middle lands in
            const box = {
                x: left,
                y: at.y - each.height / 2,
                width: each.width,
                height: each.height,
            };
            left += each.width + EMBED_GAP;
            const draft = untrack(() => this.draft("box", box));

            return {
                ...draft,
                id: this.options.newId(),
                form: { kind: "embed" as const, ...each },
            };
        });
        this.#write(CanvasChange.of({ added }));

        // select the embeds
        const ids = added.map((shape) => shape.id);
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
        const x = box.x - base.x;
        const y = box.y - base.y;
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
        this.#write(CanvasChange.of({ added, updated: this.#takeEdits(), moves }));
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
        this.#write(CanvasChange.of({ updated: this.#takeEdits(), removed }));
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

                // mirror a stroke's points, and an arrow's ends and bend
                const { form } = shape;
                const mirrored: CanvasForm =
                    form.kind === "stroke"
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
                          : form;

                return { ...shape, ...at, rotation: 0 - shape.rotation, form: mirrored };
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

    /** Read a new shape of a tool's kind over a dragged box, or a click's default size. */
    draft(tool: "box" | "note" | "text" | "frame", box: CanvasBox | CanvasPoint): CanvasDraft {
        // center a click's default size on it, and take a dragged box as drawn
        const size = SIZES[tool];
        const placed =
            "width" in box && box.width > LEAST_SIDE && box.height > LEAST_SIDE
                ? box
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
                        outline: "rectangle",
                    }
                  : { kind: tool, width: placed.width, height: placed.height };

        return {
            parent: frame?.id ?? null,
            x: placed.x - base.x,
            y: placed.y - base.y,
            rotation: 0,
            isLocked: false,
            style: untrack(this.style),
            label: "",
            form,
        };
    }

    /** Move shapes from where they stood by canvas pixels, into the frame their middle lands in. */
    move(from: readonly CanvasShape[], by: CanvasPoint, isSettled: boolean): void {
        const moved = new Set(from.map((shape) => shape.id));
        this.preview(
            from.map((shape) => {
                // move it within its parent
                const shifted = { ...shape, x: shape.x + by.x, y: shape.y + by.y };
                if (!isSettled || shape.form.kind === "frame") {
                    return shifted;
                }

                // move it into the frame its middle lands in, or out to the top
                const parent = shape.parent === null ? undefined : this.byId().get(shape.parent);
                if (parent !== undefined && parent.form.kind === "group") {
                    return shifted;
                }
                const absolute = this.origin(shifted);
                const middle = CanvasState.center(this.box(shifted));
                const frame = this.frameAt(middle, moved);
                const base = frame === undefined ? { x: 0, y: 0 } : this.origin(frame);

                return {
                    ...shifted,
                    parent: frame?.id ?? null,
                    x: absolute.x - base.x,
                    y: absolute.y - base.y,
                };
            }),
        );
    }

    /** Turn shapes from where they stood by an angle around a canvas point. */
    rotate(from: readonly CanvasShape[], around: CanvasPoint, angle: number): void {
        this.preview(
            from.map((shape) => {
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

    /** Decide whether a shape is drawn in a box of its own size, which a person resizes. */
    static isSized(shape: CanvasShape): boolean {
        return SIZED_KINDS.has(shape.form.kind);
    }

    /** Decide whether a person turns a shape: one drawn in a box of its own. */
    static isRotatable(shape: CanvasShape): boolean {
        return ROTATABLE_KINDS.has(shape.form.kind);
    }

    /**
     * Resize a shape from its box before by the side of a handle dragged to a canvas point.
     *
     * A proportional resize from a corner keeps the box's ratio of width to height.
     */
    resize(
        shape: CanvasShape,
        before: CanvasBox,
        side: CanvasHandle,
        point: CanvasPoint,
        isProportional: boolean,
    ): void {
        // size the box in the shape's own frame, turned back around its middle before
        const middle = CanvasState.center(before);
        const local = CanvasState.rotated(point, middle, -shape.rotation);
        const {
            x: left,
            y: top,
            width,
            height,
        } = CanvasState.sized(before, side, local, isProportional);

        // turn the new middle back to the canvas
        const shownHeight = shape.form.kind === "text" ? before.height : height;
        const turned = CanvasState.rotated(
            { x: left + width / 2, y: top + shownHeight / 2 },
            middle,
            shape.rotation,
        );

        // keep its place within its parent, and the parts of its kind
        const origin = this.origin(shape);
        const x = shape.x + (turned.x - width / 2 - origin.x);
        const y = shape.y + (turned.y - shownHeight / 2 - origin.y);
        const { form } = shape;
        if (form.kind === "text") {
            this.preview([{ ...shape, x, y, form: { ...form, width } }]);
        } else if (
            form.kind === "box" ||
            form.kind === "note" ||
            form.kind === "frame" ||
            form.kind === "embed"
        ) {
            this.preview([{ ...shape, x, y, form: { ...form, width, height } }]);
        }
    }

    /** Scale shapes from the box around them before to the box a handle drags it to. */
    scale(
        from: readonly CanvasShape[],
        before: CanvasBox,
        side: CanvasHandle,
        point: CanvasPoint,
        isProportional: boolean,
    ): void {
        // size the box, keeping a flat side flat
        const after = CanvasState.sized(before, side, point, isProportional);
        const factor = {
            x: before.width === 0 ? 1 : after.width / before.width,
            y: before.height === 0 ? 1 : after.height / before.height,
        };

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
                    ...this.#scaledInside(shape, factor),
                ];
            }),
        );
    }

    /** Scale the shapes inside a group with it, each within its parent. */
    #scaledInside(shape: CanvasShape, factor: CanvasPoint): CanvasShape[] {
        // scale a group's shapes, and theirs, leaving a frame's where they are
        if (shape.form.kind !== "group") {
            return [];
        }

        return (this.children().get(shape.id) ?? []).flatMap((child) => [
            { ...CanvasState.#scaled(child, factor), x: child.x * factor.x, y: child.y * factor.y },
            ...this.#scaledInside(child, factor),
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
        } else if (form.kind === "arrow") {
            const bend = form.bend * Math.sqrt(factor.x * factor.y);

            return {
                ...shape,
                form: { ...form, start: end(form.start), end: end(form.end), bend },
            };
        }

        return shape;
    }

    /** Size a box by dragging one of its handles to a point, keeping its ratio from a corner. */
    static sized(
        before: CanvasBox,
        side: CanvasHandle,
        point: CanvasPoint,
        isProportional: boolean,
    ): CanvasBox {
        // move the sides at the handle, keeping the least side
        const right = before.x + before.width;
        const bottom = before.y + before.height;
        let width = side.endsWith("right")
            ? Math.max(LEAST_SIDE, point.x - before.x)
            : side.endsWith("left")
              ? Math.max(LEAST_SIDE, right - point.x)
              : before.width;
        let height = side.startsWith("bottom")
            ? Math.max(LEAST_SIDE, point.y - before.y)
            : side.startsWith("top")
              ? Math.max(LEAST_SIDE, bottom - point.y)
              : before.height;

        // keep the ratio from a corner, by the side that grew the most
        const isCorner = side.includes("-");
        if (isProportional && isCorner && before.height > 0) {
            const ratio = before.width / before.height;
            if (width / height > ratio) {
                height = width / ratio;
            } else {
                width = height * ratio;
            }
        }

        // pin the sides across from the handle
        const x = side.endsWith("left") ? right - width : before.x;
        const y = side.startsWith("top") ? bottom - height : before.y;

        return { x, y, width, height };
    }

    /** Read an arrow's end at a point: bound to the shape there, else free. */
    endAt(
        arrow: Pick<CanvasShape, "parent" | "x" | "y"> & { readonly id?: string },
        point: CanvasPoint,
    ): CanvasEnd {
        // bind to the shape under the point, besides the arrow itself
        const besides = new Set(arrow.id === undefined ? [] : [arrow.id]);
        const target = this.shapeAt(point, besides);
        if (target !== undefined) {
            return { kind: "bound", shape: target.id, anchor: { x: 0.5, y: 0.5 } };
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

    /** Read a box's lines on an axis: its near edge, middle and far edge. */
    static #lines(box: CanvasBox, axis: "x" | "y"): readonly number[] {
        const start = box[axis];
        const size = axis === "x" ? box.width : box.height;

        return [start, start + size / 2, start + size];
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

    /** Read the lines a text's words wrap to at a width, times the height of a line. */
    static textHeight(text: string, width: number): number {
        const perLine = Math.max(1, Math.floor(width / LETTER_WIDTH));
        const lines = text
            .split("\n")
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);

        return Math.max(1, lines) * LINE_HEIGHT;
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
        const extent = Math.min(length, CanvasState.extent(box, direction, outline) + ARROW_GAP);

        return { x: middle.x + direction.x * extent, y: middle.y + direction.y * extent };
    }

    /** Read the outline an arrow meets on a shape, a box's own, else its box's rectangle. */
    static #outline(shape: CanvasShape): CanvasOutline {
        return shape.form.kind === "box" ? shape.form.outline : "rectangle";
    }

    /** Measure how far a box's outline stands from its middle in a direction of length one. */
    static extent(box: CanvasBox, direction: CanvasPoint, outline: CanvasOutline): number {
        // measure the half sizes, and the direction's share along each axis
        const halfWidth = box.width / 2;
        const halfHeight = box.height / 2;
        const x = Math.abs(direction.x);
        const y = Math.abs(direction.y);

        // meet an ellipse, or a cloud whose bumps sit on one
        if (outline === "ellipse" || outline === "cloud") {
            return 1 / Math.hypot(x / halfWidth, y / halfHeight);
        }
        // meet a diamond's sides, which join the middles of the box's sides
        else if (outline === "diamond") {
            return 1 / (x / halfWidth + y / halfHeight);
        }
        // meet the nearest of a triangle's sides, its top at the middle of the box's top
        else if (outline === "triangle") {
            const top = { x: 0, y: -halfHeight };
            const right = { x: halfWidth, y: halfHeight };
            const left = { x: -halfWidth, y: halfHeight };

            return Math.min(
                CanvasState.#cross(direction, top, right),
                CanvasState.#cross(direction, right, left),
                CanvasState.#cross(direction, left, top),
            );
        }
        // meet a rectangle's nearest side
        else {
            return Math.min(
                x === 0 ? Infinity : halfWidth / x,
                y === 0 ? Infinity : halfHeight / y,
            );
        }
    }

    /** Measure how far a line from the origin runs to a side, infinite where it misses. */
    static #cross(direction: CanvasPoint, from: CanvasPoint, to: CanvasPoint): number {
        // solve the line and the side for where they meet, by the cross products of their directions
        const side = { x: to.x - from.x, y: to.y - from.y };
        const turn = direction.x * side.y - direction.y * side.x;
        const along = (from.x * side.y - from.y * side.x) / turn;
        const share = (from.x * direction.y - from.y * direction.x) / turn;

        return turn !== 0 && along > 0 && share >= 0 && share <= 1 ? along : Infinity;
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
