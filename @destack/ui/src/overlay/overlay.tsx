import { t } from "@destack/locale";
import { Submission } from "@destack/object/client";
import { schema, Uuid } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    flush,
    type JSX,
    onSettled,
    Show,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { redo, undo } from "@destack/view/declare";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { FileDialog } from "@destack/view/primitives/dialog";
import { ActionButton, MenuAction } from "../action/index.ts";
import { Button } from "../button/index.ts";
import {
    Canvas,
    CanvasChange,
    CanvasColor,
    CanvasFooter,
    CanvasMenu,
    CanvasSelection,
    CanvasShape,
    CanvasShapes,
    type CanvasTool,
    CanvasToolbar,
    CanvasTools,
    CanvasUndo,
    CanvasViewport,
    useCanvas,
} from "../canvas/index.ts";
import { useOverflow } from "../overflow/index.ts";
import { ToolbarSeparator } from "../toolbar/index.ts";
import { AnnotationArea, AnnotationFrame } from "./area.tsx";
import {
    chooseArea,
    clearArea,
    clearAnnotation,
    closeOverlay,
    copyPicture,
    hideTools,
    savePicture,
} from "./action.ts";

/** The tools a person draws on a screen with, the hand leaving presses to the page. */
const TOOLS: readonly CanvasTool[] = [
    "hand",
    "select",
    "laser",
    "draw",
    "highlighter",
    "note",
    "arrow",
    "box",
    "text",
    "eraser",
];

/** What a person leaves on the screen: the shapes, and the part of it a picture shows. */
export const Annotation = schema.object({
    /** The shapes, back to front. */
    shapes: schema.array(CanvasShape).readonly(),
    /** The part a picture shows, null for the whole screen. */
    area: AnnotationArea.nullable(),
});
/** What a person leaves on the screen. */
export type Annotation = schema.Infer<typeof Annotation>;

/** A screen with nothing drawn. */
const BLANK: Annotation = { shapes: [], area: null };

/** The styles of a drawing. */
const styles = style.create({
    screen: { position: "absolute", inset: 0 },
    // stay above the bar at the bottom of a phone
    footer: { insetBlockEnd: `calc(${space[4]} + env(safe-area-inset-bottom))` },
    hidden: { visibility: "hidden" },
});

/** The properties of a drawing. */
export interface CanvasOverlayProperties {
    /** The drawing the person left, undefined for none. */
    readonly annotation: Annotation | undefined;
    /** Store the drawing after each change, undefined once nothing is left. */
    readonly onAnnotationChange: (annotation: Annotation | undefined) => void;
    /** Take a picture of the page or an area of it, absent where the device cannot. */
    readonly capture?: ((area?: AnnotationArea) => Promise<Blob>) | undefined;
    /** Tell the owner whether presses go to the page behind, which is inert otherwise. */
    readonly onPassingChange: (isPassing: boolean) => void;
    /** Close the drawing. */
    readonly onClose: () => void;
}

/** Render a clear layer to draw on over the page, whose drawing the owner stores. */
export function CanvasOverlay(properties: CanvasOverlayProperties): JSX.Element {
    // show the drawing the person left, and retain each step for Undo
    const locale = useLocale();
    const environment = useEnvironment();
    const [steps, setSteps] = createSignal<readonly Annotation[]>([], { ownedWrite: true });
    const [step, setStep] = createSignal(0, { ownedWrite: true });
    const annotation = (): Annotation => steps()[step()] ?? properties.annotation ?? BLANK;
    const store = (next: Annotation): void =>
        properties.onAnnotationChange(
            next.shapes.length === 0 && next.area === null ? undefined : next,
        );
    const add = (next: Annotation): void => {
        // add a step after this one, in place of those taken back
        const at = untrack(step);
        const before = untrack(annotation);
        setSteps((all) => [...all.slice(0, at), before, next]);
        setStep(at + 1);
        store(next);
    };
    const change = (made: CanvasChange): Submission<unknown> => {
        const before = untrack(annotation);
        add({ ...before, shapes: CanvasChange.apply(made, before.shapes) });

        return new Submission(Promise.resolve(), Promise.resolve());
    };

    return (
        <Canvas
            shapes={annotation().shapes}
            name={locale().render(t.context("title")`Picture`)}
            newId={() => Uuid.v4(environment.random)}
            onShapesChange={change}
            backdrop={null}
            tools={TOOLS}
            isFixed
            xstyle={styles.screen}
        >
            <CanvasViewport>
                <CanvasShapes />
                <CanvasSelection />
            </CanvasViewport>
            <OverlayTools
                capture={properties.capture}
                step={step()}
                count={steps().length}
                isBlank={annotation().shapes.length === 0 && annotation().area === null}
                area={annotation().area}
                onAreaChange={(area) => add({ ...untrack(annotation), area })}
                onStep={(next) => {
                    setStep(next);
                    store(untrack(steps)[next] ?? BLANK);
                }}
                onClear={() => add(BLANK)}
                onPassingChange={(isPassing) => properties.onPassingChange(isPassing)}
                onClose={() => properties.onClose()}
            />
        </Canvas>
    );
}

