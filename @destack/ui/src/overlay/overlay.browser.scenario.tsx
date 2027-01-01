import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, Show } from "@destack/view";
import { ViewError } from "@destack/view/error";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { Card, CardContent, CardHeader, CardTitle } from "../card/index.ts";
import { Toaster } from "../toast/index.ts";
import type { AnnotationArea } from "./area.tsx";
import { CanvasOverlay, type Annotation, type CanvasOverlayProperties } from "./overlay.tsx";

/** The layer a person draws on. */
const PLANE = { css: "[data-slot=canvas-viewport]" };

/** The frame around the part of the page a picture shows. */
const AREA = { role: "group", name: "Crop area" };

/** The steps of a release. */
const STEPS = ["Draft", "Review", "Ship"] as const;

/** The styles of the page behind. */
const styles = style.create({
    page: { position: "relative", blockSize: "100%", overflow: "hidden" },
    cards: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
        gap: space[4],
        padding: space[6],
    },
});

/** A page with cards, and a layer to draw on over the cards. */
function Page(properties: Pick<CanvasOverlayProperties, "capture">): JSX.Element {
    // follow the finished steps and the drawing
    const [done, setDone] = createSignal<readonly string[]>([]);
    const [isOpen, setOpen] = createSignal(false);
    const [taken, setTaken] = createSignal<AnnotationArea | undefined>(undefined);
    const [isPassing, setPassing] = createSignal(false, { ownedWrite: true });

    // leave the drawing on the page
    const [annotation, setAnnotation] = createSignal<Annotation | undefined>(undefined, {
        ownedWrite: true,
    });

    // note the part of each picture
    const capture = () => {
        const take = properties.capture;

        return take === undefined
            ? undefined
            : async (area?: AnnotationArea) => {
                  setTaken(area);

                  return await take();
              };
    };

    return (
        <Toaster>
            <div {...style.attrs(surface.page, styles.page)}>
                <div inert={isOpen() && !isPassing()} {...style.attrs(styles.cards)}>
                    <For each={STEPS}>
                        {(step) => (
                            <Card>
                                <CardHeader>
                                    <CardTitle>{step}</CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <Button onClick={() => void setDone((all) => [...all, step])}>
                                        {done().includes(step) ? `${step} done` : `Finish ${step}`}
                                    </Button>
                                </CardContent>
                            </Card>
                        )}
                    </For>
                    <Button onClick={() => void setOpen(true)}>Draw on screen</Button>
                    <Show when={taken()}>
                        {(area) => (
                            <output>
                                {`Took ${area().width} × ${area().height} at ${area().x}, ${area().y}`}
                            </output>
                        )}
                    </Show>
                </div>
                <Show when={isOpen()}>
                    <CanvasOverlay
                        annotation={annotation()}
                        onAnnotationChange={(next) => void setAnnotation(next)}
                        capture={capture()}
                        onPassingChange={(next) => void setPassing(next)}
                        onClose={() => void setOpen(false)}
                    />
                </Show>
            </div>
        </Toaster>
    );
}

/** Open the drawing from the page. */
const OPEN = { click: { role: "button", name: "Draw on screen" } } as const;

