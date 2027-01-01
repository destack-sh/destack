import { field } from "@destack/object";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { For, type JSX, omit, onSettled, Show, useLocale } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
    type Render,
} from "../render/index.ts";
import { Slider, type SliderProperties } from "../slider/index.ts";
import {
    CropperContext,
    CropperState,
    type CropperOptions,
    type CropPosition,
    useCropper,
} from "./state.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The share of the image an arrow key moves the part by. */
const STEP = 0.01;

/** The steps an arrow key takes with Shift. */
const LARGE_STEP = 10;

/** How much a key zooms in or out. */
const ZOOM_STEP = 0.1;

/** How much a turn of the wheel zooms, in shares for each pixel. */
const WHEEL_ZOOM = 0.002;

/** The sides and corners handles move. */
const POSITIONS = [
    "top",
    "top-right",
    "right",
    "bottom-right",
    "bottom",
    "bottom-left",
    "left",
    "top-left",
] as const;

/** The room around a handle that takes presses. */
const HANDLE = size[1];

/** The shade over the rest of the image, wider than any view. */
const SCRIM = "0 0 0 9999px rgb(0 0 0 / 0.5)";

/** The lines at the thirds of the frame, along one side. */
const LINES = `transparent calc(100% / 3), rgb(255 255 255 / 0.6) 0 calc(100% / 3 + ${stroke.border}), transparent 0 calc(200% / 3), rgb(255 255 255 / 0.6) 0 calc(200% / 3 + ${stroke.border}), transparent 0`;

/** The lines at the thirds of the frame. */
const THIRDS = `linear-gradient(to right, ${LINES}), linear-gradient(to bottom, ${LINES})`;

/** The styles of a cropper and its parts. */
const styles = style.create({
    cropper: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        minWidth: 0,
        width: "100%",
    },
    viewport: {
        position: "relative",
        width: "100%",
        aspectRatio: "4 / 3",
        overflow: "hidden",
        borderRadius: radius[4],
        backgroundColor: color.muted,
        touchAction: "none",
        userSelect: "none",
        // measure from the left, as images are
        direction: "ltr",
        opacity: { default: 1, ":is([data-disabled])": 0.5 },
    },
    // cover what the page shows, where a press starts another part
    screen: {
        position: "absolute",
        inset: 0,
        width: "auto",
        aspectRatio: "auto",
        borderRadius: 0,
        backgroundColor: "transparent",
        cursor: "crosshair",
    },
    grab: {
        cursor: {
            default: "grab",
            ":is([data-dragging])": "grabbing",
            ":is([data-disabled])": "default",
        },
    },
    image: {
        position: "absolute",
        maxWidth: "none",
        pointerEvents: "none",
    },
    imageAt: (left: string, top: string, width: string, height: string, transform: string) => ({
        left,
        top,
        width,
        height,
        transform,
    }),
    waiting: {
        visibility: "hidden",
    },
    selection: {
        position: "absolute",
        boxSizing: "border-box",
        // dim the rest of the image
        boxShadow: SCRIM,
        outlineStyle: "solid",
        outlineWidth: stroke.border,
        outlineColor: { default: "white", ":focus-visible": color.ring },
        outlineOffset: 0,
        cursor: "move",
        forcedColorAdjust: "none",
    },
    focusable: {
        outlineWidth: { default: stroke.border, ":focus-visible": stroke.ring },
    },
    still: {
        cursor: "inherit",
    },
    round: {
        borderRadius: radius.full,
    },
    at: (left: string, top: string, width: string, height: string) => ({
        left,
        top,
        width,
        height,
    }),
    grid: {
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        borderRadius: "inherit",
        pointerEvents: "none",
        opacity: { default: 0, ":is([data-shown])": 1 },
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        backgroundImage: THIRDS,
    },
    handle: {
        position: "absolute",
        width: HANDLE,
        height: HANDLE,
        translate: "-50% -50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        "::before": {
            content: "''",
            width: space[2],
            height: space[2],
            borderRadius: radius.full,
            borderWidth: stroke.border,
            borderStyle: "solid",
            borderColor: color.border,
            backgroundColor: { default: "white", [media.forcedColors]: "Highlight" },
        },
    },
    zoom: {
        flexGrow: 1,
        minWidth: 0,
    },
});

