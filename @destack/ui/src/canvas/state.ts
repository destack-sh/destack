import type { Hue } from "@destack/style";
import { placeItems } from "../action/place.ts";
import {
    clearSelection,
    duplicateItems,
    removeItems,
    selectAll,
    zoomIn,
    zoomOut,
    zoomToFit,
} from "../action/action.ts";
import { arrangeShapes, editShape, nudgeShapes, useTool } from "./action.ts";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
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

/** The canvas pixels of one line of a shape's text. */
const LINE_HEIGHT = 24;

/** The canvas pixels one letter of a shape's text takes on average, at its size. */
const LETTER_WIDTH = 8.5;

/** The screen pixels around the shapes a fit leaves free. */
const FIT_MARGIN = 64;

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

/** The look of new shapes until a person picks another. */
const FIRST_STYLE: CanvasStyle = { color: "gray", fill: "none", dash: "solid", stroke: "medium" };

/** A point in canvas or screen pixels. */
export interface CanvasPoint {
    /** The distance from the left. */
    readonly x: number;
    /** The distance from the top. */
    readonly y: number;
}

/** A box in canvas or screen pixels. */
export interface CanvasBox extends CanvasPoint {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** How a shape is drawn, the same across its kinds. */
export interface CanvasStyle {
    /** The hue it is drawn in. */
    readonly color: Hue;
    /** How much of its hue fills it. */
    readonly fill: "none" | "semi" | "solid";
    /** How its edge is drawn. */
    readonly dash: "solid" | "dashed" | "dotted";
    /** How thick its edge is. */
    readonly stroke: "small" | "medium" | "large";
}

/** Where an arrow ends: at a point from the arrow's origin, or on a shape at a share of its box. */
export type CanvasEnd =
    | { readonly kind: "free"; readonly point: CanvasPoint }
    | { readonly kind: "bound"; readonly shape: string; readonly anchor: CanvasPoint };

/** The outlines a box draws. */
export type CanvasOutline = "rectangle" | "ellipse" | "diamond" | "triangle" | "cloud";

/** What an arrow draws at one of its ends. */
export type CanvasHead = "none" | "arrow" | "triangle" | "dot" | "bar";

/** A shape's kind, and what that kind draws. */
export type CanvasForm =
    | {
          readonly kind: "box";
          readonly width: number;
          readonly height: number;
          readonly outline: CanvasOutline;
      }
    | { readonly kind: "note"; readonly width: number; readonly height: number }
    | { readonly kind: "text"; readonly width: number }
    | {
          readonly kind: "arrow";
          readonly start: CanvasEnd;
          readonly end: CanvasEnd;
          readonly bend: number;
          readonly startHead: CanvasHead;
          readonly endHead: CanvasHead;
      }
    | { readonly kind: "stroke"; readonly points: readonly number[]; readonly isClosed: boolean }
    | { readonly kind: "frame"; readonly width: number; readonly height: number }
    | {
          readonly kind: "embed";
          readonly width: number;
          readonly height: number;
          readonly object: string;
      }
    | { readonly kind: "group" };

/** One thing drawn on a canvas, in its parent's coordinates or the canvas's. */
export interface CanvasShape {
    /** The shape's identifier. */
    readonly id: string;
    /** The frame or group it sits in, null at the top. */
    readonly parent: string | null;
    /** Its left edge from its parent's. */
    readonly x: number;
    /** Its top edge from its parent's. */
    readonly y: number;
    /** Its turn around its center, in radians. */
    readonly rotation: number;
    /** Whether edits leave it where it is. */
    readonly isLocked: boolean;
    /** How it is drawn. */
    readonly style: CanvasStyle;
    /** Its text as plain lines. */
    readonly label: string;
    /** Its kind, and what that kind draws. */
    readonly form: CanvasForm;
}

/** A shape a person draws, before its owner gives it an identifier. */
export type CanvasDraft = Omit<CanvasShape, "id">;

/** What a press on the canvas does, in the toolbar's order. */
export const CANVAS_TOOLS = [
    "select",
    "hand",
    "box",
    "note",
    "text",
    "arrow",
    "draw",
    "frame",
] as const;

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
    /** Create a shape a person drew, answering its identifier. */
    readonly onShapeCreate?: (draft: CanvasDraft) => string;
    /** Change a shape a person edited. */
    readonly onShapeChange?: (shape: CanvasShape) => void;
    /** Delete the shapes a person removed. */
    readonly onShapeDelete?: (identifiers: readonly string[]) => void;
    /** Move a shape after a sibling in the order shapes draw in, first for null. */
    readonly onShapeOrder?: (id: string, after: string | null) => void;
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
    /** Set the shapes a person edits in flight. */
    readonly #setOverrides: (overrides: ReadonlyMap<string, CanvasShape>) => void;
    /** The shapes a person edits in flight, which the next commit settles. */
    readonly #edits = new Map<string, CanvasShape>();
    /** Whether the camera shows the shapes yet: after their first fit, or a person's move. */
    #isPlaced = false;
    /** Set the camera. */
    readonly #setCamera: (camera: CanvasCamera) => void;
    /** Set the tool. */
    readonly #setTool: (tool: CanvasTool) => void;
    /** Set the selection. */
    readonly #setSelection: (selection: readonly string[]) => void;
    /** Set the shape whose text a person edits. */
    readonly #setEditing: (editing: string | undefined) => void;
    /** Set the selecting box. */
    readonly #setMarquee: (marquee: CanvasBox | undefined) => void;
    /** Set the look new shapes take. */
    readonly #setStyle: (style: CanvasStyle) => void;
    /** Set the size of the viewport. */
    readonly #setView: (view: CanvasBox) => void;

