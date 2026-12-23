import * as style from "@destack/style";
import { AsyncBoundary } from "../boundary/index.ts";
import { space } from "@destack/theme/tokens.stylex";
import { createMemo, type JSX } from "@destack/view";
import { Loader } from "../loader/index.ts";

/** The code language of diagrams, as in Mermaid fences. */
export const DIAGRAM_LANGUAGE = "mermaid";

/** The SVG elements pele draws flowcharts, sequences, pies, Gantt, class and state charts with. */
const DIAGRAM_ELEMENTS: ReadonlySet<string> = new Set([
    "svg",
    "g",
    "defs",
    "marker",
    "path",
    "line",
    "polyline",
    "polygon",
    "rect",
    "circle",
    "ellipse",
    "text",
    "tspan",
    "title",
    "desc",
]);

/** The styles of diagrams. */
const styles = style.create({
    // a diagram centered under its code, scrolling when wide
    diagram: {
        display: "flex",
        justifyContent: "center",
        paddingBlock: space[3],
        overflowX: "auto",
    },
    // the diagram's error, in the code font
    error: {
        margin: 0,
        paddingInline: space[3],
        whiteSpace: "pre-wrap",
    },
});

/** Render a Mermaid diagram, loading each diagram kind on first use. */
export function TextDiagram(properties: {
    /** The diagram code. */
    readonly code: string;
}): JSX.Element {
    // render the diagram as SVG, following its code before the first await
    const drawn = createMemo(async () => {
        const { code } = properties;
        const { renderAsync } = await import("pele/lazy");

        // draw the error of a diagram its person still writes
        try {
            return clean((await renderAsync(code, { responsive: true })).svg);
        } catch (error) {
            return <pre {...style.attrs(styles.error)}>{String(error)}</pre>;
        }
    });

    return (
        <div
            data-slot="text-diagram"
            data-decoration=""
            contenteditable="false"
            {...style.attrs(styles.diagram)}
        >
            <AsyncBoundary fallback={<Loader />}>
                <div>{drawn()}</div>
            </AsyncBoundary>
        </div>
    );
}

/** Parse a diagram's SVG, keeping its drawing elements and dropping event handlers and links. */
function clean(svg: string): Element {
    // parse the SVG, refusing anything else
    const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    if (root.localName !== "svg") {
        throw new TypeError(`diagram is invalid: pele drew '${root.localName}', not an SVG`);
    }

    // drop each element outside the drawing set, and each handler and link
    for (const element of [root, ...root.querySelectorAll("*")]) {
        if (DIAGRAM_ELEMENTS.has(element.localName)) {
            const names = [...element.attributes].map(({ name }) => name);
            for (const name of names.filter(
                (each) => each.startsWith("on") || each.endsWith("href"),
            )) {
                element.removeAttribute(name);
            }
        } else {
            element.remove();
        }
    }

    return root;
}
