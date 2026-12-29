import { defineScenario } from "@destack/scenario";
import { createSignal, Show, type JSX, useEnvironment } from "@destack/view";
import { present } from "@destack/schema";
import { viewInteraction } from "@destack/view/scenario";
import { Drawing } from "@destack/view/media";
import { Canvas, CanvasShapes, CanvasViewport } from "../canvas/index.ts";
import { PLAN } from "../canvas/canvas.scenario.tsx";

/** A cover a capture drew: its address and what it is. */
interface Captured {
    /** The image's address. */
    readonly source: string;
    /** The image's type and size, such as `image/webp 960x480`. */
    readonly label: string;
}

/** Draw a box red in light and blue in dark, and its dark cover once captured. */
function Capture(): JSX.Element {
    // capture the box on a press
    let box: HTMLDivElement | undefined;
    const [captured, setCaptured] = createSignal<Captured | undefined>(undefined);
    const environment = useEnvironment();
    const capture = async () => {
        const blob = await Drawing.capture(present(box, "the box"), "dark", environment.network);
        const bitmap = await createImageBitmap(blob);
        setCaptured({
            source: URL.createObjectURL(blob),
            label: `${blob.type} ${String(bitmap.width)}x${String(bitmap.height)}`,
        });
    };

    return (
        <div style={{ "--fill": "light-dark(rgb(220, 40, 40), rgb(40, 40, 220))" }}>
            {/* Box */}
            <div
                ref={box}
                style={{
                    width: "400px",
                    height: "200px",
                    background: "var(--fill)",
                    color: "white",
                }}
            >
                Captured
            </div>
            <button
                type="button"
                onClick={() => void environment.scheduler.task(capture).catch(reportError)}
            >
                Capture
            </button>

            {/* Picture and its type and size */}
            <Show when={captured()}>
                {(shown) => (
                    <figure>
                        <img src={shown().source} alt="Picture" width="320" />
                        <figcaption>{shown().label}</figcaption>
                    </figure>
                )}
            </Show>
        </div>
    );
}

/** Capture a light page's box in the dark scheme as a WebP, its longest side 960 pixels. */
export const drawingCapture = defineScenario({
    of: Capture,
    interaction: viewInteraction,
    name: "capture",
    parameters: {},
    render: () => <Capture />,
    when: [{ click: { role: "button", name: "Capture" } }],
    then: [{ text: { css: "figcaption" }, is: "image/webp 960x480" }],
});

/** Draw the plan on a card-sized canvas, and its dark cover once captured. */
function CaptureCanvas(): JSX.Element {
    // capture the canvas on a press
    let box: HTMLDivElement | undefined;
    const [captured, setCaptured] = createSignal<string | undefined>(undefined);
    const environment = useEnvironment();
    const capture = async () => {
        // read the canvas, the box's one child
        const canvas = present(box, "the canvas").firstElementChild;
        if (!(canvas instanceof HTMLElement)) {
            throw new TypeError("cannot capture the canvas: it is no element");
        }

        // capture it dark
        const blob = await Drawing.capture(canvas, "dark", environment.network);
        setCaptured(URL.createObjectURL(blob));
    };

    return (
        <div>
            {/* Canvas */}
            <div ref={box} style={{ display: "grid", width: "480px", height: "320px" }}>
                <Canvas shapes={PLAN} name="Plan" newId={() => "shape"}>
                    <CanvasViewport>
                        <CanvasShapes />
                    </CanvasViewport>
                </Canvas>
            </div>
            <button
                type="button"
                onClick={() => void environment.scheduler.task(capture).catch(reportError)}
            >
                Capture
            </button>

            {/* Picture */}
            <Show when={captured()}>
                {(source) => <img src={source()} alt="Picture" width="480" />}
            </Show>
        </div>
    );
}

/** Capture a canvas's shapes with their colors in the dark scheme. */
export const drawingCanvas = defineScenario({
    of: CaptureCanvas,
    interaction: viewInteraction,
    name: "canvas",
    parameters: {},
    render: () => <CaptureCanvas />,
    when: [{ click: { role: "button", name: "Capture" } }],
    then: [{ count: { role: "img", name: "Picture" }, is: 1 }],
});
