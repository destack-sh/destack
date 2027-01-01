import { ImageAdjustment } from "@destack/object";
import { swatches } from "@destack/theme/swatch";
import { color, font } from "@destack/theme/tokens.stylex";
import { ArrowPath } from "./arrow.ts";
import { backdropFill } from "./backdrop.ts";
import { Ink } from "./ink.ts";
import { Outline } from "./outline.ts";
import { CanvasPath } from "./path.ts";
import { CanvasPicture } from "./picture.ts";
import {
    CanvasState,
    isPictureForm,
    DASHES,
    HIGHLIGHT_UNDER,
    STROKES,
    TEXT_LINE,
    TEXT_SIZES,
} from "./state.ts";
import { type CanvasBox, type CanvasShape, type CanvasStyle } from "./shape.ts";

/** The canvas pixels around the shapes of a picture. */
const MARGIN = 24;

/** The canvas pixels between a shape's edge and its text. */
const INSETS = { box: 12, note: 16 } as const;

/** The rounding of notes and frames in canvas pixels, as the canvas draws them. */
const ROUNDING = 8;

/** The canvas pixels an arrow's line stops before its label. */
const LABEL_GAP = 8;

/** The size of a frame's title in canvas pixels. */
const TITLE_SIZE = 14;

/** The shares of red, green and blue in the gray of a color, as the saturate filter weighs them. */
const LUMINANCE = [0.213, 0.715, 0.072] as const;

/** A canvas's shapes written as an SVG document any drawing tool opens. */
export class CanvasSvg {
    /** The canvas. */
    readonly canvas: CanvasState;
    /** The view it shows in, whose theme gives the colors and faces. */
    readonly view: HTMLElement;
    /** A pixel to read colors and measure text with. */
    readonly #context: OffscreenCanvasRenderingContext2D;
    /** The bytes of the pictures its shapes embed, as data addresses by shape. */
    readonly #images: ReadonlyMap<string, string>;
    /** The colors read so far, by what the theme calls them. */
    readonly #colors = new Map<string, string>();

    /** Write the shapes of a canvas in a view. */
    constructor(
        canvas: CanvasState,
        view: HTMLElement,
        images: ReadonlyMap<string, string> = new Map(),
    ) {
        // draw on a pixel of its own
        const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
        if (context === null) {
            throw new TypeError("cannot write an SVG: the browser gives no 2d context");
        }
        this.canvas = canvas;
        this.view = view;
        this.#images = images;
        this.#context = context;
    }

    /** Write shapes back to front, in a document as large as they are. */
    write(shapes: readonly CanvasShape[], isBackdropShown: boolean): string {
        // read the box around them, with a margin
        if (shapes.length === 0) {
            throw new TypeError("cannot write an SVG of a canvas without shapes");
        }
        const box = CanvasState.union(shapes.map((shape) => this.canvas.bounds(shape)));
        const [x, y] = [Math.floor(box.x - MARGIN), Math.floor(box.y - MARGIN)];
        const [width, height] = [box.width + MARGIN * 2, box.height + MARGIN * 2].map(Math.ceil);
        const sizes = `width="${String(width)}" height="${String(height)}"`;
        const extent = { x, y, width: width ?? 0, height: height ?? 0 };

        // lay the backdrop under the whole canvas, left out of a selection
        const isWhole = shapes.length === this.canvas.shapes().length;
        const backdrop = isWhole && isBackdropShown ? this.#backdrop(extent) : [];
        const drawn = shapes.map((shape) => this.#shape(shape)).filter((each) => each !== "");

        return [
            `<svg xmlns="http://www.w3.org/2000/svg" ${sizes} viewBox="${String(x)} ${String(y)} ${String(width)} ${String(height)}">`,
            ...backdrop,
            ...drawn,
            "</svg>",
        ].join("\n");
    }

    /** Write the canvas's own backdrop over a box: its color, then its pattern. */
    #backdrop(box: CanvasBox): string[] {
        // fill the box with its color
        const { backdrop } = this.canvas.options;
        if (backdrop === undefined || backdrop === null) {
            return [];
        }
        const fill = rectangle(box, 0, `fill="${this.#color(backdropFill(backdrop.color))}"`);
        if (backdrop.pattern === "none") {
            return [fill];
        }

        // repeat a dot or two lines for each step of the grid
        const ink = this.#color(color.border);
        const grid = this.canvas.grid();
        const step = String(grid);
        const mark =
            backdrop.pattern === "dots"
                ? `<circle cx="${String(grid / 2)}" cy="${String(grid / 2)}" r="1" fill="${ink}"/>`
                : `<path d="M0 0.5H${step}M0.5 0V${step}" stroke="${ink}"/>`;

        return [
            fill,
            `<defs><pattern id="backdrop" width="${step}" height="${step}" patternUnits="userSpaceOnUse">${mark}</pattern></defs>`,
            rectangle(box, 0, `fill="url(#backdrop)"`),
        ];
    }