/** The place of each handle on the frame, and the way it moves. */
const handles = style.create({
    top: { left: "50%", top: 0, cursor: "ns-resize" },
    "top-right": { left: "100%", top: 0, cursor: "nesw-resize" },
    right: { left: "100%", top: "50%", cursor: "ew-resize" },
    "bottom-right": { left: "100%", top: "100%", cursor: "nwse-resize" },
    bottom: { left: "50%", top: "100%", cursor: "ns-resize" },
    "bottom-left": { left: 0, top: "100%", cursor: "nesw-resize" },
    left: { left: 0, top: "50%", cursor: "ew-resize" },
    "top-left": { left: 0, top: 0, cursor: "nwse-resize" },
});

/** The properties of an element of a cropper, the native element's attributes included. */
export type CropperElementProperties<Target extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties of a cropper. */
export type CropperProperties = CropperElementProperties & CropperOptions;

/** Share the part of an image a person crops with its parts. */
export function Cropper(properties: CropperProperties): JSX.Element {
    const state = new CropperState(properties);
    const rest = omit(
        properties,
        "target",
        "value",
        "defaultValue",
        "onValueChange",
        "onValueCommitted",
        "aspectRatio",
        "fixedCropArea",
        "rotation",
        "defaultRotation",
        "onRotationChange",
        "flip",
        "defaultFlip",
        "onFlipChange",
        "onZoomChange",
        "minWidth",
        "minHeight",
        "maxZoom",
        "disabled",
    );

    return (
        <CropperContext value={state}>
            {renderElement("div", "cropper", rest, styles.cropper, {
                role: "group" as const,
                get "data-disabled"() {
                    return properties.disabled === true ? "" : undefined;
                },
            })}
        </CropperContext>
    );
}

/** Render the view of the image, which a drag moves and a wheel or two fingers zoom. */
export function CropperViewport(properties: CropperElementProperties): JSX.Element {
    // follow the size of the view
    const state = useCropper();
    let element: HTMLElement | undefined;
    onSettled(() => {
        if (element === undefined) {
            return undefined;
        }
        const view = element;
        const measure = (): void =>
            state.resize({ width: view.clientWidth, height: view.clientHeight });
        measure();
        const resizes = new ResizeObserver(measure);
        resizes.observe(view);

        // zoom by the wheel in place of the page's scrolling
        const listening = new AbortController();
        view.addEventListener("wheel", (event) => zoomBy(event, state, view), {
            passive: false,
            signal: listening.signal,
        });

        return () => {
            resizes.disconnect();
            listening.abort();
        };
    });

    return renderElement(
        "div",
        "cropper-viewport",
        properties,
        () => [
            styles.viewport,
            state.options.fixedCropArea === true && styles.grab,
            state.options.target === "view" && styles.screen,
        ],
        {
            ref: (created: HTMLElement) => (element = created),
            get "data-dragging"() {
                return state.isMoving() ? "" : undefined;
            },
            get "data-disabled"() {
                return state.options.disabled === true ? "" : undefined;
            },
            onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
                // move the image below a frame that stays, by one finger or two
                if (state.options.fixedCropArea === true) {
                    pan(event, state);
                }
                // take another part by a drag beside the frame
                else if (state.options.target === "view" && !event.defaultPrevented) {
                    const box = event.currentTarget.getBoundingClientRect();
                    const from = { x: event.clientX - box.left, y: event.clientY - box.top };
                    drag(event, state, (x, y) =>
                        state.span(from, { x: from.x + x, y: from.y + y }),
                    );
                }
            },
        },
    );
}

/** The properties of the image, the native element's attributes included. */
export type CropperImageProperties = Omit<
    JSX.ImgHTMLAttributes<HTMLImageElement>,
    "class" | "style"
