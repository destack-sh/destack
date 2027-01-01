import { type Message, type NumberFormat, t } from "@destack/locale";
import { type Action, type ActionInputs, ImageAdjustment } from "@destack/object";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { SWATCHES } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { color, radius, shadow, size, space, stroke } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    onFlush,
    Show,
    untrack,
    useAction,
    useActions,
    useContext,
    useLocale,
    usePageWindow,
} from "@destack/view";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { MenuActionInput } from "../action/action-menu.tsx";
import { FieldSizeContext } from "../field/index.ts";
import { ActionButton } from "../action/action-button.tsx";
import { downloadItem } from "../action/action.ts";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { InspectorField, InspectorFieldGroup } from "../inspector/index.ts";
import { Overflow, OverflowMenuItem, useOverflow } from "../overflow/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { mergeProperties, type RenderAttributes } from "../render/index.ts";
import { Slider } from "../slider/index.ts";
import { Toolbar } from "../toolbar/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import {
    adjustPictures,
    alignShapes,
    cropPicture,
    distributeShapes,
    groupShapes,
    openPicture,
    replacePicture,
    roundCorners,
    styleAlign,
    styleColor,
    styleDash,
    styleFill,
    styleFont,
    styleStroke,
    styleText,
    swapShapeSides,
    tidyShapes,
    ungroupShapes,
} from "./action.ts";
import { type CanvasImage, CanvasImagesContext } from "./image.ts";
import { CanvasPalette, CanvasSwatch } from "./palette.tsx";
import { CanvasState, GROW_OFFSET, GROW_OFFSET_BELOW, isPictureForm, useCanvas } from "./state.ts";
import { type CanvasBox, type CanvasStyle } from "./shape.ts";

/** The screen pixels between a selection and its toolbar, clear of the handles around it. */
const SELECTION_GAP = GROW_OFFSET + 12;

/** The screen pixels below a selection to its toolbar, clear of its comments and handles. */
const SELECTION_GAP_BELOW = GROW_OFFSET_BELOW + 12;

/** The screen pixels a toolbar stays away from the edges of the view. */
const EDGE = 8;

/** The most canvas pixels the slider rounds a corner by, past which a person types them. */
const MOST_RADIUS = 100;

/** The parts of an image's light and color, in the order they apply. */
const ADJUSTMENTS = [
    { name: "exposure", title: t.context("label")`Exposure` },
    { name: "contrast", title: t.context("label")`Contrast` },
    { name: "saturation", title: t.context("label")`Saturation` },
] as const satisfies readonly { readonly name: keyof ImageAdjustment; readonly title: unknown }[];

/** The styles of the toolbar of a selection. */
const styles = style.create({
    toolbar: (left: string, top: string) => ({
        left,
        top,
    }),
    frame: {
        position: "absolute",
        // cover the comments
        zIndex: 1,
        boxSizing: "border-box",
        maxInlineSize: `calc(100% - ${space[4]})`,
        padding: space[1],
        borderRadius: radius[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.overlay,
    },
    // wait unseen until it is measured
    unplaced: { visibility: "hidden" },
    // fit a finger
    button: {
        blockSize: { default: size[2], [media.pointerCoarse]: size[3] },
        inlineSize: { default: size[2], [media.pointerCoarse]: size[3] },
    },
    swatch: { inlineSize: space[4], blockSize: space[4] },
    palette: { padding: space[2] },
    sliders: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) 7ch",
        alignItems: "center",
        columnGap: space[3],
        rowGap: space[2],
    },
    value: { textAlign: "end", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" },
    reset: { gridColumn: "1 / -1", justifySelf: "end" },
});