    /** Write one shape as a group, turned and faded as it is. */
    #shape(shape: CanvasShape): string {
        // draw it by its kind
        const { form, style, rotation } = shape;
        const box = this.canvas.box(shape);
        const origin = this.canvas.origin(shape);
        const parts: string[] = [];
        if (form.kind === "box") {
            const line = Outline.path(form.outline, box, form.radius);
            const at = `transform="translate(${String(box.x)} ${String(box.y)})"`;
            parts.push(`<path d="${line}" ${at} ${this.#paint(style, true)}/>`);
        } else if (form.kind === "note") {
            parts.push(
                rectangle(
                    box,
                    ROUNDING,
                    `fill="${this.#color(
                        {
                            none: color.background,
                            semi: swatches[style.color].tint,
                            solid: swatches[style.color].solid,
                        }[style.fill],
                    )}"`,
                ),
            );
        } else if (form.kind === "embed" && this.#images.has(shape.id)) {
            parts.push(this.#image(shape, box));
        } else if (form.kind === "frame" || form.kind === "embed") {
            const corner = isPictureForm(form) ? form.radius : ROUNDING;
            const edge = `fill="${this.#color(color.background)}" stroke="${this.#color(color.border)}"`;
            parts.push(rectangle(box, corner, edge));
        } else if (form.kind === "arrow") {
            const line = this.canvas.arrow(shape);
            parts.push(`<path d="${ArrowPath.line(line)}" ${this.#paint(style, false)}/>`);
            const solid = { ...style, dash: "solid" } as const;
            for (const { path, isFilled } of ArrowPath.heads(form, line)) {
                parts.push(`<path d="${path}" ${this.#paint(solid, false, isFilled)}/>`);
            }
        } else if (form.kind === "path") {
            const line = CanvasPath.of(form.nodes, form.isClosed).svg(origin);
            parts.push(`<path d="${line}" ${this.#paint(style, form.isClosed)}/>`);
        } else if (form.kind === "stroke") {
            parts.push(this.#stroke(shape));
        }

        // write its text over it
        parts.push(this.#text(shape, box));
        const drawn = parts.filter((part) => part !== "");
        const turn =
            rotation === 0
                ? ""
                : ` transform="rotate(${String((rotation * 180) / Math.PI)} ${String(box.x + box.width / 2)} ${String(box.y + box.height / 2)})"`;
        const fade = style.opacity === 1 ? "" : ` opacity="${String(style.opacity)}"`;

        return drawn.length === 0 ? "" : `<g${turn}${fade}>${drawn.join("")}</g>`;
    }

    /** Write the part of a picture that shows, cut by its rounded box. */
    #image(shape: CanvasShape, box: CanvasBox): string {
        // place the whole picture around the box
        const { form, id } = shape;
        const size = this.canvas.options.images?.get(id);
        const source = this.#images.get(id);
        if (form.kind !== "embed" || size === undefined || source === undefined) {
            return "";
        }
        const { whole } = new CanvasPicture(shape, form, box, size);

        // mirror it across its own middle
        const { x, y, width, height } = whole;
        const mirror = form.isMirrored
            ? ` transform="translate(${String(2 * x + width)} 0) scale(-1 1)"`
            : "";
        const clip = `cut-${escape(id)}`;

        // light and color it by its adjustment
        const tone = `tone-${escape(id)}`;
        const isPlain = ImageAdjustment.isNone(form);
        const filter = isPlain ? "" : ` filter="url(#${tone})"`;

        return [
            isPlain ? "" : toneFilter(tone, form),
            `<clipPath id="${clip}">${rectangle(box, form.radius, "")}</clipPath>`,
            `<g clip-path="url(#${clip})">`,
            `<image x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}"${mirror}${filter} preserveAspectRatio="none" href="${escape(source)}"/>`,
            "</g>",
        ].join("");
    }

    /** Write a freehand stroke by its outline, over the fill of a closed one. */
    #stroke(shape: CanvasShape): string {
        // move its points from the shape's corner onto the canvas
        const { form, style } = shape;
        if (form.kind !== "stroke") {
            return "";
        }
        const origin = this.canvas.origin(shape);
        const points = form.points.map((value, i) =>
            i % 3 === 0 ? origin.x + value : i % 3 === 1 ? origin.y + value : value,
        );
        const places = Array.from({ length: Math.floor(points.length / 3) }, (_, i) => ({
            x: points[i * 3] ?? 0,
            y: points[i * 3 + 1] ?? 0,
        }));

        // fill it, then ink its line
        const { mark, solid: marker } = swatches[style.color];
        const { solid, tint } = swatches[style.background];
        const isFilled = form.isClosed && style.fill !== "none";
        const fill = this.#color(style.fill === "solid" ? solid : tint);
        const outline = Ink.path(new Ink(STROKES[style.stroke], form.pen).outline(points));
        const isMarker = form.pen === "highlighter";
        const ink = `fill="${this.#color(isMarker ? marker : mark)}"`;
        const share = isMarker ? ` fill-opacity="${String(HIGHLIGHT_UNDER / 100)}"` : "";

        return [
            isFilled ? `<path d="${Ink.path(places)}" fill="${fill}"/>` : "",
            `<path d="${outline}" ${ink}${share}/>`,
        ].join("");
    }

