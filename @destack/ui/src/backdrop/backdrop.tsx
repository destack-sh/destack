import * as style from "@destack/style";
import { createSignal, type JSX, onSettled, untrack, useEnvironment } from "@destack/view";
import { createMutationObserver } from "@destack/view/primitives/mutation-observer";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import { type CanvasSize, fit, resolve } from "./host.ts";

/** A picture painted by code: a size at a moment in the colours where it stands. */
export interface Painter<Name extends string> {
    /** The name a static page finds its canvases by, such as `sky-plate`. */
    readonly name: string;
    /** The milliseconds between paints, as fast as its picture changes. */
    readonly interval: number;
    /** The CSS colours it paints with by name, such as a theme's variables. */
    readonly colors: Readonly<Record<Name, string>>;
    /** Paint onto a context of a size at a time in milliseconds, in its colours resolved. */
    readonly paint: (
        context: CanvasRenderingContext2D,
        size: CanvasSize,
        time: number,
        colors: Readonly<Record<Name, string>>,
    ) => void;
}

/** The properties of a canvas. */
export interface CanvasProperties<Name extends string> {
    /** What paints it, such as `Sky.of(zone).plate`. */
    readonly painter: Painter<Name>;
    /** The content drawn over it. */
    readonly children?: JSX.Element;
    /** The caller's styles. */
    readonly xstyle?: style.Styles;
}

/** Fill a box with a painter's picture behind its content, in the colours where it stands. */
export function Canvas<Name extends string>(properties: CanvasProperties<Name>): JSX.Element {
    // fit the canvas to its box and paint it in its colours now, then each interval and on each resize
    const { clock } = useEnvironment();
    const [canvas, setCanvas] = createSignal<HTMLCanvasElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const paint = () => {
        const painted = untrack(canvas);
        const fitted = painted === undefined ? undefined : fit(painted);
        if (painted !== undefined && fitted !== undefined) {
            const { painter } = properties;
            const colors = resolve(painted, painter.colors);
            painter.paint(fitted.context, fitted.size, clock.now(), colors);
        }
    };
    onSettled(() => {
        // paint once mounted, then each interval
        paint();
        const interval = clock.setInterval(paint, properties.painter.interval);

        return () => clock.clearInterval(interval);
    });
    createResizeObserver(canvas, paint);

    // paint again as the page's theme or appearance changes its colours
    createMutationObserver(() => document.documentElement, { attributes: true }, paint);

    return (
        <div data-slot="canvas" {...style.attrs(styles.root, properties.xstyle)}>
            {/* The picture */}
            <canvas
                ref={(created: HTMLCanvasElement) => setCanvas(created)}
                aria-hidden="true"
                data-painter={properties.painter.name}
                {...style.attrs(styles.canvas)}
            />
            <div {...style.attrs(styles.content)}>{properties.children}</div>
        </div>
    );
}

/** The styles of a canvas: its box, the picture filling it, the content over it. */
const styles = style.create({
    root: {
        position: "relative",
        minInlineSize: 0,
    },
    canvas: {
        position: "absolute",
        inset: 0,
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        pointerEvents: "none",
    },
    content: {
        position: "relative",
        blockSize: "100%",
    },
});