/** Place a toolbar beside a selection: above it, else below, else at the top of the view. */
export function placeBeside(
    box: CanvasBox,
    toolbar: Pick<CanvasBox, "width" | "height">,
    view: Pick<CanvasBox, "width" | "height">,
): { readonly x: number; readonly y: number } {
    // center it on the selection, inside the view
    const centered = box.x + (box.width - toolbar.width) / 2;
    const x = Math.max(EDGE, Math.min(centered, view.width - toolbar.width - EDGE));

    // choose the first side with room
    const above = box.y - SELECTION_GAP - toolbar.height;
    const below = box.y + box.height + SELECTION_GAP_BELOW;
    const isBelow = below + toolbar.height + EDGE <= view.height;

    return { x, y: above >= EDGE ? above : isBelow ? below : EDGE };
}

/** Render the actions of the selected shapes beside them, the rest in its menu. */
export function CanvasSelectionToolbar(properties: {
    /** The items of its menu. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the selection on screen
    const canvas = useCanvas();
    const pageWindow = usePageWindow();
    const images = useContext(CanvasImagesContext);
    const box = createMemo(
        () => {
            // stay beside the whole of a picture under crop, else beside the selection
            const cropped = canvas.editingPicture();
            const selected =
                cropped === undefined
                    ? canvas.selected(canvas.selection())
                    : CanvasState.turn(
                          cropped.whole,
                          CanvasState.center(cropped.box),
                          cropped.shape.rotation,
                      );

            return selected === undefined ? undefined : canvas.toScreen(selected);
        },
        { equals: (one, other) => CanvasState.isSame(one, other) },
    );
    const isInView = ({ x, y, width, height }: CanvasBox) => {
        const view = canvas.view();

        return x < view.width && y < view.height && x + width > 0 && y + height > 0;
    };

    // show it at rest without an inspector beside, which has the same controls
    const isShown = createMemo(() => {
        // read what the person does
        const at = box();
        const isResting = !canvas.isDragging() && !canvas.isDrawing();
        const isUseful = canvas.isEditable() || images.single() !== undefined;

        return (
            !pageWindow.isInspecting() && at !== undefined && isResting && isUseful && isInView(at)
        );
    });

    return (
        <Show when={isShown()}>
            <SelectionToolbar box={box()}>{properties.children}</SelectionToolbar>
        </Show>
    );
}

/** Render the toolbar at a selection's box. */
function SelectionToolbar(properties: {
    /** The box on screen, none without a selection. */
    readonly box: CanvasBox | undefined;
    /** The items of its menu. */
    readonly children: JSX.Element;
}): JSX.Element {
    // place it once it is measured
    const canvas = useCanvas();
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const measured = createElementSize(element);
    const placed = createMemo(
        () => {
            const { width, height } = measured;

            return properties.box === undefined || width === null || height === null || width === 0
                ? undefined
                : placeBeside(properties.box, { width, height }, canvas.view());
        },
        { equals: (one, other) => one?.x === other?.x && one?.y === other?.y },
    );

    return (
        <Toolbar
            ref={(created: HTMLElement) => void setElement(created)}
            data-slot="canvas-selection-toolbar"
            aria-label={locale().render(t.context("label")`Selection`)}
            xstyle={[
                surface.popover,
                styles.frame,
                styles.toolbar(`${String(placed()?.x ?? 0)}px`, `${String(placed()?.y ?? 0)}px`),
                placed() === undefined && styles.unplaced,
            ]}
        >
            <Overflow>
                <SelectionControls />
                <Show when={canvas.isEditable()}>
                    <SelectionMenu>{properties.children}</SelectionMenu>
                </Show>
            </Overflow>
        </Toolbar>
    );
}

/** Render the controls of what is selected, by its kind. */
function SelectionControls(): JSX.Element {
    // read whether one shape or several are selected, and the kind of one
    const canvas = useCanvas();
    const images = useContext(CanvasImagesContext);
    const isSeveral = () => canvas.selection().length > 1;
    const form = () => {
        const [id] = canvas.selection();

        return id === undefined || isSeveral() ? undefined : canvas.byId().get(id)?.form;
    };
    const kind = createMemo(() => form()?.kind);
    const isStyled = (part: keyof CanvasStyle) => canvas.looks()[part].length > 0;
    const isPicture = createMemo(() => {
        const single = form();

        return single !== undefined && isPictureForm(single);
    });

    return (
        <>
            {/* Several shapes */}
            <Show when={isSeveral()}>
                <SelectionChoice action={alignShapes} />
                <SelectionChoice action={distributeShapes} />
                <SelectionButton action={tidyShapes} />
                <SelectionButton action={groupShapes} />
            </Show>

            {/* One frame or group */}
            <Show when={kind() === "frame"}>
                <SelectionButton action={swapShapeSides} />
            </Show>
            <Show when={kind() === "group"}>
                <SelectionButton action={ungroupShapes} />
            </Show>

            {/* One picture */}
            <Show when={canvas.isEditable() && images.single() !== undefined}>
                <SelectionButton action={cropPicture} />
                <SelectionButton action={replacePicture} />
            </Show>
            <Show when={canvas.isEditable() && isPicture()}>
                <CornersControl />
            </Show>
            <Show when={images.single()}>
                {(image) => (
                    <>
                        <Show when={canvas.isEditable()}>
                            <AdjustControl />
                            <DescriptionControl image={image()} />
                        </Show>
                        <SelectionButton action={openPicture} />
                        <SelectionButton action={downloadItem} />
                    </>
                )}
            </Show>

            {/* Look */}
            <Show when={isStyled("color")}>
                <CanvasColor />
            </Show>
            <Show when={isStyled("fill")}>
                <SelectionChoice action={styleFill} />
            </Show>
            <Show when={isStyled("stroke")}>
                <SelectionChoice action={styleStroke} />
            </Show>
            <Show when={isStyled("dash")}>
                <SelectionChoice action={styleDash} />
            </Show>
            <Show when={isStyled("text")}>
                <SelectionChoice action={styleText} />
            </Show>
            <Show when={isStyled("font")}>
                <SelectionChoice action={styleFont} />
            </Show>
            <Show when={isStyled("align")}>
                <SelectionChoice action={styleAlign} />
            </Show>
        </>
    );
}

/** Render an action of the selection as a button, in the menu where it does not fit. */
function SelectionButton<Inputs extends ActionInputs>(properties: {
    /** The action. */
    readonly action: Action<Inputs>;
}): JSX.Element {
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element });

    return (
        <ActionButton
            ref={(created: HTMLElement) => (element = created)}
            action={properties.action}
            variant="ghost"
            size="sm"
            isIconOnly
            xstyle={styles.button}
        />
    );
}

