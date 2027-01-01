import * as style from "@destack/style";
import { swatch } from "@destack/theme/tokens.stylex";
import { type ArrowEnds, ArrowPath } from "@destack/ui/canvas/arrow";
import { createSignal, For, onSettled, usePageWindow } from "@destack/view";
import { createRAF } from "@destack/view/primitives/raf";
import { BLEED, Marker, type Stroke } from "../demo/marker";

/** How many times the page's strokes the pen is as thick, by the width of the screen. */
const PEN = { compact: 1.4, wide: 2.2 } as const;

/** The pixels between an element and where an arrow starts or ends, past the ring. */
const CLEARANCE = 10;

/** How far an arrow heads straight out and straight in, as shares of its way across. */
const PULL = { out: 0.7, in: 0.5 } as const;

/** An arrow with an open head at its end. */
const ENDS: ArrowEnds = { kind: "arrow", startHead: "none", endHead: "arrow" };

/** What the pen draws on a picture. */
type Drawn = {
    /** The name of the picture. */
    readonly name: string;
    /** The elements circled together. */
    readonly ring: string | undefined;
    /** The element an arrow to the next picture starts at. */
    readonly link: string | undefined;
};

/** A box on the screen, in the pen's pixels. */
type Box = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};

/** Draw the rings on the pictures, and the arrows from one picture to the next. */
export function Trace(properties: { readonly pictures: readonly Drawn[] }) {
    // follow the elements until their apps stand still
    const { size } = usePageWindow();
    const pen = () => (size() === "compact" ? PEN.compact : PEN.wide);
    const [strokes, setStrokes] = createSignal<readonly (Stroke & { readonly at: string })[]>([], {
        equals: (one, other) => JSON.stringify(one) === JSON.stringify(other),
    });
    const [, start] = createRAF(() => void setStrokes(strokesOf(properties.pictures, pen())));
    onSettled(start);

    return (
        <svg aria-hidden="true" {...style.attrs(styles.trace)}>
            <g transform={`scale(${String(pen())})`}>
                <For each={strokes()} keyed={false}>
                    {(stroke) => (
                        <path
                            d={stroke().path}
                            stroke-width={stroke().width}
                            transform={stroke().at}
                        />
                    )}
                </For>
            </g>
        </svg>
    );
}

/** Draw every ring and arrow where the elements stand now. */
function strokesOf(pictures: readonly Drawn[], pen: number) {
    return pictures.flatMap(({ name, ring, link }, index) => {
        // circle the elements by the hand of the site's notes
        const circled = ring === undefined ? undefined : boxOf(name, ring, pen);
        const rings =
            circled === undefined
                ? []
                : new Marker(name).ring(circled.width, circled.height, "loop").map((stroke) => ({
                      ...stroke,
                      at: `translate(${String(circled.x - BLEED)} ${String(circled.y - BLEED)})`,
                  }));

        // join the picture to the ring of the next
        const next = pictures[index + 1];
        const from = link === undefined ? undefined : boxOf(name, link, pen);
        const to = next?.ring === undefined ? undefined : boxOf(next.name, next.ring, pen);

        return from === undefined || to === undefined
            ? rings
            : [...rings, { path: arrowOf(from, to), width: 3.4, at: "" }];
    });
}

/** Measure the box around the elements of a picture, undefined before they show. */
function boxOf(name: string, selector: string, pen: number): Box | undefined {
    // find the elements
    const picture = document.querySelector(`[data-picture="${name}"]`);
    const boxes = [...(picture?.querySelectorAll(selector) ?? [])].map((element) =>
        element.getBoundingClientRect(),
    );
    if (boxes.length === 0) {
        return undefined;
    }

    // join their boxes
    const x = Math.min(...boxes.map(({ left }) => left));
    const y = Math.min(...boxes.map(({ top }) => top));
    const width = Math.max(...boxes.map(({ right }) => right)) - x;
    const height = Math.max(...boxes.map(({ bottom }) => bottom)) - y;

    return { x: x / pen, y: y / pen, width: width / pen, height: height / pen };
}

/** Write the path of an arrow from the right of one box to the left of another. */
function arrowOf(from: Box, to: Box): string {
    // head straight out and straight in
    const start = { x: from.x + from.width + CLEARANCE, y: from.y + from.height / 2 };
    const end = { x: to.x - CLEARANCE, y: to.y + to.height / 2 };
    const way = end.x - start.x;
    const out = { x: start.x + way * PULL.out, y: start.y };
    const into = { x: end.x - way * PULL.in, y: end.y };

    // aim the head along the way in
    const line = { start, middle: start, end, corners: [into] };
    const heads = ArrowPath.heads(ENDS, line).map(({ path }) => path);
    const points = [out, into, end].map(({ x, y }) => `${String(x)} ${String(y)}`);

    return [`M ${String(start.x)} ${String(start.y)} C ${points.join(" ")}`, ...heads].join(" ");
}

/** The styles of the strokes. */
const styles = style.create({
    trace: {
        blockSize: "100%",
        fill: "none",
        inlineSize: "100%",
        inset: 0,
        overflow: "visible",
        pointerEvents: "none",
        position: "absolute",
        stroke: swatch.accentSolid,
        strokeLinecap: "round",
        strokeLinejoin: "round",
    },
});