/** Render the tools, and run the actions of the drawing around them. */
function OverlayTools(
    properties: Omit<CanvasOverlayProperties, "annotation" | "onAnnotationChange"> & {
        /** The step the drawing stands at. */
        readonly step: number;
        /** How many steps there are. */
        readonly count: number;
        /** The part of the screen a picture shows, null for the whole. */
        readonly area: AnnotationArea | null;
        /** Change that part. */
        readonly onAreaChange: (area: AnnotationArea | null) => void;
        /** Whether nothing is drawn, and a picture shows the whole screen. */
        readonly isBlank: boolean;
        /** Remove everything drawn. */
        readonly onClear: () => void;
        /** Show the drawing at a step. */
        readonly onStep: (step: number) => void;
    },
): JSX.Element {
    // start with a pen that shows on any page
    const canvas = useCanvas();
    const actions = useActions();
    const locale = useLocale();
    const environment = useEnvironment();
    const [isHidden, setHidden] = createSignal(false, { ownedWrite: true });

    // stop choosing an area once the person picks a tool
    const [isChoosing, setChoosing] = createSignal(
        () => {
            void canvas.tool();

            return false;
        },
        { ownedWrite: true },
    );
    let element: HTMLElement | undefined;
    const focused = globalThis.document?.activeElement;
    untrack(() => {
        canvas.use("draw");
        canvas.restyle({ color: "red", background: "red", stroke: "large" });
    });

    // tell the owner once the hand leaves presses to the page
    createEffect(
        () => canvas.isPassing(),
        (isPassing) => {
            if (isPassing) {
                canvas.select([]);
            }
            properties.onPassingChange(isPassing);
        },
    );

    // show hidden tools by a press or a key, which does nothing else
    const isCapturable = () => properties.capture !== undefined;
    const show = (event: Event): void => {
        if (untrack(isHidden)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            setHidden(false);
        }
    };

    // show the area within the screen, whose size changes
    const shownArea = (): AnnotationArea | null => {
        const { width, height } = canvas.view();
        const { area } = properties;

        return area === null || width === 0 ? area : AnnotationArea.fit(area, { width, height });
    };

    // take a picture without the tools and the selection
    const picture = async (view: HTMLElement): Promise<Blob> => {
        // refuse a device that takes none
        const capture = untrack(() => properties.capture);
        if (capture === undefined) {
            throw new TypeError("cannot take a picture: the device takes none");
        }

        // hide them
        canvas.select([]);
        setHidden(true);
        flush();
        try {
            // wait until the page shows them hidden
            await nextFrame(view);
            await nextFrame(view);

            // measure the area from the corner of the page
            const area = untrack(shownArea);
            const { left, top } = view.getBoundingClientRect();

            return area === null
                ? await capture()
                : await capture({ ...area, x: area.x + left, y: area.y + top });
        } finally {
            setHidden(false);
        }
    };

    // return to the drawing with the area as it is
    const finish = (): void => {
        setChoosing(false);
        element
            ?.closest("[data-slot=canvas]")
            ?.querySelector<HTMLElement>("[data-slot=canvas-viewport]")
            ?.focus();
    };

    // listen on the layer, before the canvas does
    onSettled(() => {
        // find the layer around the tools
        const view = element?.closest<HTMLElement>("[data-slot=canvas]");
        if (view === null || view === undefined) {
            return undefined;
        }

        // take the keys
        const viewport = view.querySelector<HTMLElement>("[data-slot=canvas-viewport]");
        viewport?.focus();

        // handle the pictures
        const dialog = new FileDialog(view.ownerDocument, environment.clock);
        const handled = [
            actions.handle(
                copyPicture,
                {
                    isEnabled: isCapturable,
                    run: () => writeClipboard([new ClipboardItem({ "image/png": picture(view) })]),
                },
                view,
            ),
            actions.handle(
                savePicture,
                {
                    isEnabled: isCapturable,
                    run: async () => {
                        const name = untrack(locale).render(t.context("title")`Picture`);
                        dialog.save(await picture(view), `${name}.png`);
                    },
                },
                view,
            ),

            // handle the steps
            actions.handle(
                undo,
                {
                    isEnabled: () => properties.step > 0,
                    run: () => properties.onStep(untrack(() => properties.step) - 1),
                },
                view,
            ),
            actions.handle(
                redo,
                {
                    isEnabled: () => properties.step < properties.count - 1,
                    run: () => properties.onStep(untrack(() => properties.step) + 1),
                },
                view,
            ),

            actions.handle(
                clearAnnotation,
                {
                    isEnabled: () => !properties.isBlank,
                    run: () => {
                        canvas.select([]);
                        properties.onClear();
                    },
                },
                view,
            ),

            // handle the area
            actions.handle(
                chooseArea,
                {
                    isEnabled: isCapturable,
                    run: () => {
                        // start a little inside the screen
                        canvas.select([]);
                        if (untrack(() => properties.area) === null) {
                            const { width, height } = view.getBoundingClientRect();
                            properties.onAreaChange(AnnotationArea.start({ width, height }));
                        }
                        setChoosing(true);
                    },
                },
                view,
            ),
            actions.handle(
                clearArea,
                {
                    isEnabled: () => properties.area !== null,
                    run: () => {
                        properties.onAreaChange(null);
                        finish();
                    },
                },
                view,
            ),

            // handle the tools
            actions.handle(
                hideTools,
                {
                    run: () => {
                        // take the focus from the hidden tools, so Escape shows them again
                        canvas.select([]);
                        viewport?.focus();
                        setHidden(true);
                    },
                },
                view,
            ),
            actions.handle(closeOverlay, { run: () => properties.onClose() }, view),
        ];

        // show hidden tools by a press or Escape, and leave an Escape that ends something else
        let isIdle = true;
        const listening = new AbortController();
        const { signal } = listening;
        view.addEventListener("pointerdown", show, { capture: true, signal });
        view.addEventListener(
            "keydown",
            (event) => {
                // end choosing an area, and nothing else
                const isEnd = event.key === "Enter" || event.key === "Escape";
                const isOnButton = event.target instanceof HTMLButtonElement;
                if (untrack(isChoosing) && isEnd && !(isOnButton && event.key === "Enter")) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    finish();

                    return;
                }
                isIdle = untrack(
                    () =>
                        canvas.editing() === undefined &&
                        canvas.sketch() === undefined &&
                        canvas.selection().length === 0,
                );
                if (event.key === "Escape") {
                    show(event);
                }
            },
            { capture: true, signal },
        );

        // close by an Escape with nothing else to end
        view.addEventListener(
            "keydown",
            (event) => {
                if (event.key === "Escape" && isIdle && !event.defaultPrevented) {
                    properties.onClose();
                }
            },
            { signal },
        );

        return () => {
            listening.abort();
            handled.forEach((unhandle) => unhandle());

            // return the focus once the page behind takes it again
            view.ownerDocument.defaultView?.requestAnimationFrame(() => {
                if (focused instanceof HTMLElement && focused.isConnected) {
                    focused.focus();
                }
            });
        };
    });

    return (
        <>
            {/* Area */}
            <AnnotationFrame
                area={shownArea()}
                isEditing={isChoosing()}
                isHidden={isHidden()}
                onAreaChange={(area) => properties.onAreaChange(area)}
            />

            {/* Tools, or the buttons of the area while the person chooses it */}
            <CanvasFooter
                ref={(created: HTMLElement) => (element = created)}
                xstyle={[styles.footer, isHidden() && styles.hidden]}
            >
                <Show
                    when={isChoosing()}
                    fallback={
                        <CanvasToolbar>
                            <CanvasTools />
                            <CanvasColor />
                            <CanvasUndo />
                            <OverlayButton action={clearAnnotation} />
                            <ToolbarSeparator />
                            <Show when={properties.capture !== undefined}>
                                <OverlayButton action={chooseArea} />
                                <OverlayButton action={copyPicture} />
                                <OverlayButton action={savePicture} />
                            </Show>
                            <CanvasMenu>
                                <MenuAction action={redo} />
                                <MenuAction action={hideTools} />
                            </CanvasMenu>
                            <OverlayButton action={closeOverlay} />
                        </CanvasToolbar>
                    }
                >
                    <CanvasToolbar>
                        <ActionButton action={clearArea} variant="ghost" size="sm" />
                        <ToolbarSeparator />
                        <OverlayButton action={copyPicture} />
                        <OverlayButton action={savePicture} />
                        <Button size="sm" onClick={() => finish()}>
                            {locale().render(t.context("action")`Done`)}
                        </Button>
                    </CanvasToolbar>
                </Show>
            </CanvasFooter>
        </>
    );
}

/** Render an action of the drawing as an icon, always beside the tools. */
function OverlayButton(properties: {
    /** The action. */
    readonly action: typeof copyPicture;
}): JSX.Element {
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element, priority: () => Infinity });

    return (
        <ActionButton
            ref={(created: HTMLElement) => (element = created)}
            action={properties.action}
            variant="ghost"
            size="sm"
            isIconOnly
        />
    );
}

/** Wait for the next frame of a view. */
async function nextFrame(view: HTMLElement): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    view.ownerDocument.defaultView?.requestAnimationFrame(() => resolve());
    await promise;
}