    /** Follow a canvas's shapes. */
    constructor(options: CanvasOptions) {
        // keep the camera, tool, selection and edits in flight here, the shapes with the owner
        const owned = { ownedWrite: true };
        const [overrides, setOverrides] = createSignal<ReadonlyMap<string, CanvasShape>>(
            new Map(),
            owned,
        );
        const [camera, setCamera] = createSignal<CanvasCamera>({ x: 0, y: 0, zoom: 1 }, owned);
        const [tool, setTool] = createSignal<CanvasTool>("select", owned);
        const [selection, setSelection] = createSignal<readonly string[]>([], owned);
        const [editing, setEditing] = createSignal<string | undefined>(undefined, owned);
        const [marquee, setMarquee] = createSignal<CanvasBox | undefined>(undefined, owned);
        const [style, setStyle] = createSignal<CanvasStyle>(FIRST_STYLE, owned);
        const [view, setView] = createSignal<CanvasBox>({ x: 0, y: 0, width: 0, height: 0 }, owned);
        this.options = options;
        this.camera = camera;
        this.tool = tool;
        this.selection = selection;
        this.editing = editing;
        this.marquee = marquee;
        this.style = style;
        this.view = view;
        this.#setOverrides = (next) => void setOverrides(next);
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

        // read the shapes with the edits in flight over them, and index them
        this.shapes = createMemo(() => {
            // lay the edits in flight over the owner's shapes
            const edits = overrides();
            const owners = options.shapes;
            const known = new Set(owners.map((shape) => shape.id));
            const added = [...edits.values()].filter((shape) => !known.has(shape.id));

            return [...owners.map((shape) => edits.get(shape.id) ?? shape), ...added];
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
            const { start, middle, end } = this.arrow(shape);

            return CanvasState.around([start, middle, end]);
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

    /** Read an arrow's ends and the middle its bend passes through, on the canvas. */
    arrow(shape: CanvasShape): { start: CanvasPoint; middle: CanvasPoint; end: CanvasPoint } {
        // read each end where it stands: a point from the arrow, or a share of a shape's box
        const { form } = shape;
        if (form.kind !== "arrow") {
            throw new TypeError(`shape '${shape.id}' is invalid: not an arrow`);
        }
        const origin = this.origin(shape);
        const target = (end: CanvasEnd): CanvasPoint | CanvasBox => {
            // aim at the bound shape's box, else at the free point
            const bound = end.kind === "bound" ? this.byId().get(end.shape) : undefined;
            if (end.kind === "free" || bound === undefined) {
                const point = end.kind === "free" ? end.point : { x: 0, y: 0 };

                return { x: origin.x + point.x, y: origin.y + point.y };
            }
            const box = this.box(bound);

            return CanvasState.isCentered(end.anchor)
                ? box
                : { x: box.x + end.anchor.x * box.width, y: box.y + end.anchor.y * box.height };
        };
        const from = target(form.start);
        const to = target(form.end);

        // point at the other end's center, stopping short of a shape's edge
        const startCenter = CanvasState.center(from);
        const endCenter = CanvasState.center(to);
        const start = "width" in from ? CanvasState.edge(from, endCenter) : startCenter;
        const end = "width" in to ? CanvasState.edge(to, startCenter) : endCenter;

        // pass the middle out to the side by the bend
        const length = Math.hypot(end.x - start.x, end.y - start.y) || 1;
        const middle = {
            x: (start.x + end.x) / 2 + (-(end.y - start.y) / length) * form.bend,
            y: (start.y + end.y) / 2 + ((end.x - start.x) / length) * form.bend,
        };

        return { start, middle, end };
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

    /** List the selected shapes that move: unlocked, besides those inside other selected ones. */
    movable(): CanvasShape[] {
        const selected = new Set(this.selection());

        return [...selected]
            .flatMap((id) => {
                const shape = this.byId().get(id);

                return shape === undefined || shape.isLocked ? [] : [shape];
            })
            .filter((shape) => !this.isWithin(shape, selected));
    }

    /** Read the box around the selected shapes, undefined without any. */
    selected(): CanvasBox | undefined {
        const boxes = this.selection().flatMap((id) => {
            const shape = this.byId().get(id);

            return shape === undefined ? [] : [this.box(shape)];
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

    /** Take the viewport's size. */
    measure(view: CanvasBox): void {
        this.#setView(view);
    }

    /** Move the camera by screen pixels. */
    pan(by: CanvasPoint): void {
        const camera = untrack(this.camera);
        this.#isPlaced = true;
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
        const box = CanvasState.union(top.map((shape) => untrack(() => this.box(shape))));
        this.#isPlaced = true;
        const zoom = Math.min(
            1,
            (view.width - FIT_MARGIN * 2) / Math.max(box.width, 1),
            (view.height - FIT_MARGIN * 2) / Math.max(box.height, 1),
        );
        this.#setCamera({
            x: view.width / 2 - (box.x + box.width / 2) * zoom,
            y: view.height / 2 - (box.y + box.height / 2) * zoom,
            zoom: Math.max(LEAST_ZOOM, zoom),
        });
    }

    /** Pick what a press does, leaving the selection for another tool. */
    use(tool: CanvasTool): void {
        this.#setTool(tool);
        this.#setEditing(undefined);
        if (tool !== "select") {
            this.#setSelection([]);
        }
    }

    /** Select some shapes, or add them to the selection. */
    select(identifiers: readonly string[], isAdded = false): void {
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
    }

    /** Show the box a person drags out, and select the top shapes it touches. */
    drag(marquee: CanvasBox | undefined, isAdded: boolean, before: readonly string[]): void {
        this.#setMarquee(marquee);
        if (marquee !== undefined) {
            const touched = (untrack(this.children).get(null) ?? [])
                .filter((shape) =>
                    CanvasState.overlaps(
                        untrack(() => this.box(shape)),
                        marquee,
                    ),
                )
                .map((shape) => shape.id);
            this.#setSelection(isAdded ? [...new Set([...before, ...touched])] : touched);
        }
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
            handle(useTool, { run: ({ values }) => this.use(values.tool) }),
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
                    this.select((untrack(this.children).get(null) ?? []).map(({ id }) => id)),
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
                isEnabled: () => isSelected() && this.options.onShapeCreate !== undefined,
                run: () => void this.duplicate(),
            }),
            handle(arrangeShapes, {
                isEnabled: () => isSelected() && this.options.onShapeOrder !== undefined,
                run: ({ values }) => this.arrange(values.order),
            }),
            handle(removeItems, {
                isEnabled: () => isSelected() && this.options.onShapeDelete !== undefined,
                run: () => this.remove(),
            }),

            // zoom in, out, or to fit
            handle(zoomIn, { run: () => this.step(1) }),
            handle(zoomOut, { run: () => this.step(-1) }),
            handle(zoomToFit, { run: () => this.fit() }),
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
        this.#setOverrides(new Map(this.#edits));
    }

    /** Drop the shapes in flight, back to the owner's. */
    revert(): void {
        this.#edits.clear();
        this.#setOverrides(new Map());
    }

    /** Tell the owner the shapes a person settled on, the ones that changed alone. */
    commit(): void {
        // tell the owner each shape that changed
        const edits = this.#edits;
        const owners = new Map(this.options.shapes.map((shape) => [shape.id, shape]));
        for (const shape of edits.values()) {
            const settled = CanvasState.#settle(shape);
            if (JSON.stringify(owners.get(shape.id)) !== JSON.stringify(settled)) {
                this.options.onShapeChange?.(settled);
            }
        }
        this.revert();
    }

    /** Change one shape at once. */
    change(shape: CanvasShape): void {
        this.preview([shape]);
        this.commit();
    }

    /** Create a shape a person drew, select it, and edit its text when it is mostly text. */
    create(draft: CanvasDraft): void {
        // ask the owner to keep the shape
        const id = this.options.onShapeCreate?.(CanvasState.#settle(draft));
        if (id === undefined) {
            return;
        }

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

    /** Delete the selected shapes, freeing the ends of arrows bound to them. */
    remove(): void {
        // read the selected shapes and the shapes inside them
        const selection = untrack(this.selection);
        const children = untrack(this.children);
        const removed = new Set<string>();
        const gather = (id: string): void => {
            removed.add(id);
            for (const child of children.get(id) ?? []) {
                gather(child.id);
            }
        };
        for (const id of selection) {
            gather(id);
        }

        // free each staying arrow's ends on removed shapes, at the points they last met
        for (const shape of untrack(this.shapes)) {
            const { form } = shape;
            if (form.kind === "arrow" && !removed.has(shape.id)) {
                const line = untrack(() => this.arrow(shape));
                const origin = untrack(() => this.origin(shape));
                const free = (end: CanvasEnd, at: CanvasPoint): CanvasEnd =>
                    end.kind === "bound" && removed.has(end.shape)
                        ? { kind: "free", point: { x: at.x - origin.x, y: at.y - origin.y } }
                        : end;
                const start = free(form.start, line.start);
                const end = free(form.end, line.end);
                if (start !== form.start || end !== form.end) {
                    this.preview([{ ...shape, form: { ...form, start, end } }]);
                }
            }
        }
        this.commit();

        // remove the shapes once no arrow binds to them
        if (selection.length > 0) {
            this.options.onShapeDelete?.(selection);
            this.#setSelection([]);
        }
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
            untrack(() => this.movable()),
            by,
            true,
        );
        this.commit();
    }

    /** Copy the selected shapes and the shapes inside them, select the copies, and answer them. */
    duplicate(): readonly string[] {
        // copy the parents before the shapes inside them, and arrows last to bind to the copies
        const roots = untrack(() => this.movable());
        const children = untrack(this.children);
        const gather = (shape: CanvasShape): CanvasShape[] => [
            shape,
            ...(children.get(shape.id) ?? []).flatMap(gather),
        ];
        const copied = roots.flatMap(gather);
        const ordered = [
            ...copied.filter((shape) => shape.form.kind !== "arrow"),
            ...copied.filter((shape) => shape.form.kind === "arrow"),
        ];

        // create each copy, the roots shifted, the others where they stood in their copied parent
        const copies = new Map<string, string>();
        const isRoot = new Set(roots.map((shape) => shape.id));
        for (const { id, ...draft } of ordered) {
            const shift = isRoot.has(id) ? COPY_OFFSET : 0;
            const parent =
                draft.parent === null ? null : (copies.get(draft.parent) ?? draft.parent);
            const form = CanvasState.#rebound(draft.form, copies);
            const copy = this.options.onShapeCreate?.({
                ...draft,
                parent,
                form,
                x: draft.x + shift,
                y: draft.y + shift,
            });
            if (copy !== undefined) {
                copies.set(id, copy);
            }
        }

        // select the roots' copies
        const selected = roots.flatMap((shape) => copies.get(shape.id) ?? []);
        this.#setSelection(selected);

        return selected;
    }

    /** Move the selected shapes forward or back among their siblings in the drawing order. */
    arrange(order: "forward" | "backward" | "front" | "back"): void {
        // reorder the shapes of each parent with selected ones
        const selected = new Set(untrack(this.selection));
        const children = untrack(this.children);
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
                    this.options.onShapeOrder?.(shape.id, after);
                }
            }
        }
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

    /** Resize a shape from its box before by the side of a handle dragged to a canvas point. */
    resize(shape: CanvasShape, before: CanvasBox, side: CanvasHandle, point: CanvasPoint): void {
        // move the sides at the handle, keeping the least side
        const right = before.x + before.width;
        const bottom = before.y + before.height;
        const left = side.endsWith("left") ? Math.min(point.x, right - LEAST_SIDE) : before.x;
        const top = side.startsWith("top") ? Math.min(point.y, bottom - LEAST_SIDE) : before.y;
        const width = side.endsWith("right")
            ? Math.max(LEAST_SIDE, point.x - before.x)
            : right - left;
        const height = side.startsWith("bottom")
            ? Math.max(LEAST_SIDE, point.y - before.y)
            : bottom - top;

        // keep its place within its parent, and the parts of its kind
        const origin = this.origin(shape);
        const x = shape.x + (left - origin.x);
        const y = shape.y + (top - origin.y);
        const { form } = shape;
        if (form.kind === "text") {
            this.preview([{ ...shape, x, form: { ...form, width } }]);
        } else if (
            form.kind === "box" ||
            form.kind === "note" ||
            form.kind === "frame" ||
            form.kind === "embed"
        ) {
            this.preview([{ ...shape, x, y, form: { ...form, width, height } }]);
        }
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

    /** Read the lines a text's words wrap to at a width, times the height of a line. */
    static textHeight(text: string, width: number): number {
        const perLine = Math.max(1, Math.floor(width / LETTER_WIDTH));
        const lines = text
            .split("\n")
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);

        return Math.max(1, lines) * LINE_HEIGHT;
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

    /** Read where a line from a box's middle toward a point leaves the box, a gap further out. */
    static edge(box: CanvasBox, toward: CanvasPoint): CanvasPoint {
        // walk from the middle toward the point
        const middle = CanvasState.center(box);
        const dx = toward.x - middle.x;
        const dy = toward.y - middle.y;
        const length = Math.hypot(dx, dy);
        if (length === 0) {
            return middle;
        }
        const halfWidth = box.width / 2;
        const halfHeight = box.height / 2;
        const scale = Math.min(
            dx === 0 ? Infinity : halfWidth / Math.abs(dx),
            dy === 0 ? Infinity : halfHeight / Math.abs(dy),
        );
        const reach = Math.min(length, length * scale + ARROW_GAP);

        return { x: middle.x + (dx / length) * reach, y: middle.y + (dy / length) * reach };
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
