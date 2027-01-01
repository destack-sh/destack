import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    type JSX,
    onSettled,
    untrack,
    useEnvironment,
} from "@destack/view";
import { createMutationObserver } from "@destack/view/primitives/mutation-observer";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import { type BackdropSize, fit, resolve } from "./host.ts";

/** A picture painted by code: a size at a moment in the colours where it stands. */
export interface Painter<Name extends string> {
    /** The name a static page finds its canvases by, such as `sky-plate`. */
    readonly name: string;
    /** The milliseconds between paints, as fast as its picture changes, null for a still one. */
    readonly interval: number | null;
    /** The CSS colours it paints with by name, such as a theme's variables. */
    readonly colors: Readonly<Record<Name, string>>;
    /** Paint onto a context of a size at a time in milliseconds, in its colours resolved. */
    readonly paint: (
        context: CanvasRenderingContext2D,
        size: BackdropSize,
        time: number,
        colors: Readonly<Record<Name, string>>,
    ) => void;
}

/** The properties of a backdrop. */
export interface BackdropProperties<Name extends string> {
    /** What paints it, such as `Sky.of(zone).plate`. */
    readonly painter: Painter<Name>;
    /** The content drawn over it. */
    readonly children?: JSX.Element;
    /** The caller's styles. */
    readonly xstyle?: style.Styles;
}

/** Fill a box with a painter's picture behind its content, in the colours where it stands. */
export function Backdrop<Name extends string>(properties: BackdropProperties<Name>): JSX.Element {
    // track the canvas, its latest box, and resolved theme colours
    const { clock } = useEnvironment();
    const [canvas, setCanvas] = createSignal<HTMLCanvasElement | undefined>(undefined, {
        ownedWrite: true,
    });
    let colors: Record<Name, string> | undefined;
    let source: Painter<Name> | undefined;
    let box: BackdropSize | undefined;

    // fit the canvas to its box and paint it in its resolved colours
    const paint = (size?: BackdropSize) => {
        const element = untrack(canvas);
        const target = element === undefined ? undefined : fit(element, size);
        if (element !== undefined && target !== undefined) {
            const painter = untrack(() => properties.painter);
            if (colors === undefined || source !== painter) {
                colors = resolve(element, painter.colors);
                source = painter;
            }
            painter.paint(target.context, target.size, clock.now(), colors);
        }
    };

    // repaint on each painter interval once mounted
    onSettled(() => {
        // leave a still picture as painted
        const delay = properties.painter.interval;
        if (delay === null) {
            return undefined;
        }

        // paint on the clock, until the backdrop leaves
        const interval = clock.setInterval(() => paint(box), delay);

        return () => clock.clearInterval(interval);
    });

    // repaint once the painter changes
    createEffect(
        () => properties.painter,
        () => paint(box),
    );

    // paint from ResizeObserver without forcing synchronous layout
    createResizeObserver(canvas, (rectangle) => {
        box = { width: rectangle.width, height: rectangle.height };
        paint(box);
    });

    // refresh theme colours and repaint when document attributes change
    createMutationObserver(
        () => document.documentElement,
        { attributes: true },
        () => {
            colors = undefined;
            paint(box);
        },
    );

    return (
        <div data-slot="backdrop" {...style.attrs(styles.root, properties.xstyle)}>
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

/** The styles of a backdrop: its box, the picture filling it, the content over it. */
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
    // set the content in from the picture's edges, as a sheet's
    content: {
        position: "relative",
        boxSizing: "border-box",
        blockSize: "100%",
        padding: space.surfaceInset,
    },
});