/** Render a button that lists the choices of an action's input. */
function SelectionChoice<Inputs extends ActionInputs>(properties: {
    /** The action. */
    readonly action: Action<Inputs>;
}): JSX.Element {
    // move the choices into the menu where the button does not fit
    const [button, setButton] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const own = useAction(() => ({
        action: properties.action,
        element: button() ?? null,
        isFollowed: false,
    }));
    useOverflow().add({
        kind: "item",
        element: () => untrack(button),
        menu: () => <MenuActionInput action={properties.action} />,
    });

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(trigger) => (
                    <OpeningButton
                        trigger={trigger}
                        title={properties.action.title}
                        icon={properties.action.icon}
                        isDisabled={button() !== undefined && !own.isEnabled()}
                        onCreate={(created) => onFlush(() => void setButton(created))}
                    />
                )}
            />
            <DropdownMenuContent align="center" side="top">
                <MenuActionInput action={properties.action} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render an icon button that opens something, its title in its tooltip. */
function OpeningButton(properties: {
    /** What it opens, as people read it. */
    readonly title: Message;
    /** Its icon, none for one that shows something else. */
    readonly icon?: IconName | undefined;
    /** Whether it opens nothing now. */
    readonly isDisabled: boolean;
    /** The attributes of what it opens. */
    readonly trigger: RenderAttributes;
    /** Receive the button once it is created. */
    readonly onCreate: (element: HTMLElement) => void;
    /** What it shows without an icon. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => (
                    <Button
                        {...mergeProperties(mergeProperties(attributes, properties.trigger), {
                            ref: (created: HTMLElement) => properties.onCreate(created),
                        })}
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        disabled={properties.isDisabled}
                        aria-label={locale().render(properties.title)}
                        xstyle={styles.button}
                    >
                        <Show when={properties.icon} fallback={properties.children}>
                            {(name) => <Icon icon={name()} />}
                        </Show>
                    </Button>
                )}
            />
            <TooltipContent>{locale().render(properties.title)}</TooltipContent>
        </Tooltip>
    );
}

/** Render the control of the color, of the selected shapes or of the next one. */
export function CanvasColor(): JSX.Element {
    // read the colors in the palette's order
    const canvas = useCanvas();
    const actions = useActions();
    const colors = () => {
        // show the color of the next shape while the tool draws none
        const { color: picked } = canvas.looks();

        return picked.length === 0
            ? [canvas.style().color]
            : SWATCHES.filter((name) => picked.includes(name));
    };

    return (
        <SelectionEditor
            title={styleColor.title}
            width="fit"
            mark={
                <span {...style.attrs(styles.swatch)}>
                    <CanvasSwatch colors={colors()} />
                </span>
            }
        >
            <div {...style.attrs(styles.palette)}>
                <CanvasPalette
                    isPicked={(name) => canvas.looks().color.includes(name)}
                    onPick={(name, element) => actions.start(styleColor, element, { color: name })}
                />
            </div>
        </SelectionEditor>
    );
}

/** Render a button whose popover edits the selection in place, always beside the others. */
function SelectionEditor(properties: {
    /** What it edits, as people read it. */
    readonly title: Message;
    /** Its icon, none for one that shows a mark. */
    readonly icon?: IconName | undefined;
    /** What its button shows without an icon. */
    readonly mark?: JSX.Element;
    /** Whether it is as wide as a form or as its content, a form by default. */
    readonly width?: "fixed" | "fit";
    /** What edits it. */
    readonly children: JSX.Element;
}): JSX.Element {
    // never fold it into the menu, which has no room for a slider
    const locale = useLocale();
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element, priority: () => Infinity });

    return (
        <Popover>
            <PopoverTrigger
                render={(trigger) => (
                    <OpeningButton
                        trigger={trigger}
                        title={properties.title}
                        icon={properties.icon}
                        isDisabled={false}
                        onCreate={(created) => (element = created)}
                    >
                        {properties.mark}
                    </OpeningButton>
                )}
            />
            <PopoverContent
                side="top"
                width={properties.width ?? "fixed"}
                aria-label={locale().render(properties.title)}
            >
                {properties.children}
            </PopoverContent>
        </Popover>
    );
}

