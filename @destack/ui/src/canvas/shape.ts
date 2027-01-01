import { ImageAdjustment, ImageCrop } from "@destack/object";
import { schema } from "@destack/schema";
import { Opacity, SwatchName } from "@destack/style";
import { ObjectReference } from "@destack/sync";

/** The media type of a canvas's shapes as JSON, on a clipboard or between apps. */
export const CANVAS_MEDIA_TYPE = "application/vnd.destack.canvas+json";

/** The corner radius of a new embed in canvas pixels, as a card's. */
export const EMBED_RADIUS = 8;

/** The canvas pixels of an embedded object's card, as wide as a note and one chip high. */
export const EMBED_CARD = { width: 240, height: 56 };

/** The canvas pixels between embeds placed together, one step of the grid. */
const EMBED_GAP = 24;

/** The most embeds placed together in one row, as three cards fit a laptop's view at full size. */
const EMBED_ROW = 3;

/** The look of new shapes until a person picks another. */
export const FIRST_STYLE: CanvasStyle = {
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

/** Boxes in canvas or screen pixels. */
export const CanvasBox = {
    /** Lay boxes out around a point, a few in one row and more in a near square. */
    rows(
        sizes: readonly Pick<CanvasBox, "width" | "height">[],
        at: CanvasPoint,
    ): readonly CanvasBox[] {
        // split the boxes into rows
        const { length } = sizes;
        const columns = length <= EMBED_ROW ? EMBED_ROW : Math.ceil(Math.sqrt(length));
        const rows = Array.from({ length: Math.ceil(length / columns) }, (_, index) => {
            const row = sizes.slice(index * columns, (index + 1) * columns);

            return {
                row,
                width: row.reduce((sum, each) => sum + each.width + EMBED_GAP, -EMBED_GAP),
                height: Math.max(...row.map((each) => each.height)),
            };
        });

        // center the rows on the point, each box a gap after the one before
        const width = Math.max(...rows.map((each) => each.width));
        const height = rows.reduce((sum, each) => sum + each.height + EMBED_GAP, -EMBED_GAP);
        let top = at.y - height / 2;

        return rows.flatMap(({ row, height: tallest }) => {
            // place the row below the one before
            let left = at.x - width / 2;
            const middle = top + tallest / 2;
            top += tallest + EMBED_GAP;

            return row.map((each) => {
                const x = Math.round(left);
                left += each.width + EMBED_GAP;

                return {
                    x,
                    y: Math.round(middle - each.height / 2),
                    width: each.width,
                    height: each.height,
                };
            });
        });
    },
};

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
const canvasClip = schema.object({
    /** The shapes, parents before the shapes inside them. */
    shapes: schema.array(CanvasShape).readonly(),
    /** The picture behind them, such as of a screen, absent for none. */
    picture: schema
        .object({
            /** The bytes of the PNG. */
            content: schema.base64(),
            /** The left edge on the canvas. */
            x: schema.number(),
            /** The top edge on the canvas. */
            y: schema.number(),
            /** The width on the canvas. */
            width: schema.number().positive(),
            /** The height on the canvas. */
            height: schema.number().positive(),
        })
        .readonly()
        .exactOptional(),
});
/** Shapes on the clipboard: the copied ones at the top, and the shapes inside them. */
export const CanvasClip = Object.assign(canvasClip, {
    /** Read a canvas's JSON, absent for other text. */
    read(text: string): CanvasClip | undefined {
        // read it as JSON, else as other text
        let json: unknown;
        try {
            json = JSON.parse(text);
        } catch {
            return undefined;
        }

        return canvasClip.safeParse(json).data;
    },

    /** Copy shapes under new names, parents before their shapes and arrows bound to the copies. */
    copy(shapes: readonly CanvasShape[], nameOf: (id: string) => string): readonly CanvasShape[] {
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
            form: rebound(shape.form, copies),
        }));
    },

    /** Draw objects as cards, in rows. */
    cards(objects: readonly ObjectReference[]): readonly CanvasShape[] {
        const sizes = objects.map(() => EMBED_CARD);
        const boxes = CanvasBox.rows(sizes, { x: 0, y: 0 });

        return boxes.map(({ x, y, width, height }, index) => ({
            id: String(index),
            parent: null,
            x,
            y,
            rotation: 0,
            isLocked: false,
            style: FIRST_STYLE,
            label: "",
            form: CanvasForm.parse({ kind: "embed", width, height, object: objects[index] }),
        }));
    },

    /** Draw a picture's object behind shapes, where an eraser or a drag leaves it in place. */
    backdrop(id: string, object: ObjectReference, box: CanvasBox): CanvasShape {
        const { x, y, width, height } = box;

        return {
            id,
            parent: null,
            x,
            y,
            rotation: 0,
            isLocked: true,
            style: FIRST_STYLE,
            label: "",
            form: CanvasForm.parse({ kind: "embed", width, height, object, radius: 0 }),
        };
    },
});
/** Shapes on the clipboard, or in a canvas's exported file. */
export type CanvasClip = schema.Infer<typeof CanvasClip>;

/** Bind a copied arrow's ends to the copies of the shapes they bind to. */
function rebound(form: CanvasForm, copies: ReadonlyMap<string, string>): CanvasForm {
    // leave other kinds as they are
    if (form.kind !== "arrow") {
        return form;
    }
    const rebind = (end: CanvasEnd): CanvasEnd =>
        end.kind === "bound" ? { ...end, shape: copies.get(end.shape) ?? end.shape } : end;

    return { ...form, start: rebind(form.start), end: rebind(form.end) };
}