    /** Write a shape's text in its lines, wrapped as wide as the shape. */
    #text(shape: CanvasShape, box: CanvasBox): string {
        // leave out shapes without a text
        const { form, label, style } = shape;
        if (label.trim() === "" || form.kind === "embed" || form.kind === "group") {
            return "";
        }

        // write a frame's title above it, any other text in the shape's look
        const faces = { sans: font.text, serif: font.display, mono: font.code };
        const isTitle = form.kind === "frame";
        const size = isTitle ? TITLE_SIZE : TEXT_SIZES[style.text];
        const face = this.#read("font-family", isTitle ? font.text : faces[style.font]);
        const { text, tintText, label: own } = swatches[style.color];
        const { label: over } = swatches[style.background];
        const ink = isTitle
            ? color.mutedForeground
            : form.kind === "box"
              ? style.fill === "solid"
                  ? over
                  : tintText
              : form.kind === "note"
                ? style.fill === "solid"
                    ? own
                    : tintText
                : text;

        // wrap it
        const inset = form.kind === "box" || form.kind === "note" ? INSETS[form.kind] : 0;
        const width = form.kind === "arrow" || isTitle ? Infinity : box.width - inset * 2;
        this.#context.font = `${String(size)}px ${face}`;
        const lines = label.split("\n").flatMap((line) => this.#wrap(line, width));
        const height = lines.length * size * TEXT_LINE;
        const middle = form.kind === "arrow" ? this.canvas.arrow(shape).middle : undefined;
        const top =
            middle !== undefined
                ? middle.y - height / 2
                : isTitle
                  ? box.y - height
                  : form.kind === "text"
                    ? box.y
                    : {
                          top: box.y + inset,
                          middle: box.y + (box.height - height) / 2,
                          bottom: box.y + box.height - inset - height,
                      }[style.verticalAlign];

        // align its lines
        const align = middle !== undefined ? "center" : isTitle ? "start" : style.align;
        const x =
            middle?.x ??
            { start: box.x + inset, center: box.x + box.width / 2, end: box.x + box.width - inset }[
                align
            ];
        const anchor = { start: "start", center: "middle", end: "end" }[align];
        const spans = lines.map(
            (line, index) =>
                `<tspan x="${String(x)}" y="${String(Math.round((top + size + index * size * TEXT_LINE) * 100) / 100)}">${escape(line)}</tspan>`,
        );

        // cover an arrow's line behind its label
        const wide = Math.max(...lines.map((line) => this.#context.measureText(line).width));
        const ground =
            middle === undefined
                ? ""
                : rectangle(
                      {
                          x: middle.x - wide / 2 - LABEL_GAP,
                          y: top,
                          width: wide + LABEL_GAP * 2,
                          height,
                      },
                      0,
                      `fill="${this.#color(color.background)}"`,
                  );

        return `${ground}<text font-family="${escape(face)}" font-size="${String(size)}" text-anchor="${anchor}" fill="${this.#color(ink)}">${spans.join("")}</text>`;
    }

    /** Break a line of text between words where it runs past a width. */
    #wrap(line: string, width: number): readonly string[] {
        // gather words into runs
        const lines: string[] = [];
        let run = "";
        for (const word of line.split(" ")) {
            // extend the run while it fits
            const longer = run === "" ? word : `${run} ${word}`;
            if (run === "" || this.#context.measureText(longer).width <= width) {
                run = longer;
            } else {
                lines.push(run);
                run = word;
            }
        }

        return [...lines, run];
    }

    /** Write the paint of a shape's edge and fill. */
    #paint(style: CanvasStyle, isFillable: boolean, isSolid = false): string {
        // read the edge, the fill and the dashes as the canvas draws them
        const { mark } = swatches[style.color];
        const { tint, solid } = swatches[style.background];
        const width = STROKES[style.stroke];
        const fill = isSolid
            ? mark
            : isFillable && style.fill !== "none"
              ? style.fill === "solid"
                  ? solid
                  : tint
              : undefined;
        const dashes = DASHES[style.dash].map((share) => share * width);

        return [
            `fill="${fill === undefined ? "none" : this.#color(fill)}"`,
            `stroke="${this.#color(mark)}"`,
            `stroke-width="${String(width)}"`,
            'stroke-linecap="round" stroke-linejoin="round"',
            ...(dashes.length === 0 ? [] : [`stroke-dasharray="${dashes.join(" ")}"`]),
        ].join(" ");
    }