> & {
    /** The StyleX styles applied after the image's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** Render the image as it stands, turned, mirrored and zoomed. */
export function CropperImage(properties: CropperImageProperties): JSX.Element {
    // put its middle where the turned one's is
    const state = useCropper();
    const placed = () => {
        // place it by its middle
        const image = state.image() ?? { width: 0, height: 0 };
        const turned = state.turned();
        const scale = state.scale();
        const origin = state.origin();

        return styles.imageAt(
            `${String(origin.x + (turned.width * scale) / 2)}px`,
            `${String(origin.y + (turned.height * scale) / 2)}px`,
            `${String(image.width * scale)}px`,
            `${String(image.height * scale)}px`,
            `translate(-50%, -50%) scale(${state.mirror().horizontal ? "-1" : "1"}, ${state.mirror().vertical ? "-1" : "1"}) rotate(${String(state.rotation())}deg)`,
        );
    };

    // leave one without a size of its own, such as some drawings
    const load = (element: HTMLImageElement): void => {
        if (element.naturalWidth > 0 && element.naturalHeight > 0) {
            state.load(element);
        }
    };

    return renderElement(
        "img",
        "cropper-image",
        properties,
        () => [styles.image, state.image() === undefined ? styles.waiting : placed()],
        {
            alt: "",
            draggable: "false" as const,
            // take one that loaded before too, such as from the browser's store
            ref: (element: HTMLImageElement) => (element.complete ? load(element) : undefined),
            onLoad: (event) => load(event.currentTarget),
        },
    );
}

/** The properties people change in a crop frame's controls and inspector. */
const CROPPER_SELECTION_PROPERTIES = {
    cropShape: field
        .enum({
            rectangle: { title: t.context("option")`Rectangle` },
            circle: { title: t.context("option")`Circle` },
        })
        .labeled(t.context("label")`shape`)
        .described(t`The shape of the frame, a circle as of a profile picture.`)
        .default("rectangle"),
};

/** Render the frame around the part, with its thirds and its handles. */
export const CropperSelection = defineComponent({
    name: "cropperSelection",
    properties: CROPPER_SELECTION_PROPERTIES,
    render(
        properties: RenderProperties<CropperElementProperties, typeof CROPPER_SELECTION_PROPERTIES>,
    ): JSX.Element {
        // move the part by a drag or the keys
        const state = useCropper();
        const locale = useLocale();
        const rest = omit(properties, "cropShape", "children");
        const isFixed = (): boolean => state.options.fixedCropArea === true;
        const placed = () => {
            const frame = state.frame();

            return styles.at(
                `${String(frame.x)}px`,
                `${String(frame.y)}px`,
                `${String(frame.width)}px`,
                `${String(frame.height)}px`,
            );
        };
        const words = (): string => {
            const { width, height } = state.area();

            return locale().render(
                t`${locale().number(Math.round(width))} by ${locale().number(Math.round(height))} pixels`,
            );
        };

        return (
            <Show when={state.image()}>
                {renderElement(
                    "div",
                    "cropper-selection",
                    rest,
                    () => [
                        styles.selection,
                        styles.focusable,
                        isFixed() && styles.still,
                        properties.cropShape === "circle" && styles.round,
                        placed(),
                    ],
                    {
                        role: "group" as const,
                        get tabindex() {
                            return state.options.disabled === true ? undefined : 0;
                        },
                        get "aria-label"() {
                            return locale().render(t.context("title")`Crop area`);
                        },
                        get "aria-description"() {
                            return words();
                        },
                        onPointerDown: (
                            event: PointerEvent & { readonly currentTarget: HTMLElement },
                        ) => {
                            // move the part, the image where the frame stays
                            if (!isFixed()) {
                                drag(event, state, (x, y, from) => state.moveBy(x, y, from));
                            }
                        },
                        onKeyDown: (event: KeyboardEvent) => press(event, state),
                        get children() {
                            return contentOr(properties, () => (
                                <>
                                    <CropperGrid />
                                    <Show when={!isFixed()}>
                                        <For each={POSITIONS}>
                                            {(position) => <CropperHandle position={position} />}
                                        </For>
                                    </Show>
                                </>
                            ));
                        },
                    },
                )}
            </Show>
        );
    },
});

/** The properties of the frame around the part, its native attributes included. */
export type CropperSelectionProperties = ComponentProperties<typeof CropperSelection>;

/** The properties people change in a crop grid's controls and inspector. */
const CROPPER_GRID_PROPERTIES = {
    keepShown: field
        .boolean()
        .labeled(t.context("label")`always shown`)
        .described(t`Shows the thirds at rest too, as well as while something moves.`)
        .default(false),
};

/** Render the thirds of the frame, shown while something moves. */
export const CropperGrid = defineComponent({
    name: "cropperGrid",
    properties: CROPPER_GRID_PROPERTIES,
    render(
        properties: RenderProperties<CropperElementProperties, typeof CROPPER_GRID_PROPERTIES>,
    ): JSX.Element {
        const state = useCropper();
        const rest = omit(properties, "keepShown");

        return renderElement("div", "cropper-grid", rest, styles.grid, {
            "aria-hidden": "true" as const,
            get "data-shown"() {
                return state.isMoving() || properties.keepShown ? "" : undefined;
            },
        });
    },
});

/** The properties of the thirds of the frame, their native attributes included. */
export type CropperGridProperties = ComponentProperties<typeof CropperGrid>;

/** The properties of a handle. */
export type CropperHandleProperties = CropperElementProperties & {
    /** The side or corner it moves. */
    readonly position: CropPosition;
};

/** Render a handle that moves a side or a corner of the frame. */
export function CropperHandle(properties: CropperHandleProperties): JSX.Element {
    const state = useCropper();
    const rest = omit(properties, "position");

    return renderElement(
        "div",
        "cropper-handle",
        rest,
        () => [styles.handle, handles[properties.position]],
        {
            "aria-hidden": "true" as const,
            get "data-position"() {
                return properties.position;
            },
            onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
                event.stopPropagation();
                drag(event, state, (x, y, from) => state.resizeBy(properties.position, x, y, from));
            },
        },
    );
}