/** Draw on a page, press a button of the page behind, take a step back and close. */
export const overlayDraw = defineScenario({
    of: CanvasOverlay,
    interaction: viewInteraction,
    name: "draw",
    layout: "fullscreen",
    render: () => <Page capture={() => Promise.resolve(new Blob([], { type: "image/png" }))} />,
    when: [
        OPEN,

        // circle a card
        { pointerMove: PLANE, position: { x: 250, y: 60 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 120, y: 30 } },
        { pointerMove: PLANE, position: { x: 30, y: 90 } },
        { pointerMove: PLANE, position: { x: 130, y: 170 } },
        { pointerMove: PLANE, position: { x: 260, y: 110 } },
        { pointerMove: PLANE, position: { x: 230, y: 50 } },
        { pointerUp: {}, then: [{ count: { css: "[data-stroke]" }, is: 1 }] },

        // highlight a title
        { press: "Shift+D" },
        { pointerMove: PLANE, position: { x: 360, y: 69 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 424, y: 68 } },
        { pointerUp: {} },

        // point at it
        { press: "a" },
        { pointerMove: PLANE, position: { x: 420, y: 320 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 250, y: 190 } },
        { pointerUp: {}, then: [{ count: { css: "[data-shape]" }, is: 3 }] },

        // pull a note out of a card and write on it
        { press: "n" },
        { pointerMove: PLANE, position: { x: 800, y: 110 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 880, y: 300 } },
        { pointerUp: {} },
        { fill: { css: "textarea" }, value: "Can we do this today?" },
        { press: "Escape" },

        // press a button behind the drawing, which stays
        { press: "h" },
        {
            click: { role: "button", name: "Finish Draft" },
            then: [
                { count: { role: "button", name: "Draft done" }, is: 1 },
                { count: { css: "[data-shape]" }, is: 5 },
            ],
        },

        // take the words back, then the note with its arrow
        {
            click: { role: "button", name: "Undo" },
            then: [{ count: { text: "Can we do this today?" }, is: 0 }],
        },
        {
            click: { role: "button", name: "Undo" },
            then: [{ count: { css: "[data-shape]" }, is: 3 }],
        },

        // hide the tools, and show them by a press that draws nothing
        { click: { role: "button", name: "Canvas menu" } },
        {
            click: { role: "menuitem", name: "Hide tools" },
            then: [{ count: { role: "toolbar", name: "Tools" }, is: 0 }],
        },
        { press: "Escape", then: [{ count: { role: "toolbar", name: "Tools" }, is: 1 }] },

        // close it, back where the focus was
        {
            click: { role: "button", name: "Close" },
            then: [
                { count: { css: "[data-slot=canvas]" }, is: 0 },
                { focused: {}, is: "Draw on screen" },
            ],
        },

        // find the drawing again, and frame a part of the page by a drag beside the frame
        { ...OPEN, then: [{ count: { css: "[data-shape]" }, is: 3 }] },
        {
            click: { role: "button", name: "Choose area" },
            then: [{ count: AREA, is: 1 }],
        },
        { pointerMove: { css: "[data-slot=cropper-viewport]" }, position: { x: 20, y: 20 } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=cropper-viewport]" }, position: { x: 620, y: 320 } },
        { pointerUp: {}, then: [{ count: { text: "600 × 300" }, is: 1 }] },

        // move a side by the keys, and take the picture of that part
        { press: "Alt+ArrowRight" },
        { click: { role: "button", name: "Save picture" } },
        {
            click: { role: "button", name: "Done" },
            then: [
                { count: AREA, is: 0 },
                { count: { text: "Took 608 × 300 at 20, 20" }, is: 1 },
            ],
        },

        // open the frame again, and end it by a key
        {
            click: { role: "button", name: "Choose area" },
            then: [{ count: { text: "608 × 300" }, is: 1 }],
        },
        { press: "Escape", then: [{ count: AREA, is: 0 }] },

        // clear it and take that back
        {
            click: { role: "button", name: "Clear" },
            then: [{ count: { css: "[data-shape]" }, is: 0 }],
        },
        {
            click: { role: "button", name: "Undo" },
            then: [{ count: { css: "[data-shape]" }, is: 3 }],
        },
    ],
});

/** Tell a person who refuses to share the screen that no picture was taken. */
export const overlayRefuse = defineScenario({
    of: CanvasOverlay,
    interaction: viewInteraction,
    name: "refuse",
    layout: "fullscreen",
    render: () => (
        <Page
            capture={() =>
                Promise.reject(
                    ViewError.of(
                        "SCREEN_DENIED",
                        "screen is forbidden: the browser cannot share it",
                    ),
                )
            }
        />
    ),
    when: [
        OPEN,
        { click: { role: "button", name: "Save picture" } },

        // find the tools again beside the message
        {
            pointerMove: PLANE,
            position: { x: 600, y: 400 },
            then: [
                { count: { text: "The screen was not shared." }, is: 1 },
                { count: { role: "toolbar", name: "Tools" }, is: 1 },
            ],
        },
    ],
});

/** Draw with a finger on a phone, which takes its own pictures. */
export const overlayPhone = defineScenario({
    of: CanvasOverlay,
    interaction: viewInteraction,
    name: "phone",
    layout: "fullscreen",
    globals: { device: "phone" },
    render: () => <Page />,
    when: [
        {
            ...OPEN,
            then: [
                { count: { role: "radio", name: "Draw", checked: true }, is: 1 },
                { count: { role: "button", name: "Undo" }, is: 1 },
                { count: { role: "button", name: "Copy picture" }, is: 0 },
                { count: { role: "button", name: "Save picture" }, is: 0 },
                { count: { role: "button", name: "Close" }, is: 1 },
            ],
        },
        { pointerMove: PLANE, position: { x: 60, y: 120 } },
        { pointerDown: {} },
        { pointerMove: PLANE, position: { x: 200, y: 60 } },
        { pointerMove: PLANE, position: { x: 320, y: 140 } },
        { pointerUp: {}, then: [{ count: { css: "[data-stroke]" }, is: 1 }] },
    ],
});