/** Render a line of a popover: a title, a slider that shows its value at once, and the number. */
function SliderLine(properties: {
    /** What it slides, as people read it. */
    readonly title: Message;
    /** The value. */
    readonly value: number;
    /** The least value. */
    readonly min: number;
    /** The greatest value. */
    readonly max: number;
    /** The step between values. */
    readonly step: number;
    /** How the value is written. */
    readonly format?: NumberFormat;
    /** Show a value while the thumb moves. */
    readonly onSlide: (value: number) => void;
    /** Settle on a value once the thumb is released. */
    readonly onSettle: (value: number, element: Element | null) => void;
}): JSX.Element {
    const locale = useLocale();
    let element: HTMLElement | undefined;

    return (
        <>
            <span>{locale().render(properties.title)}</span>
            <Slider
                ref={(created: HTMLElement) => (element = created)}
                aria-label={locale().render(properties.title)}
                min={properties.min}
                max={properties.max}
                step={properties.step}
                {...(properties.format === undefined ? {} : { format: properties.format })}
                value={[Math.min(properties.value, properties.max)]}
                onValueChange={([next]) => next !== undefined && properties.onSlide(next)}
                onValueCommitted={([next]) =>
                    next !== undefined && properties.onSettle(next, element ?? null)
                }
            />
            <span {...style.attrs(styles.value)}>
                {locale().number(properties.value, properties.format)}
            </span>
        </>
    );
}