    /** Read a color of the theme as the red, green and blue every tool knows. */
    #color(value: string): string {
        // read each color once
        const known = this.#colors.get(value);
        if (known !== undefined) {
            return known;
        }

        // paint a pixel in it over the ground, as translucent colors show, and read it back
        for (const paint of [color.background, value]) {
            this.#context.fillStyle = this.#read("color", paint);
            this.#context.fillRect(0, 0, 1, 1);
        }
        const [red = 0, green = 0, blue = 0] = this.#context.getImageData(0, 0, 1, 1).data;
        const hex = `#${[red, green, blue].map((each) => each.toString(16).padStart(2, "0")).join("")}`;
        this.#colors.set(value, hex);

        return hex;
    }

    /** Read the computed value of a property in the view. */
    #read(property: "color" | "font-family", value: string): string {
        // set it on an element of the view for a moment
        const probe = this.view.ownerDocument.createElement("span");
        probe.style.setProperty(property, value);
        this.view.append(probe);
        const read = getComputedStyle(probe).getPropertyValue(property);
        probe.remove();

        return read;
    }
}

/** Write a rounded rectangle, each corner at most half the shorter side. */
function rectangle(box: CanvasBox, radius: number, paint: string): string {
    const { x, y, width, height } = box;
    const round = Math.min(radius, width / 2, height / 2);

    return `<rect x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}" rx="${String(round)}" ${paint}/>`;
}

/** Write the step of a filter that scales each color and moves it by a share of the range. */
function scale(slope: number, intercept: number): string {
    const line = `type="linear" slope="${String(slope)}" intercept="${String(intercept)}"`;

    return `<feComponentTransfer><feFuncR ${line}/><feFuncG ${line}/><feFuncB ${line}/></feComponentTransfer>`;
}

/** Write an adjustment as a filter, in the steps the canvas's own takes. */
function toneFilter(id: string, adjustment: ImageAdjustment): string {
    // scale the light, then the contrast around the middle
    const { brightness, contrast, saturation } = ImageAdjustment.factors(adjustment);

    // move each color towards its gray, or away from it
    const rows = LUMINANCE.map((_, row) =>
        LUMINANCE.map((share, column) =>
            String(share * (1 - saturation) + (row === column ? saturation : 0)),
        ).join(" "),
    );
    const matrix = `${rows.map((row) => `${row} 0 0`).join(" ")} 0 0 0 1 0`;

    return [
        `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">`,
        scale(brightness, 0),
        scale(contrast, (1 - contrast) / 2),
        `<feColorMatrix type="matrix" values="${matrix}"/>`,
        "</filter>",
    ].join("");
}

/** Write text so XML reads it as text. */
function escape(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}