/** Render a slider that zooms the image. */
export function CropperZoom(
    properties: Omit<SliderProperties, "value" | "min" | "max" | "onValueChange">,
): JSX.Element {
    const state = useCropper();
    const locale = useLocale();

    return (
        <Slider
            aria-label={locale().render(t.context("label")`Zoom`)}
            step={0.01}
            format={{ style: "percent" }}
            {...properties}
            data-slot="cropper-zoom"
            disabled={properties.disabled === true || state.options.disabled === true}
            min={1}
            max={state.maxZoom()}
            value={[Math.min(state.zoom(), state.maxZoom())]}
            onValueChange={([zoom]) => {
                if (zoom !== undefined) {
                    state.zoomTo(zoom);
                }
            }}
            onValueCommitted={() => state.commit()}
            xstyle={[styles.zoom, properties.xstyle]}
        />
    );
}

/** Render the button that turns the image a quarter. */
export function CropperRotate(
    properties: ButtonProperties & {
        /** The way it turns, to the right by default. */
        readonly direction?: 1 | -1;
    },
): JSX.Element {
    // turn it the way the owner says
    const state = useCropper();
    const locale = useLocale();
    const rest = omit(properties, "direction");

    return (
        <Button
            isIconOnly
            data-slot="cropper-rotate"
            variant="ghost"

            aria-label={locale().render(
                properties.direction === -1
                    ? t.context("action")`Rotate left`
                    : t.context("action")`Rotate right`,
            )}
            disabled={state.options.disabled === true}
            {...mergeProperties({ onClick: () => state.rotate(properties.direction) }, rest)}
        >
            {contentOr(properties, () => (
                <Icon icon={properties.direction === -1 ? "rotate-ccw" : "rotate-cw"} />
            ))}
        </Button>
    );
}

/** Render the button that mirrors the image. */
export function CropperFlip(
    properties: ButtonProperties & {
        /** The axis it mirrors along, from left to right by default. */
        readonly axis?: "horizontal" | "vertical";
    },
): JSX.Element {
    // mirror it the way the owner says
    const state = useCropper();
    const locale = useLocale();
    const rest = omit(properties, "axis");
    const isVertical = (): boolean => properties.axis === "vertical";

    return (
        <Button
            isIconOnly
            data-slot="cropper-flip"
            variant="ghost"

            aria-label={locale().render(
                isVertical()
                    ? t.context("action")`Flip vertically`
                    : t.context("action")`Flip horizontally`,
            )}
            disabled={state.options.disabled === true}
            {...mergeProperties({ onClick: () => state.flip(properties.axis) }, rest)}
        >
            {contentOr(properties, () => (
                <Icon icon={isVertical() ? "flip-vertical" : "flip-horizontal"} />
            ))}
        </Button>
    );
}

/** Follow a pointer that drags something, in pixels of the image. */
function drag(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    state: CropperState,
    follow: (x: number, y: number, from: ReturnType<CropperState["area"]>) => void,
): void {
    // leave other buttons, and follow until the pointer lets go
    if (event.button !== 0 || state.options.disabled === true) {
        return;
    }
    const { clientX, clientY, pointerId } = event;
    const target: HTMLElement = event.currentTarget;
    event.preventDefault();
    target.setPointerCapture(pointerId);
    const from = state.area();
    const scale = state.scale();
    state.setMoving(true);
    const listening = new AbortController();
    const { signal } = listening;
    const end = (): void => {
        listening.abort();
        state.setMoving(false);
    };
    target.addEventListener(
        "pointermove",
        (step) => follow((step.clientX - clientX) / scale, (step.clientY - clientY) / scale, from),
        { signal },
    );
    target.addEventListener("pointerup", end, { signal });
    target.addEventListener(
        "pointercancel",
        () => {
            follow(0, 0, from);
            end();
        },
        { signal },
    );
}