/** Render the control of how round the selected corners are. */
function CornersControl(): JSX.Element {
    const canvas = useCanvas();
    const actions = useActions();

    return (
        <SelectionEditor title={roundCorners.title} icon={roundCorners.icon}>
            <div {...style.attrs(text.sm, styles.sliders)}>
                <SliderLine
                    title={roundCorners.title}
                    value={canvas.radius()}
                    min={0}
                    max={MOST_RADIUS}
                    step={1}
                    onSlide={(value) => canvas.round(value)}
                    onSettle={(value, element) =>
                        actions.start(roundCorners, element, { radius: value })
                    }
                />
            </div>
        </SelectionEditor>
    );
}

/** Render the control of the light and color of the selected pictures. */
function AdjustControl(): JSX.Element {
    // read the first picture's
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    const adjusted = () => canvas.pictures()[0]?.form ?? ImageAdjustment.none;
    let reset: HTMLElement | undefined;

    return (
        <SelectionEditor title={adjustPictures.title} icon={adjustPictures.icon}>
            <div {...style.attrs(text.sm, styles.sliders)}>
                <For each={ADJUSTMENTS}>
                    {({ name, title }) => (
                        <SliderLine
                            title={title}
                            value={adjusted()[name]}
                            min={-1}
                            max={1}
                            step={0.01}
                            format={{ style: "percent" }}
                            onSlide={(value) => canvas.adjust({ [name]: value })}
                            onSettle={(value, element) =>
                                actions.start(adjustPictures, element, { [name]: value })
                            }
                        />
                    )}
                </For>
                <Button
                    ref={(created: HTMLElement) => (reset = created)}
                    variant="ghost"
                    size="sm"
                    aria-disabled={ImageAdjustment.isNone(adjusted()) ? "true" : undefined}
                    onClick={() =>
                        actions.start(adjustPictures, reset ?? null, ImageAdjustment.none)
                    }
                    xstyle={styles.reset}
                >
                    {locale().render(t.context("action")`Reset`)}
                </Button>
            </div>
        </SelectionEditor>
    );
}

/** Render the control of the words that stand for a picture, its object's subtitle. */
function DescriptionControl(properties: {
    /** The picture. */
    readonly image: CanvasImage;
}): JSX.Element {
    return (
        <Show when={properties.image.object.presentation.subtitle}>
            {(name) => (
                <SelectionEditor title={t.context("label")`Alt text`} icon="captions">
                    <FieldSizeContext value="sm">
                        <InspectorFieldGroup objects={[properties.image.reference]}>
                            <InspectorField object={properties.image.object} name={name()} />
                        </InspectorFieldGroup>
                    </FieldSizeContext>
                </SelectionEditor>
            )}
        </Show>
    );
}

/** Render the menu of the controls that do not fit, then the rest of the actions. */
function SelectionMenu(properties: {
    /** The rest of the actions. */
    readonly children: JSX.Element;
}): JSX.Element {
    // stay beside whatever fits
    const overflow = useOverflow();
    let element: HTMLElement | undefined;
    overflow.add({ kind: "item", element: () => element, priority: () => Infinity });

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(trigger) => (
                    <OpeningButton
                        trigger={trigger}
                        title={t.context("action")`More`}
                        icon="ellipsis"
                        isDisabled={false}
                        onCreate={(created) => (element = created)}
                    />
                )}
            />
            <DropdownMenuContent align="end" side="top">
                <Show when={overflow.hidden().length > 0}>
                    <For each={overflow.hidden()}>
                        {(entry) => <OverflowMenuItem entry={entry} />}
                    </For>
                    <DropdownMenuSeparator />
                </Show>
                {properties.children}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