/** Move the image by a finger or a mouse, and zoom it by two fingers. */
function pan(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    state: CropperState,
): void {
    // leave other buttons, and fingers while some are followed
    const view: HTMLElement = event.currentTarget;
    if (event.button !== 0 || state.options.disabled === true || state.isMoving()) {
        return;
    }
    event.preventDefault();
    state.setMoving(true);
    const points = new Map([[event.pointerId, { x: event.clientX, y: event.clientY }]]);
    view.setPointerCapture(event.pointerId);
    const middle = () => {
        // read the middle of the fingers, and how far apart they are
        const [first = { x: 0, y: 0 }, second = first] = [...points.values()];

        return {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2,
            spread: Math.hypot(first.x - second.x, first.y - second.y),
        };
    };
    let last = middle();
    const listening = new AbortController();
    const { signal } = listening;
    const leave = ({ pointerId }: PointerEvent): void => {
        points.delete(pointerId);
        last = middle();
        if (points.size === 0) {
            listening.abort();
            state.setMoving(false);
        }
    };
    view.addEventListener(
        "pointerdown",
        (added) => {
            // follow a second finger too
            if (points.size === 1) {
                points.set(added.pointerId, { x: added.clientX, y: added.clientY });
                view.setPointerCapture(added.pointerId);
                last = middle();
            }
        },
        { signal },
    );
    view.addEventListener(
        "pointermove",
        (step) => {
            // zoom by how far apart the fingers are, then move by their middle
            if (!points.has(step.pointerId)) {
                return;
            }
            points.set(step.pointerId, { x: step.clientX, y: step.clientY });
            const next = middle();
            if (last.spread > 0 && next.spread > 0) {
                state.zoomTo(
                    (state.zoom() * next.spread) / last.spread,
                    pointOf(next, state, view),
                );
            }
            state.moveBy((last.x - next.x) / state.scale(), (last.y - next.y) / state.scale());
            last = next;
        },
        { signal },
    );
    view.addEventListener("pointerup", leave, { signal });
    view.addEventListener("pointercancel", leave, { signal });
}

/** Zoom by a wheel about the pointer. */
function zoomBy(event: WheelEvent, state: CropperState, view: HTMLElement): void {
    if (state.options.fixedCropArea === true && state.options.disabled !== true) {
        event.preventDefault();
        const point = pointOf({ x: event.clientX, y: event.clientY }, state, view);
        state.zoomTo(state.zoom() * (1 - event.deltaY * WHEEL_ZOOM), point);
    }
}

/** Read the point of the image below a point of the screen. */
function pointOf(
    point: { readonly x: number; readonly y: number },
    state: CropperState,
    view: HTMLElement,
) {
    const box = view.getBoundingClientRect();
    const origin = state.origin();

    return {
        x: (point.x - box.left - origin.x) / state.scale(),
        y: (point.y - box.top - origin.y) / state.scale(),
    };
}

/** Move, resize or zoom the part by a key. */
function press(event: KeyboardEvent, state: CropperState): void {
    // read the way an arrow goes, and how far
    const ways: Readonly<Record<string, readonly [number, number]>> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
    };
    const way = ways[event.key];
    const turned = state.turned();
    const distance = STEP * Math.min(turned.width, turned.height);
    const zoom = event.key === "+" || event.key === "=" ? 1 : event.key === "-" ? -1 : 0;
    if (
        (way === undefined && zoom === 0) ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey
    ) {
        return;
    }
    event.preventDefault();

    // resize by Alt, zoom by plus and minus, else move
    const steps = event.shiftKey && way !== undefined ? LARGE_STEP : 1;
    const [x, y] = [(way?.[0] ?? 0) * steps * distance, (way?.[1] ?? 0) * steps * distance];
    if (zoom !== 0) {
        state.zoomTo(state.zoom() + zoom * ZOOM_STEP);
    } else if (event.altKey && state.options.fixedCropArea !== true) {
        state.resizeBy(x === 0 ? "bottom" : "right", x, y);
    } else {
        state.moveBy(x, y);
    }
    state.commit();
}
