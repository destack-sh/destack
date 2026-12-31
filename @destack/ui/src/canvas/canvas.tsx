import { t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import {
    color,
    font,
    motion,
    radius,
    shadow,
    space,
    stroke,
    swatch,
} from "@destack/theme/tokens.stylex";
import { autofocus } from "@destack/view/primitives/focus";
import {
    alignShapes,
    arrangeShapes,
    commentShapes,
    copyImage,
    copyLook,
    copyShapes,
    cutShapes,
    distributeShapes,
    editShape,
    embedObject,
    exportShapes,
    flipShapes,
    cropPicture,
    openPicture,
    replacePicture,
    resetPictureSize,
    uncropPictures,
    swapShapeSides,
    groupShapes,
    importShapes,
    laser,
    type LaserPoint,
    lockShapes,
    lockTool,
    OUTLINES,
    pasteLook,
    pasteShapes,
    pointer,
    searchShapes,
    snapToGrid,
    tidyShapes,
    TOOLS,
    ungroupShapes,
    useTool,
    viewport,
} from "./action.ts";
import { ArrowPath } from "./arrow.ts";
import { backdropFill } from "./backdrop.ts";
import { pixels } from "./pixels.ts";
import { CanvasSvg } from "./svg.ts";
import { Ink, type InkSample, InkStroke } from "./ink.ts";
import { Outline } from "./outline.ts";
import { CanvasPath } from "./path.ts";
import { CanvasImages, CanvasImagesContext } from "./image.ts";
import { CanvasPalette } from "./palette.tsx";
import type { CanvasPicture } from "./picture.ts";
import { CanvasSelectionToolbar } from "./selection.tsx";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    flush,
    For,
    type JSX,
    Match,
    omit,
    onCleanup,
    onSettled,
    Show,
    Switch,
    untrack,
    useContext,
    useActions,
    useEnvironment,
    useLocale,
    useObjectAppearance,
    PRESENCE_INTERVAL,
    usePresences,
    usePageWindow,
} from "@destack/view";
import { Drawing } from "@destack/view/media";
import { FileDialog } from "@destack/view/primitives/dialog";
import type { Environment, Network } from "@destack/environment";
import type { Display } from "@destack/environment/browser";
import { readClipboard, writeClipboard } from "@destack/view/primitives/clipboard";
import { createMediaQuery } from "@destack/view/primitives/media";
import { loopFrames } from "@destack/view/primitives/raf";
import { isMotionReduced } from "@destack/view/motion";
import { MOTION_SCALE } from "@destack/theme";
import { followPerson } from "../object-presence/action.ts";
import type { IconName } from "@destack/icon";
import { Choice, Place, type Preset } from "@destack/object";
import { ChoiceIcon } from "../choice-icon/index.ts";
import type { ObjectReference } from "@destack/sync";
import { ObjectEmbed } from "../object-embed/index.ts";
import { Loader } from "../loader/index.ts";
import { loading } from "../loader/loader.stylex.ts";
import { ObjectTitle } from "../avatar/index.ts";
import { SwatchName, SWATCHES } from "@destack/style";
import { isSameList, present, schema } from "@destack/schema";
import {
    duplicateItems,
    removeItems,
    resetZoom,
    selectAll,
    zoomIn,
    zoomOut,
    zoomToFit,
    zoomToSelection,
    downloadItem,
} from "../action/action.ts";
import { OpenChange } from "../layer/index.ts";
import { Menu, MenuContent, MenuSeparator, MenuState, useMenuSearch } from "../menu/index.ts";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { ActionButton, MenuAction } from "../action/index.ts";
import { PictureViewer } from "../viewer/index.ts";
import { Overflow, OverflowMenuItem, useOverflow } from "../overflow/index.ts";
import { undo } from "@destack/view/declare";
import { Icon } from "../icon/index.ts";
import { NearContext } from "../near/index.ts";
import { anchor } from "../shell/bands.stylex.ts";
import { ToolbarSeparator } from "../toolbar/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { TOUCH, Zoom } from "../interaction/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { Slider } from "../slider/index.ts";
import { Toggle } from "../toggle/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import {
    type CanvasBox,
    type CanvasDraft,
    type CanvasEmbed,
    CANVAS_TOOLS,
    isPictureForm,
    type CanvasForm,
    CanvasContext,
    CanvasState,
    CLOSE_DISTANCE,
    DASHES,
    GRID,
    GROW_OFFSET_BELOW,
    GROW_OFFSET,
    HIGHLIGHT_UNDER,
    SIDES,
    STROKES,
    type CanvasEnd,
    type CanvasHandle,
    type CanvasHead,
    type CanvasOptions,
    CanvasOutline,
    TEXT_LINE,
    TEXT_SIZES,
    type CanvasPen,
    type CanvasPoint,
    type CanvasShape,
    type CanvasSide,
    type CanvasSketch,
    type CanvasSnap,
    type CanvasStyle,
    type CanvasTool,
    useCanvas,
    EMBED_CARD,
} from "./state.ts";
import { FILES_TYPE } from "../drag/item.ts";
import { surface } from "@destack/theme/surface";
import { surfaces } from "@destack/theme/surface.stylex";

/** The percent of its swatch's fill a highlight shows in its own place, faint over text. */
const HIGHLIGHT_OVER = 30;

/** The widths without room for six 36 pixel tools beside the 142 pixel zoom and the margins. */
const STACKED_QUERY = "@container canvas (max-width: 26rem)";

/** The tools a narrow canvas hides last. */
const FIRST_TOOLS: ReadonlySet<CanvasTool> = new Set(["select", "draw", "note"]);

/** The canvas pixels between two places the eraser reads, half the 16 a line is hit in. */
const ERASE_STEP = 8;

/** The tools that start a group: shapes, ink, then the rest. */
const GROUP_STARTS: ReadonlySet<CanvasTool> = new Set(["box", "pen", "frame"]);

/** The layer a stroke draws on: beneath every shape, or in its own place. */
type InkLayer = "under" | "over";

/** The canvas pixels across the laser pointer's line at the pointer. */
const LASER_WIDTH = 6;

/** The milliseconds the laser pointer's line stays, long enough to circle a thing. */
const LASER_TIME = 1000;

/** The milliseconds of the laser's lines a presence shares: two intervals, to miss one. */
const LASER_SHARED_TIME = 2 * PRESENCE_INTERVAL;

/** The screen pixels a press moves before it drags, a hand's tremor. */
const DRAG_DISTANCE = 3;

/** The screen pixels from the selection's corner to the rotate handle, clear of the corner's. */
const CORNER_OFFSET = 16;

/** The place of the handle on each side that draws another shape beside a shape. */
const GROW_SIDES = {
    top: { left: "50%", top: `${String(-GROW_OFFSET)}px` },
    right: { left: `calc(100% + ${String(GROW_OFFSET)}px)`, top: "50%" },
    bottom: { left: "50%", top: `calc(100% + ${String(GROW_OFFSET_BELOW)}px)` },
    left: { left: `${String(-GROW_OFFSET)}px`, top: "50%" },
} as const satisfies Record<CanvasSide, { readonly left: string; readonly top: string }>;

/** The screen pixels from an arrow's label up to its bend handle, clear of a line of text. */
const BEND_OFFSET = 20;

/** The screen pixels around a handle that still press it, for a target of 22 px. */
const HANDLE_MARGIN = 6;

/** The shortest arrow on screen with room for a bend handle: three targets of 22 px. */
const BEND_LENGTH = 66;

/** The least screen pixels of a side of the selection, with room for three handles and a press. */
const HANDLE_ROOM = 40;

/** The sides and corners a resize handle moves. */
const HANDLES: readonly CanvasHandle[] = [
    "top-left",
    "top",
    "top-right",
    "right",
    "bottom-right",
    "bottom",
    "bottom-left",
    "left",
];

/** The handles of a picture, whose sides cut it instead. */
const CORNERS = HANDLES.filter((handle) => handle.includes("-"));

/** The font stack of each face: the theme's text, headings and code. */
const FACES = { sans: font.text, serif: font.display, mono: font.code } as const;

/** The names of the faces. */
const FACE_TITLES = {
    sans: t.context("option")`Sans`,
    serif: t.context("option")`Serif`,
    mono: t.context("option")`Mono`,
} as const;

/** The names and icons of the sides text lines up at. */
const ALIGNS = {
    start: { title: t.context("option")`Start`, icon: "text-align-start" },
    center: { title: t.context("option")`Center`, icon: "text-align-center" },
    end: { title: t.context("option")`End`, icon: "text-align-end" },
} as const;

/** The alignment of a label between top and bottom. */
const LEVELS = { top: "flex-start", middle: "center", bottom: "flex-end" } as const;

/** The names of the fills. */
const FILLS = {
    none: t.context("option")`None`,
    semi: t.context("option")`Semi`,
    solid: t.context("option")`Solid`,
} as const;

/** The file types an import takes. */
const IMPORT_TYPES = "application/json,.json,image/*";

/** The canvas pixels around the shapes of a picture. */
const PICTURE_MARGIN = 24;

/** The overlays a canvas's picture leaves out. */
const OVERLAYS = ["selection", "presence", "sketch", "laser"]
    .map((slot) => `[data-slot=canvas-${slot}]`)
    .join(", ");

/** Cover the controls by half. */
const mute = style.keyframes({ to: { opacity: 0.5 } });

/** The styles of a canvas and its parts. */
const styles = style.create({
    canvas: {
        containerName: "canvas",
        containerType: "inline-size",
        position: "relative",
        overflow: "hidden",
        inlineSize: "100%",
        blockSize: "100%",
        minBlockSize: 0,
        isolation: "isolate",
    },
    viewport: {
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        touchAction: "none",
        userSelect: "none",
        outlineStyle: "none",
        // measure from the left, as canvases do
        direction: "ltr",
    },
    // draw a pattern in the ink of borders, a dot or a line for each step
    dots: {
        backgroundImage: `radial-gradient(circle, ${color.border} 1px, transparent 1.2px)`,
    },
    lines: {
        backgroundImage: `linear-gradient(to right, ${color.border} 1px, transparent 1px), linear-gradient(to bottom, ${color.border} 1px, transparent 1px)`,
    },
    backdrop: (fill: string) => ({ backgroundColor: fill }),
    grid: (step: string, x: string, y: string) => ({
        backgroundSize: `${step} ${step}`,
        backgroundPosition: `${x} ${y}`,
    }),
    pointer: (cursor: string) => ({ cursor }),
    world: (transform: string) => ({
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        inlineSize: 0,
        blockSize: 0,
        transformOrigin: "0 0",
        transform,
    }),
    shape: (left: string, top: string, width: string, height: string, turn: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        transform: turn,
    }),
    outline: {
        position: "absolute",
        inset: 0,
        inlineSize: "100%",
        blockSize: "100%",
        overflow: "visible",
    },
    paint: (fill: string, edge: string, width: number, dashes: string) => ({
        fill,
        stroke: edge,
        strokeWidth: width,
        strokeDasharray: dashes,
        strokeLinecap: "round",
        strokeLinejoin: "round",
    }),
    hit: {
        fill: "none",
        stroke: "transparent",
        strokeWidth: 16,
        pointerEvents: "stroke",
    },
    line: {
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        inlineSize: 1,
        blockSize: 1,
        overflow: "visible",
        pointerEvents: "none",
    },
    label: {
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        paddingInline: space[3],
        textAlign: "center",
        overflowWrap: "normal",
        whiteSpace: "pre-wrap",
        fontFamily: font.text,
    },
    labelAt: (ink: string) => ({ color: ink }),
    textAt: (height: string, line: number, face: string, align: string) => ({
        fontSize: height,
        lineHeight: line,
        fontFamily: face,
        textAlign: align,
    }),
    fade: (opacity: number) => ({ opacity }),
    face: (face: string) => ({ fontFamily: face }),
    sideAt: (side: string, level: string) => ({ justifyContent: side, alignItems: level }),
    // let a fill take presses
    pressable: {
        pointerEvents: "all",
    },
    // let the whole area of a filled path take presses
    filled: {
        fill: "transparent",
        pointerEvents: "all",
    },
    laser: (fill: string) => ({ fill, opacity: 0.8 }),
    // draw the pen's path and the line to the pointer over the shapes
    guideLine: {
        fill: "none",
        stroke: swatch.accentMark,
        strokeWidth: 1.5,
        vectorEffect: "non-scaling-stroke",
    },
    fillAt: (fill: string) => ({ backgroundColor: fill }),
    edgeAt: (edge: string) => ({ borderColor: edge }),
    note: {
        borderRadius: radius[2],
        boxShadow: shadow.raised,
    },
    noteLabel: {
        alignItems: "flex-start",
        justifyContent: "flex-start",
        padding: space[4],
        textAlign: "start",
    },
    textLabel: {
        alignItems: "flex-start",
        justifyContent: "flex-start",
        paddingInline: 0,
        textAlign: "start",
    },
    frame: {
        borderRadius: radius[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.edge,
        pointerEvents: "none",
    },
    erasing: {
        opacity: 0.3,
    },
    frameTitle: {
        position: "absolute",
        insetInlineStart: 0,
        insetBlockEnd: "100%",
        paddingBlockEnd: space[1],
        color: color.mutedForeground,
        whiteSpace: "nowrap",
        pointerEvents: "auto",
        cursor: "default",
    },
    // size an icon as the toolbar's toggles do
    tool: { [icons.size]: "1em" },
    embed: {
        overflow: "hidden",
        borderRadius: radius[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.cast,
    },
    roundAt: (corner: number) => ({ borderRadius: `${String(corner)}px` }),
    editor: {
        // align the text with the label it replaces
        display: "block",
        backgroundColor: "transparent",
        borderWidth: 0,
        outlineStyle: "none",
        resize: "none",
        color: "inherit",
        font: "inherit",
        inlineSize: "100%",
        textAlign: "inherit",
        padding: 0,
        fieldSizing: "content",
        maxBlockSize: "100%",
    },
    arrowLabelFramed: {},
    arrowLabel: (left: string, top: string) => ({
        position: "absolute",
        left,
        top,
        transform: "translate(-50%, -50%)",
        paddingInline: space[2],
        borderRadius: radius[2],
        backgroundColor: surfaces.ground,
        whiteSpace: "pre",
        fontFamily: font.text,
        pointerEvents: "auto",
    }),
    overlay: {
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
    },
    // glide another person's pointer over the canvas until its next move arrives
    pointerAt: (left: string, top: string, duration: string) => ({
        position: "absolute",
        insetBlockStart: 0,
        insetInlineStart: 0,
        transform: `translate(${left}, ${top})`,
        transitionProperty: "transform",
        transitionDuration: duration,
        transitionTimingFunction: "linear",
    }),
    // draw it in one size at every zoom
    pointerSize: (scale: string) => ({
        display: "flex",
        alignItems: "flex-start",
        transform: `scale(${scale})`,
        transformOrigin: "0 0",
    }),
    // frame the view in the color of the person it follows
    following: (hue: string) => ({
        position: "absolute",
        inset: 0,
        borderWidth: stroke.ring,
        borderStyle: "solid",
        borderColor: hue,
    }),
    // stop following from the top of the frame
    followingName: (fill: string, label: string) => ({
        position: "absolute",
        insetBlockStart: space[2],
        insetInlineStart: "50%",
        transform: "translateX(-50%)",
        display: "flex",
        alignItems: "center",
        gap: space[1],
        paddingInline: space[2],
        paddingBlock: 2,
        borderWidth: 0,
        borderRadius: radius.full,
        backgroundColor: fill,
        color: label,
        whiteSpace: "nowrap",
        pointerEvents: "auto",
    }),
    // size the pointer's arrow
    pointerArrow: {
        inlineSize: 20,
        blockSize: 20,
        flexShrink: 0,
    },
    // name the pointer below its tip, in the person's hue
    pointerName: (fill: string, label: string) => ({
        marginBlockStart: 14,
        marginInlineStart: -6,
        paddingInline: space[2],
        paddingBlock: 2,
        borderRadius: radius.full,
        backgroundColor: fill,
        color: label,
        whiteSpace: "nowrap",
        boxShadow: shadow.raised,
    }),
    selection: (left: string, top: string, width: string, height: string, turn: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        transform: turn,
        borderWidth: 1.5,
        borderStyle: "solid",
        borderColor: swatch.accentMark,
        borderRadius: 2,
    }),
    // show the rest of a cropped picture faint, which drags as the part does
    uncropped: (
        left: string,
        top: string,
        width: string,
        height: string,
        turn: string,
        origin: string,
        hole: string,
    ) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        transform: turn,
        transformOrigin: origin,
        clipPath: hole,
        opacity: 0.4,
        cursor: "move",
        pointerEvents: "auto",
    }),
    // ring a shape another person selects, outside its own border
    presenceSelection: (left: string, top: string, width: string, height: string, hue: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        outlineWidth: stroke.ring,
        outlineStyle: "solid",
        outlineColor: hue,
        outlineOffset: 3,
        borderRadius: 2,
        pointerEvents: "none",
    }),
    marquee: (left: string, top: string, width: string, height: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        borderWidth: 1,
        borderStyle: "solid",
        borderColor: swatch.accentMark,
        backgroundColor: `color-mix(in oklab, ${swatch.accentMark} 12%, transparent)`,
    }),
    guide: (left: string, top: string, width: string, height: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        backgroundColor: swatch.accentMark,
    }),
    rotateHandle: {
        position: "absolute",
        left: `calc(100% + ${String(CORNER_OFFSET)}px)`,
        top: -CORNER_OFFSET,
        cursor: "grab",
    },
    handle: (left: string, top: string, cursor: string) => ({
        position: "absolute",
        left,
        top,
        cursor,
    }),
    knob: {
        inlineSize: 10,
        blockSize: 10,
        translate: "-50% -50%",
        borderRadius: 2,
        borderWidth: 1.5,
        borderStyle: "solid",
        borderColor: swatch.accentMark,
        backgroundColor: "white",
        boxShadow: shadow.edge,
        pointerEvents: "auto",
        // widen the area that takes presses past the drawn handle
        "::before": {
            content: "''",
            position: "absolute",
            inset: -HANDLE_MARGIN,
        },
    },
    current: {
        backgroundColor: swatch.accentMark,
    },
    // a small dot, opaque on hover
    dot: {
        inlineSize: 8,
        blockSize: 8,
        backgroundColor: swatch.accentMark,
        opacity: { default: 0.5, ":hover": { default: null, [media.hover]: 1 } },
    },
    round: {
        borderRadius: radius.full,
        inlineSize: 12,
        blockSize: 12,
    },
    dock: {
        position: "absolute",
        display: "flex",
        alignItems: "center",
        gap: space[1],
        padding: space[1],
        borderRadius: radius[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.overlay,
    },
    // mute the controls once the loading sign shows
    waiting: {
        "::after": {
            content: "''",
            position: "absolute",
            inset: 0,
            borderRadius: "inherit",
            backgroundColor: color.popover,
            opacity: 0,
            animationName: mute,
            animationDuration: motion.durationShort,
            animationTimingFunction: motion.easingStandard,
            animationDelay: loading.delay,
            animationFillMode: "forwards",
        },
    },
    // lay the zoom out before the toolbar, which stays centred while the sides have room
    controls: {
        // stack toasts above the controls
        anchorName: anchor.toolbar,
        position: "absolute",
        insetInline: space[4],
        insetBlockEnd: space[4],
        display: "grid",
        gridTemplateColumns: {
            default: "minmax(max-content, 1fr) minmax(0, auto) minmax(0, 1fr)",
            [STACKED_QUERY]: "minmax(0, 1fr)",
        },
        justifyItems: "start",
        gap: space[4],
        pointerEvents: "none",
    },
    // shrink below the tools' width
    tools: {
        position: "relative",
        gridColumn: { default: 2, [STACKED_QUERY]: 1 },
        justifySelf: "center",
        minInlineSize: 0,
        maxInlineSize: "100%",
        pointerEvents: "auto",
    },
    zoom: {
        position: "relative",
        gridColumn: 1,
        pointerEvents: "auto",
    },
    side: {
        insetBlockStart: space[4],
        insetInlineEnd: space[4],
        flexDirection: "column",
        alignItems: "stretch",
        gap: space[2],
        padding: space[2],
    },
    // set the twelve swatches in two rows of six
    palette: {
        display: "grid",
        gridTemplateColumns: "repeat(6, 1fr)",
        gap: space[1],
    },
    color: (fill: string) => ({
        inlineSize: 24,
        blockSize: 24,
        borderRadius: radius.full,
        borderWidth: 2,
        borderStyle: "solid",
        borderColor: { default: "transparent", ":is([aria-pressed=true])": color.foreground },
        backgroundColor: fill,
        backgroundClip: "content-box",
        padding: 2,
        cursor: "default",
    }),
    // draw a fill's preview as a small rounded square
    preview: {
        inlineSize: 14,
        blockSize: 14,
        borderRadius: 3,
        borderWidth: 1.5,
        borderStyle: "solid",
    },
    // fit three digits, so the buttons beside it stay
    percent: {
        minInlineSize: 64,
        fontVariantNumeric: "tabular-nums",
    },
});

/** The properties of an element of a canvas, the native element's attributes included. */
export type CanvasElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** The properties of a canvas. */
export type CanvasProperties = CanvasElementProperties & CanvasOptions;

/** Share a canvas's shapes, camera, tool and selection with its parts. */
export function Canvas(properties: CanvasProperties): JSX.Element {
    // edit the shapes, then read the images among them
    const canvas = new CanvasState(
        mergeProperties(properties, {
            get images() {
                return images.all();
            },
        }),
    );
    const images: CanvasImages = new CanvasImages(canvas);
    const rest = omit(
        properties,
        "shapes",
        "status",
        "name",
        "newId",
        "onShapesChange",
        "onShapeSelect",
        "selected",
    );

    return (
        <CanvasContext value={canvas}>
            <CanvasImagesContext value={images}>
                {renderElement("div", "canvas", rest, [surface.page, styles.canvas], {
                    role: "application" as const,
                    get "aria-busy"() {
                        return canvas.isPartial() ? "true" : undefined;
                    },
                    ref: [canvas.handleActions(), images.handleActions()],
                })}
            </CanvasImagesContext>
            <PictureViewer state={images.viewer} />
        </CanvasContext>
    );
}

/** The properties of a canvas's viewport. */
export interface CanvasViewportProperties extends CanvasElementProperties {
    /** The object the canvas shows, which nobody embeds in itself. */
    readonly object?: ObjectReference | undefined;
    /** Take files dropped or pasted on the canvas, embedding the objects they become. */
    readonly onFiles?: (
        files: readonly File[],
        embed: (embeds: readonly CanvasEmbed[]) => void,
    ) => void;
}

/** Render the plane a person pans, zooms and draws on, the shapes and selection inside. */
export function CanvasViewport(properties: CanvasViewportProperties): JSX.Element {
    // follow the size of the view
    const canvas = useCanvas();
    const locale = useLocale();
    const environment = useEnvironment();
    let element: HTMLElement | undefined;
    const [isSpaceHeld, setSpaceHeld] = createSignal(false, { ownedWrite: true });
    let pressed: string | undefined;

    // follow the pen on the view, and create the canvas's menu
    let pen: "unused" | "up" | "down" = "unused";
    const menu = new MenuState(null, {}, useMenuSearch(null));
    const [menuPoint, setMenuPoint] = createSignal<CanvasPoint>({ x: 0, y: 0 });

    // pan and zoom by two fingers or a pinch, dropping what the first finger started
    let isPinched = false;
    const pinch = new Zoom({
        isDisabled: () => pen === "down",
        onZoomStart: ({ pointerType }) => {
            isPinched = pointerType === "touch";
            if (isPinched) {
                canvas.cancel();
                pressed = undefined;
            }
        },
        onZoom: ({ scale, clientX, clientY, panX, panY }) => {
            const box = element?.getBoundingClientRect();
            const point = { x: clientX - (box?.left ?? 0), y: clientY - (box?.top ?? 0) };
            canvas.zoomBy(scale, point, { x: panX, y: panY });
        },
        onZoomEnd: () => (isPinched = false),
    });

    // share where the pointer rests on the canvas
    const actions = useActions();

    // fit the shapes once the view has a size, until all of them are here
    const arrived = () =>
        canvas.isPartial() ? canvas.extent() : (canvas.children().get(null)?.length ?? 0);
    createEffect(
        () => [canvas.view().width, arrived()],
        () => canvas.place(),
    );
    onSettled(() => {
        if (element === undefined) {
            return undefined;
        }
        const view = element;
        const measure = (): void => {
            canvas.measure({ x: 0, y: 0, width: view.clientWidth, height: view.clientHeight });
        };
        measure();
        const resizes = new ResizeObserver(measure);
        resizes.observe(view);

        // give where the pointer rests to the places in the view, in whole canvas pixels
        const listening = new AbortController();
        const hover = (event: PointerEvent): void => {
            // round it to whole canvas pixels
            const at = canvas.toCanvas(pointOf(event, view));
            canvas.hover(
                { x: Math.round(at.x), y: Math.round(at.y) },
                CanvasState.shapeAt(event.target),
            );
        };
        view.addEventListener("pointermove", hover, { passive: true, signal: listening.signal });

        // stay on a shape whose row the pointer moves to
        view.addEventListener(
            "pointerleave",
            (event) => canvas.hover(null, CanvasState.shapeAt(event.relatedTarget)),
            { passive: true, signal: listening.signal },
        );
        const unplace = actions.place(() => {
            // read the pointer, none away from the canvas
            const at = canvas.pointer();

            // share the pointer and the end of the laser's line
            const { time: drawnAt = 0 } = canvas.trail().at(-1) ?? {};
            const trail = canvas
                .trail()
                .filter(({ time }) => drawnAt - time < LASER_SHARED_TIME)
                .map(({ x, y, time, isStart }) => ({
                    x: Math.round(x * 10) / 10,
                    y: Math.round(y * 10) / 10,
                    time: Math.round(time),
                    isStart,
                }));
            const pointed = at === null ? new Place() : new Place().with(pointer, () => at);

            // share the view, unless it is another person's
            const seen = canvas.following() === null ? canvas.seen() : undefined;
            const place =
                seen === undefined ? pointed : pointed.with(viewport, () => ({ ...seen }));

            return trail.length === 0 ? place : place.with(laser, () => trail);
        }, view);

        // pan by the wheel, leaving one that zooms to the zoom
        view.addEventListener(
            "wheel",
            (event) => {
                if (!event.ctrlKey && !event.metaKey) {
                    event.preventDefault();
                    canvas.pan({ x: -event.deltaX, y: -event.deltaY });
                }
            },
            { passive: false, signal: listening.signal },
        );

        // handle export and import
        const dialog = new FileDialog(view.ownerDocument, environment.clock);
        const unexport = actions.handle(exportShapes, {
            isEnabled: () => canvas.exportable().length > 0,
            run: ({ values }) => exportCanvas(canvas, values.format, view, dialog, environment),
        });
        const unimport = actions.handle(importShapes, {
            isEnabled: () => canvas.isEditable(),
            run: async () => {
                const files = await dialog.open({ accept: IMPORT_TYPES, isMultiple: true });
                await importFiles(canvas, files, properties.onFiles);
            },
        });

        // embed a picture the person chooses in place of the selected one
        const unreplace = actions.handle(replacePicture, {
            isEnabled: () =>
                properties.onFiles !== undefined &&
                canvas.isEditable() &&
                canvas.pictures().length === 1,
            run: async () => {
                const [replaced] = untrack(() => canvas.pictures());
                const files = await dialog.open({ accept: "image/*", isMultiple: false });
                if (replaced !== undefined && files.length > 0) {
                    properties.onFiles?.(files, ([embed]) => {
                        if (embed !== undefined) {
                            canvas.replace(replaced.shape.id, embed.object);
                        }
                    });
                }
            },
        });

        // copy and cut from the menu, where no copy event brings the clipboard
        const uncopyShapes = actions.handle(copyShapes, {
            isEnabled: () => canvas.isCopyable(),
            run: () => copyFrom(canvas),
        });
        const uncut = actions.handle(cutShapes, {
            isEnabled: () => canvas.isEditable() && canvas.isCopyable(),
            run: async () => {
                const cut = canvas.selection();
                await copyFrom(canvas);
                canvas.remove(cut);
            },
        });

        // paste from the menu, where no paste event brings the clipboard
        const unpaste = actions.handle(pasteShapes, {
            isEnabled: () => canvas.isEditable(),
            run: async () => {
                const { transfer, files } = await transferOf(await readClipboard());
                pasteInto(canvas, transfer, files, properties.onFiles);
            },
        });

        // embed the object a person picks, as a card in the middle of the view
        const unembed = actions.handle(embedObject, {
            isEnabled: () => canvas.isEditable(),
            excludes: () => (properties.object === undefined ? [] : [properties.object]),
            run: ({ values }) => {
                canvas.embed([{ object: values.object, ...EMBED_CARD }], canvas.middle());
            },
        });

        // copy a picture
        const uncopy = actions.handle(copyImage, {
            isEnabled: () => canvas.exportable().length > 0,
            run: async () => {
                const png = await pictureOf(canvas, view, environment);
                await writeClipboard([new ClipboardItem({ [png.type]: png })]);
            },
        });

        return () => {
            // stop following the view, and any gesture on it
            canvas.cancel();
            uncopyShapes();
            uncut();
            unpaste();
            unembed();
            uncopy();
            resizes.disconnect();
            listening.abort();
            unplace();
            unexport();
            unimport();
            unreplace();
        };
    });

    // pan with the hand, the middle button or Space held, else do what the tool does
    const press = (event: PointerEvent & { readonly currentTarget: HTMLElement }): void => {
        // leave presses in a text editor to it
        const target = event.target;
        const isEditor = target instanceof HTMLTextAreaElement;
        if (isEditor) {
            return;
        }

        // ignore a palm while the pen is down
        const isFinger = event.pointerType === "touch";
        if (isFinger && pen === "down") {
            event.preventDefault();
            return;
        }
        event.currentTarget.focus();
        canvas.stopFitting();

        // cancel what a palm started before the pen came down
        if (event.pointerType === "pen") {
            canvas.cancel();
            pen = "down";
        }

        // leave two fingers to the zoom
        if (isPinched) {
            return;
        }

        // remember the pressed shape, as a double click only gives the view
        const isHandle = target instanceof Element && target.closest("[data-handle]") !== null;
        pressed = CanvasState.shapeAt(target) ?? (isHandle ? canvas.selection()[0] : undefined);
        const id = pressed === undefined ? undefined : canvas.pick(pressed);

        // pan by the middle button, Space or the hand, and by a finger once a pen draws
        const isPanning = isFinger && pen === "up" && canvas.tool() !== "select";
        if (isPanning || event.button === 1 || isSpaceHeld() || canvas.tool() === "hand") {
            panFrom(event, canvas);
        }
        // do what the tool does with the main button
        else if (event.button === 0) {
            pressWith(event, canvas, environment.display);
        }
        // select what the secondary button is on, unless it is on the selection or its handles
        else if (event.button === 2 && !(id !== undefined && canvas.selection().includes(id))) {
            canvas.select(id === undefined ? [] : [id]);

            // let the menu that opens with this press read the selection
            flush();
        }
    };

    // raise the pen
    const lift = (event: PointerEvent): void => {
        if (event.pointerType === "pen") {
            pen = "up";
        }
    };

    // open the menu of what the press selected, leaving a text editor's to the browser
    const openMenu = (event: MouseEvent & { readonly currentTarget: HTMLElement }): void => {
        if (event.defaultPrevented || isEditable(event.target)) {
            return;
        }

        // open it at the pointer, waiting for one still down
        event.preventDefault();
        const change = new OpenChange("trigger-press", event, {
            element: event.currentTarget,
            payload: undefined,
        });
        const at = canvas.toCanvas(pointOf(event, event.currentTarget));
        setMenuPoint({ x: Math.round(at.x), y: Math.round(at.y) });
        menu.open("first", change, { x: event.clientX, y: event.clientY });
        if (event.buttons !== 0) {
            menu.release.await(event);
        }
    };

    // enter the pressed shape, or create a text on empty ground
    const doubleClick = (event: MouseEvent & { readonly currentTarget: HTMLElement }): void => {
        const shaped = canvas.editingPath();
        const node = canvas.node();
        if (isEditable(event.target)) {
            return;
        }
        // turn the point pressed into a corner, or a corner into a curve
        else if (shaped !== undefined && node !== undefined) {
            canvas.reshape(shaped.shape, shaped.path.toggle(node));
            canvas.commit();
        }
        // end the pen's path
        else if (canvas.sketch() !== undefined) {
            canvas.finishPath();
        } else if (pressed !== undefined) {
            canvas.enter(pressed);
        } else if (canvas.tool() === "select") {
            const point = canvas.toCanvas(pointOf(event, event.currentTarget));
            canvas.create({ ...canvas.draft("text", point), id: canvas.options.newId() });
        }
    };

    // pan while Space is down, the canvas actions taking the other keys
    const keyDown = (event: KeyboardEvent): void => {
        if (event.key === " " && !(event.target instanceof HTMLTextAreaElement)) {
            setSpaceHeld(true);
            event.preventDefault();
        }
    };

    // copy, cut and paste shapes through the clipboard, leaving a text editor's to it
    const copy = (event: ClipboardEvent): void => {
        if (isEditable(event.target) || event.clipboardData === null) {
            return;
        }
        if (canvas.copy(event.clipboardData)) {
            event.preventDefault();
            if (event.type === "cut") {
                canvas.remove(canvas.selection());
            }
        }
    };
    const paste = (event: ClipboardEvent): void => {
        if (isEditable(event.target) || event.clipboardData === null) {
            return;
        }

        // prevent the browser's paste once the canvas pasted
        const { files } = event.clipboardData;
        if (pasteInto(canvas, event.clipboardData, [...files], properties.onFiles)) {
            event.preventDefault();
        }
    };

    // take files dragged in from outside the page, to embed where they drop
    const isFileDrag = (event: DragEvent) =>
        properties.onFiles !== undefined &&
        canvas.isEditable() &&
        (event.dataTransfer?.types.includes(FILES_TYPE) ?? false);
    const dragOver = (event: DragEvent): void => {
        if (isFileDrag(event) && event.dataTransfer !== null) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
        }
    };
    const drop = (event: DragEvent): void => {
        // embed the files where they drop
        const { onFiles } = properties;
        if (!isFileDrag(event) || onFiles === undefined || event.dataTransfer === null) {
            return;
        }
        event.preventDefault();
        const view = present(element, "a mounted canvas viewport");
        const at = canvas.toCanvas(pointOf(event, view));
        onFiles([...event.dataTransfer.files], (embeds) => canvas.embed(embeds, at));
    };

    // show the backdrop where the camera stands, and the tool's cursor
    const placed = () => {
        // place the pattern by the camera
        const { x, y, zoom } = canvas.camera();
        const step = `${String(GRID * zoom)}px`;

        // lay dots under a canvas a person edits without its own pattern
        const { backdrop } = canvas.options;
        const pattern = backdrop?.pattern ?? (canvas.isReadOnly() ? "none" : "dots");

        return [
            styles.viewport,
            backdrop !== undefined && styles.backdrop(backdropFill(backdrop.color)),
            pattern !== "none" && styles[pattern],
            pattern !== "none" && styles.grid(step, `${String(x)}px`, `${String(y)}px`),
            styles.pointer(cursorOf(isSpaceHeld() ? "hand" : canvas.tool())),
        ];
    };

    // render the plane the shapes lie on
    const plane = renderElement(
        "div",
        "canvas-viewport",
        omit(properties, "onFiles", "object"),
        placed,
        // run the pinch first, which takes a second finger from the tools
        mergeProperties(
            {
                // take the focus so tool keys work
                ref: [(created: HTMLElement) => (element = created), autofocus()],
                autofocus: true,
                tabindex: 0,
                get "aria-label"() {
                    return locale().render(t.context("label")`Canvas`);
                },
                onPointerDown: press,
                onPointerUp: lift,
                onPointerCancel: lift,
                onContextMenu: openMenu,
                onDblClick: doubleClick,
                onCopy: copy,
                onCut: copy,
                onPaste: paste,
                onDragOver: dragOver,
                onDrop: drop,
                onKeyDown: keyDown,
                onKeyUp: (event: KeyboardEvent) => {
                    if (event.key === " ") {
                        setSpaceHeld(false);
                    }
                },
                // reset Space on blur, as the view then misses its keyup
                onFocusOut: () => setSpaceHeld(false),
            },
            pinch.attributes(),
        ),
    );

    return (
        <>
            {plane}

            {/* Sign that the shapes are on their way */}
            <Show when={canvas.isLoading()}>
                <Loader xstyle={styles.overlay} />
            </Show>

            {/* Menu of the selection, else of the canvas */}
            <Menu state={menu}>
                <MenuContent>
                    <Show
                        when={canvas.selection().length > 0}
                        fallback={<CanvasItems point={menuPoint()} />}
                    >
                        <SelectionItems />
                    </Show>
                </MenuContent>
            </Menu>
        </>
    );
}

/** Render the items of a menu on the whole canvas. */
function CanvasItems(properties: {
    /** The point the menu opened at, undefined for a menu beside the canvas. */
    readonly point: CanvasPoint | undefined;
}): JSX.Element {
    return (
        <>
            <MenuAction
                action={commentShapes}
                given={properties.point === undefined ? {} : { point: properties.point }}
            />
            <MenuAction action={pasteShapes} />
            <MenuAction action={selectAll} />
            <MenuAction action={searchShapes} />
            <MenuSeparator />
            <MenuAction action={zoomToFit} />
            <MenuAction action={resetZoom} />
            <MenuAction action={snapToGrid} />
            <MenuSeparator />
            <MenuAction action={importShapes} />
            <MenuAction action={exportShapes} />
            <MenuAction action={copyImage} />
        </>
    );
}

/** Render the items of a menu on the selected shapes. */
function SelectionItems(): JSX.Element {
    // rename the object of a lone picture
    const images = useContext(CanvasImagesContext);
    const named = () => {
        const image = present(images.single(), "the picture to rename");

        return present(image.object.rename, "the setter of its title").on([image.reference]);
    };

    return (
        <>
            {/* Clipboard */}
            <MenuAction action={cutShapes} />
            <MenuAction action={copyShapes} />
            <MenuAction action={pasteShapes} />
            <MenuAction action={duplicateItems} />
            <MenuSeparator />

            {/* Text, comment and look */}
            <Show when={images.single() === undefined}>
                <MenuAction action={editShape} />
            </Show>
            <MenuAction action={commentShapes} />
            <Show when={images.single()?.object.rename}>
                {(rename) => <MenuAction action={rename()} given={named()} />}
            </Show>
            <MenuAction action={copyLook} />
            <MenuAction action={pasteLook} />
            <MenuSeparator />

            {/* Place */}
            <MenuAction action={arrangeShapes} />
            <MenuAction action={alignShapes} />
            <MenuAction action={distributeShapes} />
            <MenuAction action={tidyShapes} />
            <MenuAction action={flipShapes} />
            <MenuAction action={swapShapeSides} />
            <MenuAction action={cropPicture} />
            <MenuAction action={uncropPictures} />
            <MenuAction action={resetPictureSize} />
            <MenuAction action={replacePicture} />
            <MenuAction action={openPicture} />
            <MenuAction action={downloadItem} />
            <MenuAction action={groupShapes} />
            <MenuAction action={ungroupShapes} />
            <MenuAction action={lockShapes} />
            <MenuSeparator />

            {/* File */}
            <MenuAction action={exportShapes} />
            <MenuAction action={copyImage} />
            <MenuSeparator />
            <MenuAction action={removeItems} />
        </>
    );
}

/** The properties of the people on a canvas. */
export interface CanvasPresenceProperties {
    /** The object the canvas shows, such as a board. */
    readonly reference: ObjectReference;
}

/** Render the other presences' pointers on a canvas's object, each in its person's hue. */
export function CanvasPresence(properties: CanvasPresenceProperties): JSX.Element {
    return (
        <div data-slot="canvas-presence" {...style.attrs(styles.overlay)}>
            <AsyncBoundary fallback={null}>
                <CanvasPointers reference={properties.reference} />
            </AsyncBoundary>
        </div>
    );
}

/** Render the frame of a followed person's view, with what stops following them. */
function Following(properties: {
    /** The person. */
    readonly person: ObjectReference;
}): JSX.Element {
    // read the person's color
    const canvas = useCanvas();
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.person);
    const tint = () => swatches[appearance()?.color ?? "gray"];

    return (
        <div data-slot="canvas-following" {...style.attrs(styles.following(tint().solid))}>
            <button
                type="button"
                aria-label={locale().render(t.context("action")`Stop following`)}
                onClick={() => canvas.follow(null)}
                {...style.attrs(
                    text.xs,
                    state.focus,
                    styles.followingName(tint().solid, tint().label),
                )}
            >
                <ObjectTitle reference={properties.person} />
                <Icon icon="x" />
            </button>
        </div>
    );
}

/** Render the pointers once the presences on the object load. */
function CanvasPointers(properties: CanvasPresenceProperties): JSX.Element {
    // read the presences in view on the canvas
    const canvas = useCanvas();
    const presences = usePresences(() => properties.reference);
    const inView = () => presences().filter(({ status }) => status !== "idle");

    // read what the followed person sees, from their first view that shares it
    const viewOf = (person: string | null) =>
        inView()
            .filter(({ principal }) => principal.id === person)
            .map(({ place }) => viewport.read([place]))
            .find((box) => box !== undefined);
    const followed = () => presences().find(({ principal }) => principal.id === canvas.following());

    // follow a person from their face, or stop
    const actions = useActions();
    onCleanup(
        actions.handle(followPerson, {
            isEnabled: () => canvas.following() !== null || inView().length > 0,
            accepts: ({ person }) =>
                person !== undefined &&
                (person.id === canvas.following() || viewOf(person.id) !== undefined),
            run: ({ values: { person } }) =>
                canvas.follow(person.id === canvas.following() ? null : person.id),
        }),
    );

    // glide to where they look, as their view arrives a few times a second
    const environment = useEnvironment();
    let holder: HTMLElement | undefined;
    const target = createMemo(
        () => {
            const box = viewOf(canvas.following());

            return box === undefined ? undefined : canvas.cameraOf(box);
        },
        { equals: (one, other) => JSON.stringify(one) === JSON.stringify(other) },
    );
    createEffect(target, (camera) => {
        // jump for a person who prefers less motion
        if (camera === undefined) {
            return undefined;
        } else if (holder !== undefined && isMotionReduced(holder)) {
            canvas.approach(camera, 1);
            return undefined;
        }

        // move an even share of the rest each frame
        let started: number | undefined;
        let last = 0;
        const cancel = loopFrames((time) => {
            // count the time since the first frame
            started ??= time;
            const elapsed = Math.min(1, (time - started) / PRESENCE_INTERVAL);

            // stop once there
            canvas.approach(camera, elapsed === 1 ? 1 : (elapsed - last) / (1 - last));
            last = elapsed;
            if (elapsed === 1) {
                cancel();
            }
        }, environment.display);

        return cancel;
    });

    // stop once they leave
    createEffect(
        () => canvas.following() !== null && followed() === undefined,
        (isGone) => {
            if (isGone) {
                canvas.follow(null);
            }
        },
    );

    return (
        <>
            {/* Frame of the person followed */}
            <span hidden ref={(created) => (holder = created)} />
            <Show when={followed()}>
                {(presence) => <Following person={presence().principal} />}
            </Show>

            {/* Each person's pointer, laser and selection */}
            <For each={inView()} keyed={(presence) => presence.id}>
                {(presence) => {
                    // read the person's color
                    const appearance = useObjectAppearance(() => presence().principal);
                    const own = () => {
                        const shown = appearance()?.color;

                        return shown === undefined ? undefined : swatches[shown];
                    };

                    // place the pointer and the selection
                    const at = () => pointer.read([presence().place]);
                    const shared = () => laser.read([presence().place]) ?? [];
                    const trail = createMemo((before: readonly LaserPoint[] = []) => {
                        // join the points shared now to those before that still show
                        const [first] = shared();
                        const from = (first?.time ?? Infinity) - LASER_TIME;

                        return first === undefined
                            ? before
                            : [
                                  ...before.filter(({ time }) => time > from && time < first.time),
                                  ...shared(),
                              ];
                    });
                    const line = () =>
                        trail().map(({ x, y, time, isStart }) => ({
                            ...canvas.toScreen({ x, y, width: 0, height: 0 }),
                            time,
                            isStart,
                        }));
                    const boxes = () =>
                        Place.selection([presence().place]).flatMap((reference) => {
                            const shape = canvas.byId().get(reference.id);

                            return shape === undefined ? [] : [canvas.toScreen(canvas.box(shape))];
                        });

                    return (
                        <Show when={own()}>
                            {(tint) => (
                                <>
                                    {/* Selected shapes */}
                                    <For each={boxes()}>
                                        {(box) => (
                                            <div
                                                data-slot="canvas-presence-selection"
                                                {...style.attrs(
                                                    styles.presenceSelection(
                                                        `${String(box.x)}px`,
                                                        `${String(box.y)}px`,
                                                        `${String(box.width)}px`,
                                                        `${String(box.height)}px`,
                                                        tint().mark,
                                                    ),
                                                )}
                                            />
                                        )}
                                    </For>

                                    {/* Line of the laser */}
                                    <LaserView
                                        trail={line()}
                                        delay={PRESENCE_INTERVAL}
                                        fill={tint().solid}
                                    />

                                    {/* Pointer */}
                                    <Show when={at()}>
                                        {(point) => (
                                            <div {...style.attrs(styles.world(canvas.transform()))}>
                                                <div
                                                    data-slot="canvas-pointer"
                                                    {...style.attrs(
                                                        styles.pointerAt(
                                                            `${String(point().x)}px`,
                                                            `${String(point().y)}px`,
                                                            `calc(${String(PRESENCE_INTERVAL)}ms * var(${MOTION_SCALE}, 1))`,
                                                        ),
                                                    )}
                                                >
                                                    <div
                                                        {...style.attrs(
                                                            styles.pointerSize(
                                                                String(1 / canvas.camera().zoom),
                                                            ),
                                                        )}
                                                    >
                                                        {/* Arrow */}
                                                        <svg
                                                            viewBox="0 0 20 20"
                                                            {...style.attrs(styles.pointerArrow)}
                                                        >
                                                            <path
                                                                d="M4 2.5v14.5l4-4 2.8 6 2.6-1.2-2.8-5.8H16z"
                                                                fill={tint().solid}
                                                                stroke={color.background}
                                                                stroke-width="1.5"
                                                                stroke-linejoin="round"
                                                            />
                                                        </svg>

                                                        {/* Name */}
                                                        <span
                                                            {...style.attrs(
                                                                text.xs,
                                                                styles.pointerName(
                                                                    tint().solid,
                                                                    tint().label,
                                                                ),
                                                            )}
                                                        >
                                                            <ObjectTitle
                                                                reference={presence().principal}
                                                            />
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </Show>
                                </>
                            )}
                        </Show>
                    );
                }}
            </For>
        </>
    );
}

/** The properties of a canvas's shapes. */
export interface CanvasShapesProperties {
    /** Render what an embed shows, such as an object's card. */
    readonly children?: (shape: Accessor<CanvasShape>) => JSX.Element;
}

/** Render the shapes where the camera stands, each above the shapes before it. */
export function CanvasShapes(properties: CanvasShapesProperties): JSX.Element {
    // draw each parent's shapes after it, so a frame's shapes lie over it
    const canvas = useCanvas();
    const ordered = createMemo(
        () => {
            const children = canvas.children();
            const walk = (parent: string | null): CanvasShape[] =>
                (children.get(parent) ?? []).flatMap((shape) => [shape, ...walk(shape.id)]);

            return walk(null);
        },
        { equals: isSameList },
    );

    return (
        <div data-slot="canvas-world" {...style.attrs(styles.world(canvas.transform()))}>
            {/* Highlights beneath every shape */}
            <For each={ordered()} keyed={(shape) => shape.id}>
                {(shape) => (
                    <Show when={isHighlight(shape())}>
                        <StrokeView shape={shape()} layer="under" />
                    </Show>
                )}
            </For>

            {/* Each shape by its id, kept while it moves or restyles */}
            <NearContext value={canvas.isWhole}>
                <For each={ordered()} keyed={(shape) => shape.id}>
                    {(shape) => <ShapeView shape={shape()} embed={properties.children} />}
                </For>
            </NearContext>

            {/* Path under the pen, and the line of the laser */}
            <SketchView pointer={canvas.pointer()} />
            <LaserView
                trail={canvas.trail()}
                delay={0}
                fill={swatches.red.solid}
                onFaded={() => canvas.point([])}
            />
        </div>
    );
}

/** Render one shape by its kind. */
function ShapeView(properties: {
    readonly shape: CanvasShape;
    readonly embed: ((shape: Accessor<CanvasShape>) => JSX.Element) | undefined;
}): JSX.Element {
    const canvas = useCanvas();
    const form = () => properties.shape.form;

    return (
        <Switch>
            <Match when={form().kind === "arrow"}>
                <ArrowView shape={properties.shape} />
            </Match>
            <Match when={form().kind === "stroke"}>
                <StrokeView shape={properties.shape} layer="over" />
            </Match>
            <Match when={form().kind === "path"}>
                <PathView shape={properties.shape} />
            </Match>
            <Match when={form().kind === "group"}>{null}</Match>
            <Match when={true}>
                <BoxView shape={properties.shape} embed={properties.embed} canvas={canvas} />
            </Match>
        </Switch>
    );
}

/** Render a shape with a box: a box, note, text, frame or embed. */
function BoxView(properties: {
    readonly shape: CanvasShape;
    readonly embed: ((shape: Accessor<CanvasShape>) => JSX.Element) | undefined;
    readonly canvas: CanvasState;
}): JSX.Element {
    // read the shape's box, swatch and kind
    const locale = useLocale();
    const box = () => properties.canvas.box(properties.shape);
    const colors = () => swatches[properties.shape.style.color];
    const kind = () => properties.shape.form.kind;
    const isEditing = () => properties.canvas.editing() === properties.shape.id;
    const placed = () => {
        const { x, y, width, height } = box();

        return styles.shape(
            `${String(x)}px`,
            `${String(y)}px`,
            `${String(width)}px`,
            `${String(height)}px`,
            `rotate(${String(properties.shape.rotation)}rad)`,
        );
    };
    const ink = () => {
        const { fill, background } = properties.shape.style;
        if (fill !== "solid") {
            return colors().tintText;
        }

        return kind() === "box" ? swatches[background].label : colors().label;
    };
    const corner = (form: Extract<CanvasForm, { readonly kind: "embed" }>) => {
        // show what a crop cuts up to its corners
        return isPictureForm(form) && styles.roundAt(isEditing() ? 0 : form.radius);
    };
    const look = () => {
        // fill a note
        const { form } = properties.shape;
        const kindOf = form.kind;
        if (kindOf === "note") {
            const { tint, solid } = colors();
            const fills = { none: color.background, semi: tint, solid };

            return [styles.note, styles.fillAt(fills[properties.shape.style.fill])];
        }

        return kindOf === "frame"
            ? [surface.card, styles.frame]
            : kindOf === "embed"
              ? [surface.card, styles.embed, corner(form)]
              : null;
    };

    return (
        <div
            data-shape={properties.shape.id}
            {...style.attrs(
                placed(),
                look(),
                styles.fade(properties.shape.style.opacity),
                properties.canvas.erasing().includes(properties.shape.id) && styles.erasing,
            )}
        >
            {/* Outline */}
            <Show
                when={
                    properties.shape.form.kind === "box" ? properties.shape.form.outline : undefined
                }
            >
                {(outline) => (
                    <OutlineView outline={outline()} box={box()} shape={properties.shape} />
                )}
            </Show>

            {/* Frame title */}
            <Show when={kind() === "frame"}>
                <div
                    data-shape={properties.shape.id}
                    data-slot="canvas-frame-title"
                    {...style.attrs(text.sm, styles.frameTitle)}
                >
                    <Show
                        when={isEditing()}
                        fallback={
                            properties.shape.label === ""
                                ? locale().render(t.context("title")`Frame`)
                                : properties.shape.label
                        }
                    >
                        <LabelEditor shape={properties.shape} canvas={properties.canvas} />
                    </Show>
                </div>
            </Show>

            {/* Embedded content, which loads without holding back the canvas */}
            <Show when={kind() === "embed" ? properties.embed : undefined} keyed>
                {(embed) => (
                    <AsyncBoundary fallback={<Loader />}>
                        {embed(() => properties.shape)}
                    </AsyncBoundary>
                )}
            </Show>

            {/* Label, or its editor */}
            <Show when={kind() !== "frame" && kind() !== "embed"}>
                <div
                    {...style.attrs(
                        styles.label,
                        kind() === "note" && styles.noteLabel,
                        kind() === "text" && styles.textLabel,
                        styles.labelAt(kind() === "text" ? colors().text : ink()),
                        textOf(properties.shape.style),
                        styles.sideAt(
                            properties.shape.style.align,
                            kind() === "text"
                                ? LEVELS.top
                                : LEVELS[properties.shape.style.verticalAlign],
                        ),
                    )}
                >
                    <Show when={isEditing()} fallback={properties.shape.label}>
                        <LabelEditor shape={properties.shape} canvas={properties.canvas} />
                    </Show>
                </div>
            </Show>
        </div>
    );
}

/** Edit a shape's text in place, writing it as the person types. */
function LabelEditor(properties: {
    readonly shape: CanvasShape;
    readonly canvas: CanvasState;
}): JSX.Element {
    // grow a note or box to its text, from the height a person gave it
    const base = untrack(() => properties.shape);
    let least = "height" in base.form ? base.form.height : 0;
    let height = least;
    const label = (area: HTMLTextAreaElement): CanvasShape => {
        // add the label's padding above and below to the text's own height
        const frame = present(area.parentElement, "a label editor's label");
        const padding = getComputedStyle(frame);
        const inset = parseFloat(padding.paddingBlockStart) + parseFloat(padding.paddingBlockEnd);

        // label the shape as it stands now
        const shape = { ...untrack(() => properties.shape), label: area.value };
        const { form } = shape;
        if (!("height" in form)) {
            return shape;
        }

        // take a height another person gave it
        if (form.height !== height) {
            least = form.height;
        }

        // start from the least height, so a shorter text shrinks it again
        const fitted = CanvasState.grow(
            { ...shape, form: { ...form, height: least } },
            area.scrollHeight + inset,
        );
        height = "height" in fitted.form ? fitted.form.height : least;

        return fitted;
    };

    // report whether a text is empty
    const isEmpty = (area: HTMLTextAreaElement) =>
        base.form.kind === "text" && area.value.trim() === "";

    // write the text and its height
    const write = (area: HTMLTextAreaElement): void => {
        // show it in place
        const { canvas } = properties;
        canvas.preview([label(area)]);

        // tell the owner, except of an empty text
        if (!isEmpty(area)) {
            canvas.commit();
        }
    };

    // end the edit, and remove an empty text
    const settle = (area: HTMLTextAreaElement): void => {
        // stop editing, back to the shape the owner has
        const { canvas } = properties;
        canvas.edit(undefined);
        canvas.revert();

        // remove an empty text, which shows nothing
        if (isEmpty(area)) {
            canvas.remove([base.id]);
        }
    };

    return (
        <textarea
            {...style.attrs(styles.editor)}
            rows={1}
            value={untrack(() => properties.shape.label)}
            ref={(created: HTMLTextAreaElement) => queueMicrotask(() => created.focus())}
            onInput={(event) => write(event.currentTarget)}
            onBlur={(event) => settle(event.currentTarget)}
            onKeyDown={(event) => {
                // write on in the next note: across with Tab, down with Control or Command and Enter
                const isDown = event.key === "Enter" && (event.metaKey || event.ctrlKey);
                if (base.form.kind === "note" && (event.key === "Tab" || isDown)) {
                    event.preventDefault();
                    const { canvas } = untrack(() => properties);
                    event.currentTarget.blur();
                    flush();
                    const note = canvas.byId().get(base.id);
                    if (note !== undefined) {
                        const [next, before] = isDown
                            ? (["bottom", "top"] as const)
                            : (["right", "left"] as const);
                        canvas.writeBeside(note, event.shiftKey ? before : next);
                    }
                }
                // settle the text and give the keys back to the canvas
                else if (
                    event.key === "Escape" ||
                    (event.key === "Enter" &&
                        (event.metaKey || event.ctrlKey || base.form.kind === "frame"))
                ) {
                    event.preventDefault();
                    const plane = event.currentTarget.closest("[data-slot=canvas-viewport]");
                    event.currentTarget.blur();
                    if (plane instanceof HTMLElement) {
                        plane.focus();
                    }
                }
            }}
        />
    );
}

/** Draw a box's outline in its look. */
function OutlineView(properties: {
    readonly outline: CanvasOutline;
    readonly box: CanvasBox;
    readonly shape: CanvasShape;
}): JSX.Element {
    const paint = () => paintOf(properties.shape.style, true);
    const path = () => {
        const { form } = properties.shape;

        return Outline.path(
            properties.outline,
            properties.box,
            form.kind === "box" ? form.radius : 0,
        );
    };

    return (
        <svg {...style.attrs(styles.outline)} aria-hidden="true">
            <path d={path()} {...style.attrs(paint())} />
        </svg>
    );
}

/** Draw an arrow, its heads and its label. */
function ArrowView(properties: { readonly shape: CanvasShape }): JSX.Element {
    // read the arrow's curve through its middle, or an elbow's corners
    const canvas = useCanvas();
    const line = () => canvas.arrow(properties.shape);
    const path = () => ArrowPath.line(line());
    const heads = () => ArrowPath.heads(properties.shape.form, line());

    return (
        <>
            <svg
                {...style.attrs(
                    styles.line,
                    styles.fade(properties.shape.style.opacity),
                    canvas.erasing().includes(properties.shape.id) && styles.erasing,
                )}
                aria-hidden="true"
            >
                <path d={path()} {...style.attrs(paintOf(properties.shape.style, false))} />
                <For each={heads()}>
                    {(head) => (
                        <path
                            d={head.path}
                            {...style.attrs(headPaint(properties.shape.style, head.isFilled))}
                        />
                    )}
                </For>
                <path data-shape={properties.shape.id} d={path()} {...style.attrs(styles.hit)} />
            </svg>
            <Show when={properties.shape.label !== "" || canvas.editing() === properties.shape.id}>
                <div
                    data-shape={properties.shape.id}
                    {...style.attrs(
                        styles.arrowLabel(
                            `${String(line().middle.x)}px`,
                            `${String(line().middle.y)}px`,
                        ),
                        styles.labelAt(swatches[properties.shape.style.color].text),
                        textOf(properties.shape.style),
                        canvas.frameOf(properties.shape) !== undefined && [
                            surface.card,
                            styles.arrowLabelFramed,
                        ],
                    )}
                >
                    <Show
                        when={canvas.editing() === properties.shape.id}
                        fallback={properties.shape.label}
                    >
                        <LabelEditor shape={properties.shape} canvas={canvas} />
                    </Show>
                </div>
            </Show>
        </>
    );
}

/** Draw a freehand stroke as ink: an outline thinned by the pen's pressure, filled. */
function StrokeView(properties: {
    readonly shape: CanvasShape;
    readonly layer: InkLayer;
}): JSX.Element {
    // fill a stroke that closes, in its own place
    const canvas = useCanvas();
    const isFilled = () => {
        const { form, style: look } = properties.shape;

        return (
            properties.layer === "over" &&
            form.kind === "stroke" &&
            form.isClosed &&
            look.fill !== "none"
        );
    };
    const area = () => {
        // join the stroke's points on the canvas
        const { form } = properties.shape;
        const origin = canvas.origin(properties.shape);
        const places: CanvasPoint[] = [];
        for (let i = 0; form.kind === "stroke" && i + 2 < form.points.length; i += 3) {
            const [x, y] = [form.points[i] ?? 0, form.points[i + 1] ?? 0];
            places.push({ x: origin.x + x, y: origin.y + y });
        }

        return Ink.path(places);
    };
    const path = createMemo(() => {
        // read the stroke's points on the canvas
        const { form } = properties.shape;
        if (form.kind !== "stroke") {
            return "";
        }
        const origin = canvas.origin(properties.shape);
        const points = form.points.map((value, i) =>
            i % 3 === 0 ? origin.x + value : i % 3 === 1 ? origin.y + value : value,
        );

        // outline them with the stroke's pen for lines of its size
        const ink = new Ink(STROKES[properties.shape.style.stroke], form.pen);

        return Ink.path(ink.outline(points));
    });

    return (
        <svg
            data-stroke={properties.shape.id}
            {...style.attrs(
                styles.line,
                styles.fade(properties.shape.style.opacity),
                canvas.erasing().includes(properties.shape.id) && styles.erasing,
            )}
            aria-hidden="true"
        >
            {/* Fill of a closed stroke, under its ink */}
            <Show when={isFilled()}>
                <path
                    data-shape={properties.shape.id}
                    d={area()}
                    {...style.attrs(fillOf(properties.shape.style))}
                />
            </Show>
            <path d={path()} {...style.attrs(inkOf(properties.shape, properties.layer))} />
            <Show when={properties.layer === "over"}>
                <path data-shape={properties.shape.id} d={path()} {...style.attrs(styles.hit)} />
            </Show>
        </svg>
    );
}

/** Draw a path of lines and curves, filled where it closes. */
function PathView(properties: { readonly shape: CanvasShape }): JSX.Element {
    // read the path on the canvas
    const canvas = useCanvas();
    const form = () => {
        const { form: drawn } = properties.shape;

        return drawn.kind === "path" ? drawn : undefined;
    };
    const line = () => {
        const drawn = form();

        return drawn === undefined
            ? ""
            : CanvasPath.of(drawn.nodes, drawn.isClosed).svg(canvas.origin(properties.shape));
    };
    const isFilled = () => form()?.isClosed === true && properties.shape.style.fill !== "none";

    return (
        <svg
            {...style.attrs(
                styles.line,
                styles.fade(properties.shape.style.opacity),
                canvas.erasing().includes(properties.shape.id) && styles.erasing,
            )}
            aria-hidden="true"
        >
            <path d={line()} {...style.attrs(paintOf(properties.shape.style, isFilled()))} />
            <path
                data-shape={properties.shape.id}
                d={line()}
                {...style.attrs(styles.hit, isFilled() && styles.filled)}
            />
        </svg>
    );
}

/** Draw the path under the pen, with the line on to the pointer. */
function SketchView(properties: {
    /** Where the pointer rests on the canvas, none away from it. */
    readonly pointer: CanvasPoint | null;
}): JSX.Element {
    const canvas = useCanvas();
    const line = (sketch: CanvasSketch) => {
        // run on to the pointer from the last point
        const { path, from } = sketch;
        const at = properties.pointer;
        const next =
            at === null || path.isClosed
                ? path
                : path.add(CanvasPath.corner({ x: at.x - from.x, y: at.y - from.y }));

        return next.svg(from);
    };

    return (
        <Show when={canvas.sketch()}>
            {(sketch) => (
                <svg data-slot="canvas-sketch" {...style.attrs(styles.line)} aria-hidden="true">
                    <path d={line(sketch())} {...style.attrs(styles.guideLine)} />
                </svg>
            )}
        </Show>
    );
}

/** Draw the lines a laser pointer left, each point thinner by its age until none is left. */
function LaserView(properties: {
    /** The points of the lines, in the order of their time. */
    readonly trail: readonly LaserPoint[];
    /** The milliseconds each point shows late, so that points that come in turns move evenly. */
    readonly delay: number;
    /** The color it draws in. */
    readonly fill: string;
    /** Remove the points once all faded. */
    readonly onFaded?: () => void;
}): JSX.Element {
    // read the frames' time as the points', absent without a point that shows
    const environment = useEnvironment();
    const [now, setNow] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    const drawnAt = createMemo(() => properties.trail.at(-1)?.time);
    let stop: (() => void) | undefined;
    onCleanup(() => stop?.());
    createEffect(drawnAt, (first) => {
        // go on with the frames under way
        if (first === undefined || stop !== undefined) {
            return;
        }

        // draw each frame until the last point is past its time
        let start: number | undefined;
        stop = loopFrames((time) => {
            // show the first point at the first frame, after its delay
            start ??= time - first + properties.delay;
            const at = time - start;
            const isFaded = at - (untrack(drawnAt) ?? 0) >= LASER_TIME;
            setNow(isFaded ? undefined : at);

            // stop once it faded
            if (isFaded) {
                stop?.();
                stop = undefined;
                untrack(() => properties.onFaded)?.();
            }
        }, environment.display);
    });

    // outline each line's points that show, thinner by their age
    const line = createMemo(() => {
        // read the points that show
        const at = now() ?? 0;
        const isShown = ({ time }: LaserPoint) => properties.delay === 0 || time <= at;
        const points = properties.trail.filter(
            (point) => isShown(point) && at - point.time < LASER_TIME,
        );

        // draw each line apart
        const starts = points.flatMap(({ isStart }, index) =>
            isStart || index === 0 ? [index] : [],
        );

        return starts
            .map((start, index) => {
                const drawn = points.slice(start, starts[index + 1]);
                const radii = drawn.map(
                    ({ time }) => (LASER_WIDTH / 2) * Math.min(1, 1 - (at - time) / LASER_TIME),
                );

                return Ink.path(Ink.ribbon(drawn, radii));
            })
            .join("");
    });

    return (
        <Show when={now() !== undefined && line() !== ""}>
            <svg data-slot="canvas-laser" {...style.attrs(styles.line)} aria-hidden="true">
                <path d={line()} {...style.attrs(styles.laser(properties.fill))} />
            </svg>
        </Show>
    );
}

/** Render the whole of the picture a person crops, faint around the part that shows. */
function CroppedPicture(properties: {
    /** The picture. */
    readonly picture: CanvasPicture;
}): JSX.Element {
    // place it on screen
    const canvas = useCanvas();
    const placed = () => {
        // turn it around the middle of the part
        const { picture } = properties;
        const whole = canvas.toScreen(picture.whole);
        const box = canvas.toScreen(picture.box);
        const middle = CanvasState.center(box);

        return styles.uncropped(
            pixels(whole.x),
            pixels(whole.y),
            pixels(whole.width),
            pixels(whole.height),
            `rotate(${String(picture.shape.rotation)}rad)`,
            `${pixels(middle.x - whole.x)} ${pixels(middle.y - whole.y)}`,
            holeOf(whole, box),
        );
    };

    return (
        <div data-handle="crop" {...style.attrs(placed())}>
            <ObjectEmbed
                reference={properties.picture.form.object}
                isMirrored={properties.picture.form.isMirrored}
                adjustment={properties.picture.form}
            />
        </div>
    );
}

/** Write the area of a box around a smaller one in it, as a clip path. */
function holeOf(around: CanvasBox, inside: CanvasBox): string {
    // run around the box, then around the hole
    const [left, top] = [inside.x - around.x, inside.y - around.y];
    const [right, bottom] = [left + inside.width, top + inside.height];
    const outer = "0 0, 100% 0, 100% 100%, 0 100%, 0 0";
    const inner = [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
        [left, top],
    ].map(([x, y]) => `${pixels(x ?? 0)} ${pixels(y ?? 0)}`);

    return `polygon(evenodd, ${outer}, ${inner.join(", ")})`;
}

/** Render the points of the path under edit, or the pen's, with the pulls of the picked one. */
function PathKnobs(): JSX.Element {
    // read the path and where it starts on the canvas
    const canvas = useCanvas();
    const shown = () => {
        const shaped = canvas.editingPath();
        const sketch = canvas.sketch();

        return sketch !== undefined
            ? { path: sketch.path, origin: sketch.from }
            : shaped === undefined
              ? undefined
              : { path: shaped.path, origin: canvas.origin(shaped.shape) };
    };
    const screenOf = (at: CanvasPoint, origin: CanvasPoint): CanvasPoint => {
        const { x, y } = canvas.toScreen({
            x: origin.x + at.x,
            y: origin.y + at.y,
            width: 0,
            height: 0,
        });

        return { x, y };
    };

    // list each point, and the pulls of the picked one that curve
    const knobs = () => {
        const read = shown();

        return read === undefined
            ? []
            : read.path.nodes.flatMap((node, index) => {
                  const place = screenOf(node.place, read.origin);
                  const pulls = (["before", "after"] as const).filter(
                      (side) =>
                          canvas.node() === index && (node[side].x !== 0 || node[side].y !== 0),
                  );

                  return [
                      { name: `${String(index)}:place`, at: place, place, isPull: false },
                      ...pulls.map((side) => ({
                          name: `${String(index)}:${side}`,
                          at: screenOf(
                              {
                                  x: node.place.x + node[side].x,
                                  y: node.place.y + node[side].y,
                              },
                              read.origin,
                          ),
                          place,
                          isPull: true,
                      })),
                  ];
              });
    };

    return (
        <>
            {/* Lines from the picked point to its pulls */}
            <svg {...style.attrs(styles.line)} aria-hidden="true">
                <For each={knobs().filter((knob) => knob.isPull)}>
                    {(knob) => (
                        <path
                            d={`M ${String(knob.place.x)} ${String(knob.place.y)} L ${String(knob.at.x)} ${String(knob.at.y)}`}
                            {...style.attrs(styles.guideLine)}
                        />
                    )}
                </For>
            </svg>

            {/* Points and pulls */}
            <For each={knobs()} keyed={(knob) => knob.name}>
                {(knob) => (
                    <div
                        data-handle={`node:${knob().name}`}
                        {...style.attrs(
                            styles.handle(pixels(knob().at.x), pixels(knob().at.y), "move"),
                            styles.knob,
                            knob().isPull && styles.round,
                            knob().name === `${String(canvas.node() ?? -1)}:place` &&
                                styles.current,
                        )}
                    />
                )}
            </For>
        </>
    );
}

/** Render the selection's box and handles, and the box a person drags out, on screen. */
export function CanvasSelection(): JSX.Element {
    // read the one selected shape, if exactly one is
    const canvas = useCanvas();
    const single = () => {
        const [id, ...rest] = canvas.selection();
        const shape = id === undefined || rest.length > 0 ? undefined : canvas.byId().get(id);

        return shape;
    };
    const isResizable = () => canvas.isEditable() && canvas.movable(canvas.selection()).length > 0;
    const isArrow = () => isResizable() && single()?.form.kind === "arrow";
    const growable = createMemo(
        (): readonly CanvasSide[] => {
            // draw on from one box, note or embed
            const lone = single();
            const isDrawnOn =
                lone !== undefined &&
                canvas.editing() === undefined &&
                ["box", "note", "embed"].includes(lone.form.kind);

            return isDrawnOn && isResizable() ? canvas.growSides(lone) : [];
        },
        { equals: (one, other) => one.join(" ") === other.join(" ") },
    );
    const cropped = () => canvas.editingPicture();
    const box = createMemo(
        () => {
            // frame a lone turned shape in its own box, turned with it, else the box around all
            const lone = single();
            const selected =
                lone === undefined ? canvas.selected(canvas.selection()) : canvas.box(lone);

            // frame a crop at its edges, and leave room for the handles around the rest
            const shown = selected === undefined ? undefined : canvas.toScreen(selected);

            return shown === undefined || cropped() !== undefined ? shown : frameOf(shown);
        },
        { equals: (one, other) => CanvasState.isSame(one, other) },
    );
    // list what each part draws, as a list's item keeps its last value while it goes
    const frames = () => {
        const framed = isArrow() || canvas.isDrawing() ? undefined : box();

        return framed === undefined ? [] : [framed];
    };
    const singles = () => {
        const shape = single();

        return shape === undefined ? [] : [shape];
    };
    const turn = () => `rotate(${String(single()?.rotation ?? 0)}rad)`;
    const isRotatable = () => {
        // turn a selection of shapes drawn in boxes of their own
        const selected = canvas.selection().map((id) => canvas.byId().get(id));

        return (
            isResizable() &&
            selected.every((shape) => shape !== undefined && CanvasState.isRotatable(shape))
        );
    };

    // measure an arrow between its ends on screen
    const lengthOf = (shape: CanvasShape): number => {
        const { start, end } = canvas.arrow(shape);

        return Math.hypot(end.x - start.x, end.y - start.y) * canvas.camera().zoom;
    };

    return (
        <div data-slot="canvas-selection" {...style.attrs(styles.overlay)}>
            {/* What a crop leaves out of its picture */}
            <Show when={cropped()}>{(each) => <CroppedPicture picture={each()} />}</Show>

            {/* Selection box */}
            <For each={frames()} keyed={() => "frame"}>
                {(at) => (
                    <div
                        {...style.attrs(
                            styles.selection(
                                pixels(at().x),
                                pixels(at().y),
                                pixels(at().width),
                                pixels(at().height),
                                turn(),
                            ),
                        )}
                    >
                        <Show when={isRotatable() && cropped() === undefined}>
                            <div
                                data-handle="rotate"
                                {...style.attrs(styles.rotateHandle, styles.knob, styles.round)}
                            />
                        </Show>
                        <Show when={growable().length > 0}>
                            <For each={growable()}>
                                {(side) => (
                                    <div
                                        data-handle={`grow:${side}`}
                                        {...style.attrs(
                                            styles.handle(
                                                GROW_SIDES[side].left,
                                                GROW_SIDES[side].top,
                                                "crosshair",
                                            ),
                                            styles.knob,
                                            styles.round,
                                            styles.dot,
                                        )}
                                    />
                                )}
                            </For>
                        </Show>
                        <Show when={isResizable()}>
                            <For
                                each={handlesOf(
                                    single(),
                                    canvas.pictures().length > 0 && cropped() === undefined,
                                )}
                            >
                                {(handle) => (
                                    <div
                                        data-handle={handle}
                                        {...style.attrs(
                                            styles.handle(
                                                handleLeft(handle),
                                                handleTop(handle),
                                                handleCursor(handle),
                                            ),
                                            styles.knob,
                                        )}
                                    />
                                )}
                            </For>
                        </Show>
                    </div>
                )}
            </For>

            {/* Arrow ends, and the middle that bends a curve */}
            <For each={isArrow() ? singles() : []} keyed={(shape) => shape.id}>
                {(arrow) => (
                    <For each={knobsOf(arrow(), lengthOf(arrow()))}>
                        {(end) => {
                            const at = () => {
                                // place the knob on the arrow's end, on screen
                                const line = canvas.arrow(arrow());
                                const point = line[end === "bend" ? "middle" : end];
                                const { zoom, x, y } = canvas.camera();

                                // move the bend handle above the arrow's label
                                const isLabeled = end === "bend" && arrow().label !== "";
                                const rise = isLabeled ? BEND_OFFSET : 0;

                                return { x: point.x * zoom + x, y: point.y * zoom + y - rise };
                            };

                            return (
                                <div
                                    data-handle={end}
                                    {...style.attrs(
                                        styles.handle(
                                            pixels(at().x),
                                            pixels(at().y),
                                            end === "bend" ? "move" : "crosshair",
                                        ),
                                        styles.knob,
                                        styles.round,
                                    )}
                                />
                            );
                        }}
                    </For>
                )}
            </For>

            {/* Points of a path */}
            <PathKnobs />

            {/* Lines the moved shapes snap to */}
            <For each={canvas.guides()} keyed={(guide) => `${guide.axis} ${String(guide.at)}`}>
                {(guide) => {
                    const at = () => {
                        // place the line on screen, a pixel across
                        const { axis, from, to } = guide();
                        const { zoom, x, y } = canvas.camera();
                        const position = guide().at * zoom + (axis === "x" ? x : y);
                        const start = from * zoom + (axis === "x" ? y : x);
                        const length = (to - from) * zoom;

                        return axis === "x"
                            ? styles.guide(pixels(position), pixels(start), "1px", pixels(length))
                            : styles.guide(pixels(start), pixels(position), pixels(length), "1px");
                    };

                    return <div data-slot="canvas-guide" {...style.attrs(at())} />;
                }}
            </For>

            {/* Box a person drags out */}
            <Show when={canvas.marquee()}>
                {(marquee) => {
                    const at = () => canvas.toScreen(marquee());

                    return (
                        <div
                            {...style.attrs(
                                styles.marquee(
                                    pixels(at().x),
                                    pixels(at().y),
                                    pixels(at().width),
                                    pixels(at().height),
                                ),
                            )}
                        />
                    );
                }}
            </Show>
        </div>
    );
}

/** Render the canvas tools, and a menu of those that do not fit and the canvas's actions. */
export function CanvasToolbar(properties: CanvasElementProperties): JSX.Element {
    // show Undo on phones
    const canvas = useCanvas();
    const locale = useLocale();
    const pageWindow = usePageWindow();

    return renderElement(
        "div",
        "canvas-toolbar",
        properties,
        () => [surface.popover, styles.dock, styles.tools, canvas.isLoading() && styles.waiting],
        {
            get inert() {
                return canvas.isLoading();
            },
            role: "toolbar" as const,
            get "aria-label"() {
                return locale().render(t.context("label")`Tools`);
            },
            get children() {
                return (
                    <Overflow>
                        <CanvasToolGroup />
                        <Show when={!canvas.isReadOnly()}>
                            {/* Undo */}
                            <Show when={pageWindow.size() === "compact"}>
                                <CanvasUndo />
                            </Show>
                            <CanvasEmbedButton />
                            <CanvasToolLock />
                        </Show>
                        <CanvasMenu />
                    </Overflow>
                );
            },
        },
    );
}

/** Render the tools as one group. */
function CanvasToolGroup(): JSX.Element {
    // measure again when the tool changes
    const canvas = useCanvas();
    const actions = useActions();
    const overflow = useOverflow();
    let element: HTMLElement | undefined;
    createEffect(
        () => canvas.tool(),
        () => overflow.measure(),
    );

    return (
        <ToggleGroup
            ref={(created: HTMLElement) => (element = created)}
            value={canvas.tool()}
            disallowEmptySelection
            onValueChange={(value: string) =>
                pickFrom(value, CANVAS_TOOLS, (tool) => {
                    actions.start(useTool, element ?? null, { tool });
                })
            }
        >
            <For each={canvas.tools()}>
                {(tool) => (
                    <>
                        <Show when={GROUP_STARTS.has(tool)}>
                            <ToolbarSeparator />
                        </Show>
                        <CanvasToolItem tool={tool} />
                        <Show when={tool === "box"}>
                            <OutlineMenu />
                        </Show>
                        <Show when={tool === "frame"}>
                            <FrameSizeMenu />
                        </Show>
                    </>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Render the menu of the tools that do not fit, then the canvas's actions. */
function CanvasMenu(): JSX.Element {
    // show the button beside whatever fits
    const locale = useLocale();
    const overflow = useOverflow();
    let element: HTMLElement | undefined;
    overflow.add({ kind: "item", element: () => element, priority: () => Infinity });

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                ref={(created: HTMLElement) => (element = created)}
                render={(trigger) => <Button variant="ghost" isIconOnly size="sm" {...trigger} />}
                aria-label={locale().render(t.context("label")`Canvas menu`)}
            >
                <Icon icon="ellipsis" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
                <Show when={overflow.hidden().length > 0}>
                    <For each={overflow.hidden()}>
                        {(entry) => <OverflowMenuItem entry={entry} />}
                    </For>
                    <DropdownMenuSeparator />
                </Show>
                <CanvasItems point={undefined} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render one tool with its tooltip. */
function CanvasToolItem(properties: {
    /** The tool. */
    readonly tool: CanvasTool;
}): JSX.Element {
    // hide the current tool last
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    const tool = untrack(() => properties.tool);
    const choice = TOOLS[tool];
    const keys = () => actions.shortcut(useTool, { tool });
    let element: HTMLElement | undefined;
    useOverflow().add({
        kind: "item",
        element: () => element,
        priority: () => (canvas.tool() === tool ? 2 : FIRST_TOOLS.has(tool) ? 1 : 0),
    });

    // draw the box in its outline
    const icon = () => (tool === "box" ? OUTLINES[canvas.outline()].icon : choice.icon);

    return (
        <Tooltip>
            <TooltipTrigger
                ref={(created: HTMLElement) => (element = created)}
                render={(attributes) => (
                    <ToggleGroupItem
                        {...attributes}
                        value={tool}
                        isIconOnly
                        aria-label={locale().render(choice.title)}
                    >
                        <Icon icon={icon()} />
                    </ToggleGroupItem>
                )}
            />
            <TooltipContent>
                {locale().render(choice.title)}
                <Show when={keys()}>{(shortcut) => <KbdShortcut keys={shortcut()} />}</Show>
            </TooltipContent>
        </Tooltip>
    );
}

/** Render the Undo button. */
function CanvasUndo(): JSX.Element {
    // hide Undo after other tools
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element, priority: () => 1 });

    return (
        <ActionButton
            ref={(created: HTMLElement) => (element = created)}
            action={undo}
            variant="ghost"
            size="sm"
            isIconOnly
            xstyle={styles.tool}
        />
    );
}

/** Render the button that embeds an object. */
function CanvasEmbedButton(): JSX.Element {
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element });

    return (
        <ActionButton
            ref={(created: HTMLElement) => (element = created)}
            action={embedObject}
            variant="ghost"
            size="sm"
            isIconOnly
            xstyle={styles.tool}
        />
    );
}

/** Render the button that locks the current tool. */
function CanvasToolLock(): JSX.Element {
    // hide the lock when it does not fit
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    let element: HTMLElement | undefined;
    useOverflow().add({ kind: "item", element: () => element });

    return (
        <Tooltip>
            <TooltipTrigger
                ref={(created: HTMLElement) => (element = created)}
                render={(attributes) => (
                    <Toggle
                        {...attributes}
                        size="sm"
                        isIconOnly
                        pressed={canvas.isToolLocked()}
                        aria-label={locale().render(lockTool.title)}
                        onPressedChange={() => actions.start(lockTool, element ?? null, {})}
                    >
                        <Icon icon={canvas.isToolLocked() ? "lock" : "lock-open"} />
                    </Toggle>
                )}
            />
            <TooltipContent>
                {locale().render(lockTool.title)}
                <Show when={actions.shortcut(lockTool, {})}>
                    {(shortcut) => <KbdShortcut keys={shortcut()} />}
                </Show>
            </TooltipContent>
        </Tooltip>
    );
}

/** Render the menu of what a tool draws, such as a box's outline. */
function ToolMenu(properties: {
    /** What the menu picks, as people read it. */
    readonly label: string;
    /** The picked choice. */
    readonly value: string;
    /** The icon of the menu among the tools that do not fit. */
    readonly icon: IconName;
    /** The choices. */
    readonly choices: readonly Choice[];
    /** Pick a choice, from the menu's button. */
    readonly onPick: (value: string, element: HTMLElement | null) => void;
}): JSX.Element {
    // list the choices
    let element: HTMLElement | undefined;
    const items = (): JSX.Element => (
        <DropdownMenuRadioGroup
            value={properties.value}
            onValueChange={(value: string) => properties.onPick(value, element ?? null)}
        >
            <For each={properties.choices} keyed={(choice) => choice.value}>
                {(choice) => (
                    <DropdownMenuRadioItem value={schema.string().parse(choice().value)}>
                        <DropdownMenuMedia>
                            <ChoiceIcon choice={choice()} />
                        </DropdownMenuMedia>
                        {choice().title}
                    </DropdownMenuRadioItem>
                )}
            </For>
        </DropdownMenuRadioGroup>
    );

    // move them into the toolbar's menu when the button does not fit
    useOverflow().add({
        kind: "item",
        element: () => element,
        icon: () => <Icon icon={properties.icon} />,
        menu: items,
    });

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                ref={(created: HTMLElement) => (element = created)}
                render={(trigger) => <Button variant="ghost" isIconOnly size="sm" {...trigger} />}
                aria-label={properties.label}
            >
                <Icon icon="chevron-down" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
                {items()}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render the menu of the outlines a new box draws. */
function OutlineMenu(): JSX.Element {
    // list the outlines
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    const choices = () =>
        CanvasOutline.options.map((value) => Choice.of({ value, ...OUTLINES[value] }, locale()));

    return (
        <ToolMenu
            label={locale().render(t.context("label")`Outline`)}
            icon={OUTLINES[canvas.outline()].icon}
            value={canvas.outline()}
            choices={choices()}
            onPick={(value, element) =>
                pickFrom(value, CanvasOutline.options, (outline) => {
                    actions.start(useTool, element, { tool: "box", outline });
                })
            }
        />
    );
}

/** Render the menu of the sizes a new frame takes, nothing without sizes. */
function FrameSizeMenu(): JSX.Element {
    // list the sizes after the default
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    const custom = { value: "", title: t.context("option")`Custom`, icon: "frame" } as const;
    const choices = (preset: Preset) =>
        [custom, ...preset.choices].map((choice) => Choice.of(choice, locale()));

    return (
        <Show when={canvas.options.frameSizes}>
            {(preset) => (
                <ToolMenu
                    label={locale().render(t.context("label")`Frame size`)}
                    icon="proportions"
                    value={canvas.frameSize() ?? ""}
                    choices={choices(preset())}
                    onPick={(size, element) =>
                        actions.start(useTool, element, { tool: "frame", size })
                    }
                />
            )}
        </Show>
    );
}

/** Render the look of the selection, or of new shapes: swatch, fill, edge and thickness. */
export function CanvasStylePanel(properties: CanvasElementProperties): JSX.Element {
    // read the look of the first selected shape, else of new shapes
    const canvas = useCanvas();
    const locale = useLocale();
    const current = (): CanvasStyle => {
        const [id] = canvas.selection();
        const shape = id === undefined ? undefined : canvas.byId().get(id);

        return shape?.style ?? canvas.style();
    };

    // give the slider one list per opacity
    const opacity = createMemo(() => [current().opacity], {
        equals: ([one], [other]) => one === other,
    });

    // show the parts a selected shape or the tool in hand draws
    const isDrawn = (part: keyof CanvasStyle): boolean => canvas.isDrawn(part);

    // show while a person styles shapes
    return (
        <Show when={canvas.isStyling()}>
            {renderElement(
                "div",
                "canvas-style",
                properties,
                [[surface.popover, styles.dock], styles.side],
                {
                    get "aria-label"() {
                        return locale().render(t.context("label")`Style`);
                    },
                    get children() {
                        return (
                            <>
                                {/* Swatches */}
                                <Show when={isDrawn("color")}>
                                    <div {...style.attrs(styles.palette)}>
                                        <For each={SWATCHES}>
                                            {(each) => (
                                                <button
                                                    type="button"
                                                    aria-label={locale().render(
                                                        SwatchName.choices[each].title,
                                                    )}
                                                    aria-pressed={
                                                        current().color === each ? "true" : "false"
                                                    }
                                                    {...style.attrs(
                                                        state.focus,
                                                        styles.color(swatches[each].mark),
                                                    )}
                                                    onClick={() =>
                                                        canvas.restyle({
                                                            color: each,
                                                            background: each,
                                                        })
                                                    }
                                                />
                                            )}
                                        </For>
                                    </div>
                                </Show>

                                {/* Fill */}
                                <Show when={isDrawn("fill")}>
                                    <ToggleGroup
                                        value={current().fill}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Fill`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(value, ["none", "semi", "solid"], (fill) =>
                                                canvas.restyle({ fill }),
                                            )
                                        }
                                    >
                                        <For each={["none", "semi", "solid"] as const}>
                                            {(fill) => (
                                                <ToggleGroupItem
                                                    value={fill}
                                                    isIconOnly
                                                    aria-label={locale().render(FILLS[fill])}
                                                >
                                                    <span
                                                        {...style.attrs(
                                                            styles.preview,
                                                            previewOf(fill, current()),
                                                        )}
                                                    />
                                                </ToggleGroupItem>
                                            )}
                                        </For>
                                    </ToggleGroup>
                                </Show>

                                {/* Edge */}
                                <Show when={isDrawn("dash")}>
                                    <ToggleGroup
                                        value={current().dash}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Edge`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(value, ["solid", "dashed", "dotted"], (dash) =>
                                                canvas.restyle({ dash }),
                                            )
                                        }
                                    >
                                        <ToggleGroupItem
                                            value="solid"
                                            isIconOnly
                                            aria-label={locale().render(t.context("option")`Solid`)}
                                        >
                                            <Icon icon="minus" />
                                        </ToggleGroupItem>
                                        <ToggleGroupItem
                                            value="dashed"
                                            isIconOnly
                                            aria-label={locale().render(
                                                t.context("option")`Dashed`,
                                            )}
                                        >
                                            <Icon icon="ellipsis" />
                                        </ToggleGroupItem>
                                        <ToggleGroupItem
                                            value="dotted"
                                            isIconOnly
                                            aria-label={locale().render(
                                                t.context("option")`Dotted`,
                                            )}
                                        >
                                            <Icon icon="grip-horizontal" />
                                        </ToggleGroupItem>
                                    </ToggleGroup>
                                </Show>

                                {/* Thickness */}
                                <Show when={isDrawn("stroke")}>
                                    <ToggleGroup
                                        value={current().stroke}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Thickness`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(value, ["small", "medium", "large"], (width) =>
                                                canvas.restyle({ stroke: width }),
                                            )
                                        }
                                    >
                                        <ToggleGroupItem value="small">S</ToggleGroupItem>
                                        <ToggleGroupItem value="medium">M</ToggleGroupItem>
                                        <ToggleGroupItem value="large">L</ToggleGroupItem>
                                    </ToggleGroup>
                                </Show>

                                {/* Text size */}
                                <Show when={isDrawn("text")}>
                                    <ToggleGroup
                                        value={current().text}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Text size`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(
                                                value,
                                                ["small", "medium", "large", "huge"],
                                                (height) => canvas.restyle({ text: height }),
                                            )
                                        }
                                    >
                                        <ToggleGroupItem value="small">S</ToggleGroupItem>
                                        <ToggleGroupItem value="medium">M</ToggleGroupItem>
                                        <ToggleGroupItem value="large">L</ToggleGroupItem>
                                        <ToggleGroupItem value="huge">XL</ToggleGroupItem>
                                    </ToggleGroup>
                                </Show>

                                {/* Font */}
                                <Show when={isDrawn("font")}>
                                    <ToggleGroup
                                        value={current().font}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Font`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(value, ["sans", "serif", "mono"], (face) =>
                                                canvas.restyle({ font: face }),
                                            )
                                        }
                                    >
                                        <For each={["sans", "serif", "mono"] as const}>
                                            {(face) => (
                                                <ToggleGroupItem
                                                    value={face}
                                                    isIconOnly
                                                    aria-label={locale().render(FACE_TITLES[face])}
                                                >
                                                    <span
                                                        {...style.attrs(styles.face(FACES[face]))}
                                                    >
                                                        Aa
                                                    </span>
                                                </ToggleGroupItem>
                                            )}
                                        </For>
                                    </ToggleGroup>
                                </Show>

                                {/* Alignment */}
                                <Show when={isDrawn("align")}>
                                    <ToggleGroup
                                        value={current().align}
                                        disallowEmptySelection
                                        aria-label={locale().render(t.context("label")`Alignment`)}
                                        onValueChange={(value: string) =>
                                            pickFrom(value, ["start", "center", "end"], (align) =>
                                                canvas.restyle({ align }),
                                            )
                                        }
                                    >
                                        <For each={["start", "center", "end"] as const}>
                                            {(side) => (
                                                <ToggleGroupItem
                                                    value={side}
                                                    isIconOnly
                                                    aria-label={locale().render(ALIGNS[side].title)}
                                                >
                                                    <Icon icon={ALIGNS[side].icon} />
                                                </ToggleGroupItem>
                                            )}
                                        </For>
                                    </ToggleGroup>
                                </Show>

                                {/* Opacity */}
                                <Show when={isDrawn("opacity")}>
                                    <Slider
                                        aria-label={locale().render(t.context("label")`Opacity`)}
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        format={{ style: "percent" }}
                                        value={opacity()}
                                        onValueChange={([next]) => {
                                            if (next !== undefined) {
                                                canvas.restyle({ opacity: next });
                                            }
                                        }}
                                    />
                                </Show>
                            </>
                        );
                    },
                },
            )}
        </Show>
    );
}

/** Lay the zoom and the toolbar out in a row at the bottom, one above the other when narrow. */
export function CanvasFooter(properties: CanvasElementProperties): JSX.Element {
    return renderElement("div", "canvas-footer", properties, styles.controls);
}

/** Fit the shapes whenever they change, until a person moves the camera. */
export function CanvasFit(): JSX.Element {
    const canvas = useCanvas();
    createEffect(
        () => canvas.extent(),
        () => canvas.refit(),
    );

    return null;
}

/** Render the zoom buttons, except on touch screens. */
export function CanvasZoom(properties: CanvasElementProperties): JSX.Element {
    // hide the buttons on touch screens
    const canvas = useCanvas();
    const locale = useLocale();
    const isTouch = createMediaQuery(TOUCH);
    const buttons = () =>
        renderElement(
            "div",
            "canvas-zoom",
            properties,
            () => [surface.popover, styles.dock, styles.zoom, canvas.isLoading() && styles.waiting],
            {
                get inert() {
                    return canvas.isLoading();
                },
                get children() {
                    return (
                        <>
                            <Button
                                variant="ghost"
                                isIconOnly
                                aria-label={locale().render(t.context("action")`Zoom out`)}
                                onClick={() => canvas.step(-1)}
                            >
                                <Icon icon="minus" />
                            </Button>
                            {/* Zoom menu */}
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    render={(trigger) => (
                                        <Button
                                            variant="ghost"
                                            xstyle={styles.percent}
                                            {...trigger}
                                        />
                                    )}
                                    aria-label={locale().render(t.context("label")`Zoom`)}
                                >
                                    {canvas.isLoading()
                                        ? null
                                        : locale().number(canvas.camera().zoom, {
                                              style: "percent",
                                          })}
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="center" side="top">
                                    <MenuAction action={zoomIn} />
                                    <MenuAction action={zoomOut} />
                                    <MenuAction action={resetZoom} />
                                    <MenuAction action={zoomToFit} />
                                    <MenuAction action={zoomToSelection} />
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <Button
                                variant="ghost"
                                isIconOnly
                                aria-label={locale().render(t.context("action")`Zoom in`)}
                                onClick={() => canvas.step(1)}
                            >
                                <Icon icon="plus" />
                            </Button>
                        </>
                    );
                },
            },
        );

    return <Show when={!isTouch()}>{buttons()}</Show>;
}

// ================================================================================
// Gestures
// ================================================================================

/** Follow a pointer from a press until it lets go, past a hand's tremor first. */
function follow(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    move: (screen: CanvasPoint, step: PointerEvent) => void,
    end: (isMoved: boolean, step: PointerEvent) => void,
    display: Display | undefined,
    tremor: number = DRAG_DISTANCE,
): void {
    // follow the drag from the press
    const view: HTMLElement = event.currentTarget;
    const from = pointOf(event, view);
    let last: { readonly point: CanvasPoint; readonly step: PointerEvent } | undefined;
    let stopScroll: (() => void) | undefined;
    event.preventDefault();
    view.setPointerCapture(event.pointerId);
    const listening = new AbortController();
    const { signal } = listening;
    const isOwn = (step: PointerEvent): boolean => step.pointerId === event.pointerId;

    // stop listening and release the pointer when the canvas cancels the gesture
    canvas.begin(() => {
        listening.abort();
        stopScroll?.();
        if (view.hasPointerCapture(event.pointerId)) {
            view.releasePointerCapture(event.pointerId);
        }
    });

    // scroll while the pointer is at an edge, and update the drag
    const scroll = (): void => {
        if (last !== undefined) {
            const speed = canvas.scrollAt(from, last.point);
            if (speed.x !== 0 || speed.y !== 0) {
                canvas.pan({ x: 0 - speed.x, y: 0 - speed.y });
                flush();
                move(last.point, last.step);
            }
        }
    };

    // move with the pointer, past the tremor
    view.addEventListener(
        "pointermove",
        (step) => {
            // ignore other pointers and small moves
            const point = pointOf(step, view);
            const isMoving = Math.hypot(point.x - from.x, point.y - from.y) > tremor;
            if (!isOwn(step) || (last === undefined && !isMoving)) {
                return;
            }

            // start scrolling with the drag
            if (last === undefined && display !== undefined) {
                stopScroll = loopFrames(scroll, display);
            }
            last = { point, step };
            move(point, step);
        },
        { signal },
    );
    view.addEventListener(
        "pointerup",
        (step) => {
            if (isOwn(step)) {
                listening.abort();
                stopScroll?.();
                canvas.end();
                end(last !== undefined, step);
            }
        },
        { signal },
    );

    // drop the gesture on Escape, or once the device takes the pointer away
    view.addEventListener("pointercancel", (step) => isOwn(step) && canvas.cancel(), { signal });
    view.ownerDocument.addEventListener(
        "keydown",
        (key) => {
            if (key.key === "Escape") {
                key.preventDefault();
                key.stopImmediatePropagation();
                canvas.cancel();
            }
        },
        { signal, capture: true },
    );
}

/** Pan the camera with the pointer. */
function panFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
): void {
    let last = pointOf(event, event.currentTarget);
    follow(
        event,
        canvas,
        (point) => {
            canvas.pan({ x: point.x - last.x, y: point.y - last.y });
            last = point;
        },
        () => undefined,
        undefined,
    );
}

/** Do what the tool does with a press: select, move, resize, or draw a new shape. */
function pressWith(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    display: Display,
): void {
    // read where the press starts and what the tool draws
    const view: HTMLElement = event.currentTarget;
    const start = canvas.toCanvas(pointOf(event, view));
    const tool = canvas.tool();
    const handle =
        event.target instanceof Element
            ? event.target.closest("[data-handle]")?.getAttribute("data-handle")
            : undefined;
    const target = CanvasState.shapeAt(event.target);
    const id = target === undefined ? undefined : canvas.pick(target);

    // move a point of a path, or pull its curve
    const shaped = canvas.editingPath();
    const cropped = tool === "select" ? canvas.editingPicture() : undefined;
    const isKnob = handle !== undefined && handle !== null;
    if (tool === "select" && shaped !== undefined && handle?.startsWith("node:") === true) {
        dragNode(event, canvas, handle, shaped, display);
    }
    // add a point where a press meets the line of the path under edit
    else if (tool === "select" && shaped !== undefined && target === shaped.shape.id) {
        addNode(canvas, shaped, start);
    }
    // crop the picture under edit by a side or corner, or move it within its box
    else if (cropped !== undefined && (isKnob || target === cropped.shape.id)) {
        cropFrom(event, canvas, cropped, handle, start, display);
    }
    // point with the laser, whose line fades behind it
    else if (tool === "laser") {
        pointFrom(event, canvas);
    }
    // draw a path with the pen: a corner by a click, a curve by a drag
    else if (tool === "pen") {
        canvas.pen(start);
        follow(
            event,
            canvas,
            (point) => canvas.pullPen(canvas.toCanvas(point)),
            () => canvas.liftPen(),
            undefined,
        );
    }
    // draw on from a side of the shape
    else if (tool === "select" && handle?.startsWith("grow:") === true) {
        growFrom(event, canvas, handle, display);
    }
    // turn the selection around its middle
    else if (tool === "select" && handle === "rotate") {
        rotateFrom(event, canvas, start, display);
    }
    // resize the selected shape, or move an arrow's end
    else if (tool === "select" && handle !== undefined && handle !== null) {
        dragHandle(event, canvas, handle, display);
    }
    // select a shape and move the selection
    else if (tool === "select" && id !== undefined) {
        const isSelected = canvas.selection().includes(id);
        const selection = isSelected ? canvas.selection() : canvas.select([id], event.shiftKey);
        const moved = canvas.movable(selection);
        const before = canvas.selected(selection);
        const snap = canvas.snapper(new Set(selection));
        const nameOf = canvas.naming();
        const shiftOf = (screen: CanvasPoint, step: PointerEvent): CanvasPoint => {
            // lock the move to its longer axis with Shift
            const at = canvas.toCanvas(screen);
            const by = { x: at.x - start.x, y: at.y - start.y };
            const isLevel = Math.abs(by.x) > Math.abs(by.y);
            const locked = step.shiftKey ? { x: isLevel ? by.x : 0, y: isLevel ? 0 : by.y } : by;

            // snap the box moved to the shapes around, along the free axes, unless Mod is held
            if (before === undefined || isUnsnapped(step)) {
                canvas.showGuides([]);
                return locked;
            }
            const snapped = snap({ ...before, x: before.x + locked.x, y: before.y + locked.y });
            canvas.showGuides(snapped.guides);
            const isLocked = (axis: "x" | "y") => step.shiftKey && locked[axis] === 0;

            return {
                x: locked.x + (isLocked("x") ? 0 : snapped.by.x),
                y: locked.y + (isLocked("y") ? 0 : snapped.by.y),
            };
        };
        follow(
            event,
            canvas,
            (point, step) => {
                // move the shapes, or copies of them with Alt
                canvas.revert();
                if (step.altKey) {
                    canvas.previewCopies(moved, shiftOf(point, step), nameOf);
                } else {
                    canvas.move(moved, shiftOf(point, step), false);
                }
            },
            (isMoved, step) => {
                // create the copies moved with Alt
                if (isMoved && step.altKey) {
                    canvas.moveCopies(moved, shiftOf(pointOf(step, view), step), nameOf);
                }
                // settle the move
                else if (isMoved) {
                    canvas.revert();
                    canvas.move(moved, shiftOf(pointOf(step, view), step), true);
                    canvas.commit();
                }
                // select the shape alone
                else if (!event.shiftKey) {
                    canvas.select([id]);
                }
                // take a selected shape out of the selection with Shift
                else if (isSelected) {
                    canvas.select(selection.filter((each) => each !== id));
                }
                canvas.showGuides([]);
            },
            display,
        );
    }
    // drag out a box to select what it touches
    else if (tool === "select") {
        const before = event.shiftKey ? canvas.selection() : [];
        if (!event.shiftKey) {
            canvas.select([]);
        }
        follow(
            event,
            canvas,
            (point) =>
                canvas.drag(
                    CanvasState.around([start, canvas.toCanvas(point)]),
                    event.shiftKey,
                    before,
                ),
            () => canvas.drag(undefined, false, before),
            display,
        );
    }
    // draw a box, note, text or frame over a dragged box, or a click's default size
    else if (tool === "box" || tool === "note" || tool === "text" || tool === "frame") {
        const drawnId = canvas.options.newId();
        const snap = canvas.snapper(new Set());
        const spanned = (screen: CanvasPoint, step: PointerEvent): CanvasBox => {
            // snap the far corner, then square the box with Shift
            const end = snapPoint(canvas, snap, canvas.toCanvas(screen), step);
            const side = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
            const squared = {
                x: start.x + Math.sign(end.x - start.x) * side,
                y: start.y + Math.sign(end.y - start.y) * side,
            };

            return CanvasState.around([start, step.shiftKey ? squared : end]);
        };
        follow(
            event,
            canvas,
            (point, step) =>
                canvas.preview([{ ...canvas.draft(tool, spanned(point, step)), id: drawnId }]),
            (isMoved, step) => {
                // create the shape the drag spans, or a default one at the press
                const box = spanned(pointOf(step, view), step);
                canvas.showGuides([]);
                canvas.finish();
                const isDrawn = isMoved && CanvasState.isDrawn(box);
                canvas.create({ ...canvas.draft(tool, isDrawn ? box : start), id: drawnId });
            },
            display,
        );
    }
    // draw an arrow, or a line without heads, from the shape or point pressed to the one let go at
    else if (tool === "arrow" || tool === "line") {
        const drawnId = canvas.options.newId();
        const origin = canvas.startAt(start);
        const first = canvas.endAt(origin, start, isUnsnapped(event));
        const head = tool === "arrow" ? "arrow" : "none";
        const arrowTo = (point: CanvasPoint, step: PointerEvent): CanvasDraft =>
            arrowOf(
                canvas,
                origin,
                first,
                canvas.endAt(origin, point, isUnsnapped(step), first),
                head,
            );
        const reached = (screen: CanvasPoint, step: PointerEvent): CanvasPoint => {
            // turn the line in steps with Shift
            const point = canvas.toCanvas(screen);
            const angle = Math.atan2(point.y - start.y, point.x - start.x);
            const length = Math.hypot(point.x - start.x, point.y - start.y);
            const stepped = CanvasState.stepped(angle);

            return step.shiftKey
                ? {
                      x: start.x + Math.cos(stepped) * length,
                      y: start.y + Math.sin(stepped) * length,
                  }
                : point;
        };
        follow(
            event,
            canvas,
            (point, step) =>
                canvas.preview([{ ...arrowTo(reached(point, step), step), id: drawnId }]),
            (isMoved, step) => {
                canvas.finish();
                if (isMoved) {
                    canvas.create({
                        ...arrowTo(reached(pointOf(step, view), step), step),
                        id: drawnId,
                    });
                }
            },
            display,
        );
    }
    // erase the shapes the pointer passes over
    else if (tool === "eraser") {
        eraseFrom(event, canvas, display);
    }
    // draw freehand with ink or a highlighter, on a canvas that stays in place
    else if (tool === "draw" || tool === "highlighter") {
        const pen: CanvasPen = tool === "draw" ? "ink" : "highlighter";
        const { zoom } = canvas.camera();
        const { parent, x, y } = canvas.startAt(start);
        const origin = { parent, x: Math.round(x), y: Math.round(y) };
        const drawnId = canvas.options.newId();
        const sampleOf = (at: CanvasPoint, step: PointerEvent, pressure: number): InkSample => {
            // place it from the stroke's origin, with the pressure of a pen alone
            const point = canvas.toCanvas(at);

            return {
                x: point.x - start.x + x - origin.x,
                y: point.y - start.y + y - origin.y,
                time: step.timeStamp,
                pressure: step.pointerType === "pen" ? pressure : null,
            };
        };
        const ink = new Ink(STROKES[canvas.style().stroke], pen);
        const line = new InkStroke(
            ink,
            zoom,
            sampleOf(pointOf(event, view), event, event.pressure),
        );
        const strokeOf = (points: readonly number[], isClosed = false) => ({
            id: drawnId,
            ...origin,
            rotation: 0,
            isLocked: false,
            style: canvas.style(),
            label: "",
            form: { kind: "stroke" as const, points, isClosed, pen },
        });
        let { pressure } = event;
        follow(
            event,
            canvas,
            (point, step) => {
                // follow every point the device read since the last event
                for (const each of samplesOf(step)) {
                    const placed = {
                        x: point.x + each.clientX - step.clientX,
                        y: point.y + each.clientY - step.clientY,
                    };
                    ({ pressure } = each);
                    line.move(sampleOf(placed, each, pressure));
                }

                // draw what the pen would leave if it came up now
                canvas.preview([strokeOf(line.triples())]);
            },
            (_isMoved, step) => {
                // follow the pen to where it came up, with the pressure from before
                line.move(sampleOf(pointOf(step, view), step, pressure));

                // close ink that ends near its start
                const points = line.triples();
                const away = Ink.extent(points) * zoom;
                const [startX = 0, startY = 0] = points;
                const [endX = 0, endY = 0] = points.slice(-3);
                const isClosed =
                    pen === "ink" &&
                    away > CLOSE_DISTANCE * 2 &&
                    Math.hypot(endX - startX, endY - startY) * zoom < CLOSE_DISTANCE;
                canvas.create(strokeOf(points, isClosed));
            },
            undefined,
            0,
        );

        // show a dot as the pen goes down
        canvas.preview([strokeOf(line.triples())]);
    }
}

/** Draw a line of the laser pointer behind the pointer. */
function pointFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
): void {
    // start at the press
    const view = event.currentTarget;
    const sampleOf = (at: CanvasPoint, { timeStamp: time }: PointerEvent): InkSample => ({
        ...canvas.toCanvas(at),
        time,
        pressure: null,
    });
    const before = canvas.trail();
    const ink = new Ink(LASER_WIDTH / 2, "ink");
    const line = new InkStroke(ink, canvas.camera().zoom, sampleOf(pointOf(event, view), event));
    const show = (now: number): void => {
        // add the line's points to those of the lines before, without any past its time
        const from = now - LASER_TIME;
        const points = line
            .points(from)
            .map(({ x, y, time }) => ({ x, y, time, isStart: time === event.timeStamp }));
        canvas.point([...before.filter(({ time }) => time >= from), ...points]);
    };
    show(event.timeStamp);

    // follow every point the device read
    follow(
        event,
        canvas,
        (point, step) => {
            for (const each of samplesOf(step)) {
                const x = point.x + each.clientX - step.clientX;
                const y = point.y + each.clientY - step.clientY;
                line.move(sampleOf({ x, y }, each));
            }
            show(step.timeStamp);
        },
        () => undefined,
        undefined,
        0,
    );
}

/** Read an arrow between two ends in the look of new shapes. */
function arrowOf(
    canvas: CanvasState,
    origin: CanvasPoint & { readonly parent: string | null },
    start: CanvasEnd,
    end: CanvasEnd,
    endHead: CanvasHead,
): CanvasDraft {
    return {
        ...origin,
        rotation: 0,
        isLocked: false,
        style: canvas.style(),
        label: "",
        form: { kind: "arrow", start, end, bend: 0, route: "arc", startHead: "none", endHead },
    };
}

/** Pull an arrow from a side of the selected shape, or draw another shape there by a click. */
function growFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
    display: Display,
): void {
    // read the shape and the side
    const view: HTMLElement = event.currentTarget;
    const [id] = canvas.selection();
    const shape = id === undefined ? undefined : canvas.byId().get(id);
    const side = SIDES.find((each) => handle === `grow:${each}`);
    if (shape === undefined || side === undefined) {
        return;
    }

    // bind the arrow to the shape's middle
    const origin = { parent: shape.parent, x: shape.x, y: shape.y };
    const middle = CanvasState.center(canvas.box(shape));
    const start = canvas.endAt(origin, middle, false);
    const arrowId = canvas.options.newId();
    const arrowTo = (screen: CanvasPoint, step: PointerEvent): CanvasDraft => {
        const end = canvas.endAt(origin, canvas.toCanvas(screen), isUnsnapped(step), start);

        return arrowOf(canvas, origin, start, end, "arrow");
    };
    follow(
        event,
        canvas,
        (point, step) => canvas.preview([{ ...arrowTo(point, step), id: arrowId }]),
        (isMoved, step) => {
            if (isMoved) {
                canvas.create({ ...arrowTo(pointOf(step, view), step), id: arrowId });
            } else {
                canvas.grow(shape, side);
            }
        },
        display,
    );
}

/** Move a point of a path or a pull of its curve, which Alt breaks from the pull across. */
function dragNode(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
    { shape, path }: { readonly shape: CanvasShape; readonly path: CanvasPath },
    display: Display,
): void {
    // read the point and the part of it pressed
    const [, place = "", part = ""] = handle.split(":");
    const index = Number(place);
    const side = present(
        (["place", "before", "after"] as const).find((each) => each === part),
        `the part '${part}' of a point`,
    );
    canvas.pickNode(index);

    // follow the pointer in the shape's own coordinates
    const origin = canvas.origin(shape);
    const snap = canvas.snapper(new Set([shape.id]));
    follow(
        event,
        canvas,
        (screen, step) => {
            // snap the point, and leave its pulls free
            const at = canvas.toCanvas(screen);
            const snapped = side === "place" ? snapPoint(canvas, snap, at, step) : at;
            const to = { x: snapped.x - origin.x, y: snapped.y - origin.y };
            canvas.reshape(shape, path.drag(index, side, to, step.altKey));
        },
        (isMoved) => {
            canvas.showGuides([]);
            if (isMoved) {
                canvas.commit();
            }
        },
        display,
    );
}

/** Add a point to a path where a press meets its line, picked for the next drag. */
function addNode(
    canvas: CanvasState,
    { shape, path }: { readonly shape: CanvasShape; readonly path: CanvasPath },
    at: CanvasPoint,
): void {
    // find the nearest place on the line, leaving presses on its fill alone
    const origin = canvas.origin(shape);
    const hit = path.nearest({ x: at.x - origin.x, y: at.y - origin.y });
    if (hit === undefined || hit.distance * canvas.camera().zoom > CLOSE_DISTANCE) {
        return;
    }

    // split the line there
    canvas.reshape(shape, path.split(hit));
    canvas.commit();
    canvas.pickNode(hit.segment + 1);
}

/** Mark the shapes the pointer passes over, a frame by its title, and remove them on release. */
function eraseFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    display: Display,
): void {
    // mark the shape an element draws
    const mark = (target: Element | null): void => {
        // find the shape an element draws
        const drawn = target?.closest("[data-shape]");
        const id = drawn?.getAttribute("data-shape");
        const shape = id === undefined || id === null ? undefined : canvas.byId().get(id);

        // mark it, a frame only by its title
        const isFrameBody =
            shape?.form.kind === "frame" &&
            drawn?.getAttribute("data-slot") !== "canvas-frame-title";
        if (shape !== undefined && !isFrameBody) {
            canvas.erase(shape.id);
        }
    };

    // mark under the press and each move, then remove the marked shapes
    const { ownerDocument } = event.currentTarget;
    mark(event.target instanceof Element ? event.target : null);
    let last: CanvasPoint = { x: event.clientX, y: event.clientY };
    const apart = Math.max(1, ERASE_STEP * canvas.camera().zoom);
    follow(
        event,
        canvas,
        (_point, step) => {
            // read how many places lie on the way from the last event
            const way = { x: step.clientX - last.x, y: step.clientY - last.y };
            const count = Math.max(1, Math.ceil(Math.hypot(way.x, way.y) / apart));

            // mark the shape at each of them
            for (let i = 1; i <= count; i++) {
                const x = last.x + (way.x * i) / count;
                const y = last.y + (way.y * i) / count;
                mark(ownerDocument.elementFromPoint(x, y));
            }
            last = { x: step.clientX, y: step.clientY };
        },
        () => canvas.remove(canvas.erasing()),
        display,
    );
}

/** Scale the selection's movable shapes by a handle of the box around them. */
function scaleSelection(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
    display: Display,
): void {
    // read the shapes, the box around them, and what they snap to
    const selection = canvas.selection();
    const from = canvas.movable(selection);
    const before = canvas.selected(selection);
    if (from.length === 0 || before === undefined) {
        return;
    }
    const side = present(
        HANDLES.find((each) => each === handle),
        `the handle '${handle}'`,
    );
    const snap = canvas.snapper(new Set(selection));

    // scale them as the handle moves, keeping the ratio with Shift
    const offset = canvas.handleOffset(before, handle, pointOf(event, event.currentTarget));
    follow(
        event,
        canvas,
        (point, step) => {
            // keep the handle under the pointer where it was pressed
            const { x, y } = canvas.toCanvas(point);
            const at = snapPoint(canvas, snap, { x: x + offset.x, y: y + offset.y }, step);
            canvas.scale(
                from,
                before,
                side,
                at,
                canvas.isProportional(from, step.shiftKey),
                step.altKey,
            );
        },
        (isMoved) => {
            canvas.showGuides([]);
            if (isMoved) {
                canvas.commit();
            } else {
                canvas.revert();
            }
        },
        display,
    );
}

/** Resize the selected shape by a handle, or move the selected arrow's end. */
function dragHandle(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
    display: Display,
): void {
    // scale a selection of several shapes, a group or a stroke within the box around it
    const selection = canvas.selection();
    const [id, ...rest] = selection;
    const shape = id === undefined ? undefined : canvas.byId().get(id);
    if (shape === undefined || shape.isLocked) {
        return;
    } else if (rest.length > 0 || !(CanvasState.isSized(shape) || shape.form.kind === "arrow")) {
        scaleSelection(event, canvas, handle, display);
        return;
    }
    // bend an arrow by its middle
    if (handle === "bend") {
        const start = canvas.toCanvas(pointOf(event, event.currentTarget));
        follow(
            event,
            canvas,
            (point) => {
                const at = canvas.toCanvas(point);
                canvas.bend(shape, { x: at.x - start.x, y: at.y - start.y });
            },
            (isMoved) => (isMoved ? canvas.commit() : canvas.revert()),
            display,
        );
        return;
    }

    // read the box it had, and what it snaps to
    const before = canvas.box(shape);
    const isEnd = handle === "start" || handle === "end";
    const snap = canvas.snapper(new Set([shape.id]));
    const settle = (point: CanvasPoint, step: PointerEvent): void => {
        const { form } = shape;
        // move an arrow's end, bound to the shape under it
        if (isEnd && form.kind === "arrow") {
            const other = handle === "start" ? form.end : form.start;
            const end = canvas.endAt(shape, point, isUnsnapped(step), other);
            canvas.preview([
                { ...shape, form: handle === "start" ? { ...form, start: end } : { ...form, end } },
            ]);
        }
        // snap the handle of an upright shape, and keep its ratio with Shift
        else if (!isEnd) {
            const side = present(
                HANDLES.find((each) => each === handle),
                `the handle '${handle}'`,
            );
            const at =
                shape.rotation === 0
                    ? snapPoint(canvas, snap, point, step)
                    : CanvasState.rotated(point, CanvasState.center(before), -shape.rotation);
            canvas.resize(shape, side, at, {
                isProportional: canvas.isProportional([shape], step.shiftKey),
                isCentered: step.altKey,
            });
        }
    };
    const offset = canvas.handleOffset(
        before,
        handle,
        pointOf(event, event.currentTarget),
        shape.rotation,
    );
    follow(
        event,
        canvas,
        (point, step) => {
            // keep the handle under the pointer where it was pressed
            const at = canvas.toCanvas(point);
            settle(isEnd ? at : { x: at.x + offset.x, y: at.y + offset.y }, step);
        },
        (isMoved) => {
            canvas.showGuides([]);
            if (isMoved) {
                canvas.commit();
            } else {
                canvas.revert();
            }
        },
        display,
    );
}

/** Crop a picture by a handle, or move it within its box, until the person finishes. */
function cropFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    picture: CanvasPicture,
    handle: string | null | undefined,
    start: CanvasPoint,
    display: Display,
): void {
    // move the side under the pointer where it was pressed, else the picture
    const side = HANDLES.find((each) => each === handle);
    const { box } = picture;
    const offset =
        side === undefined
            ? { x: 0, y: 0 }
            : canvas.handleOffset(
                  box,
                  side,
                  pointOf(event, event.currentTarget),
                  picture.shape.rotation,
              );
    follow(
        event,
        canvas,
        (point) => {
            const at = canvas.toCanvas(point);
            if (side === undefined) {
                canvas.slide(picture, { x: at.x - start.x, y: at.y - start.y });
            } else {
                canvas.crop(picture, side, { x: at.x + offset.x, y: at.y + offset.y });
            }
        },
        () => {},
        display,
    );
}

/** Turn the selection around its middle, in steps with Shift. */
function rotateFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    start: CanvasPoint,
    display: Display,
): void {
    // read the shapes to turn, and the angle of the press from their middle
    const selection = canvas.selection();
    const rotated = canvas.movable(selection).filter((shape) => CanvasState.isRotatable(shape));
    const box = canvas.selected(selection);
    if (box === undefined || rotated.length === 0) {
        return;
    }
    const middle = CanvasState.center(box);
    const first = Math.atan2(start.y - middle.y, start.x - middle.x);
    const [lone] = rotated;
    const base = rotated.length === 1 && lone !== undefined ? lone.rotation : 0;

    // turn by the angle swept, a lone shape to whole steps with Shift
    follow(
        event,
        canvas,
        (screen, step) => {
            // read the angle from the press, then turn
            const point = canvas.toCanvas(screen);
            const swept = Math.atan2(point.y - middle.y, point.x - middle.x) - first;
            const angle = step.shiftKey ? CanvasState.stepped(base + swept) - base : swept;
            canvas.rotate(rotated, middle, angle);
        },
        (isMoved) => (isMoved ? canvas.commit() : canvas.revert()),
        display,
    );
}

// ================================================================================
// Drawing
// ================================================================================

/** Decide whether a target edits text of its own: an input, a text area or editable content. */
function isEditable(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
    );
}

/** Decide whether a gesture leaves snapping off: while Mod is held, as common drawing tools do. */
function isUnsnapped(event: PointerEvent): boolean {
    return event.metaKey || event.ctrlKey;
}

/** Snap a canvas point by a gesture's snapper, showing the lines it meets. */
function snapPoint(
    canvas: CanvasState,
    snap: (box: CanvasBox) => CanvasSnap,
    point: CanvasPoint,
    step: PointerEvent,
): CanvasPoint {
    // leave the point where it is while Mod is held
    if (isUnsnapped(step)) {
        canvas.showGuides([]);
        return point;
    }

    // snap it as a box without size
    const snapped = snap({ ...point, width: 0, height: 0 });
    canvas.showGuides(snapped.guides);

    return { x: point.x + snapped.by.x, y: point.y + snapped.by.y };
}

/** Read a pointer's point in an element's box. */
function pointOf(event: MouseEvent, element: HTMLElement): CanvasPoint {
    const box = element.getBoundingClientRect();

    return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/** Read each point the device read since the last event, the event's own without others. */
function samplesOf(event: PointerEvent): readonly PointerEvent[] {
    const samples = "getCoalescedEvents" in event ? event.getCoalescedEvents() : [];

    return samples.length === 0 ? [event] : samples;
}

/** Read the cursor of a tool. */
function cursorOf(tool: CanvasTool): string {
    return tool === "hand" ? "grab" : tool === "select" ? "default" : "crosshair";
}

/** Pick one of some options by a toggle group's value. */
function pickFrom<Value extends string>(
    value: string,
    options: readonly Value[],
    pick: (value: Value) => void,
): void {
    const picked = options.find((option) => option === value);
    if (picked !== undefined) {
        pick(picked);
    }
}

/** Read the paint of a shape's edge and fill. */
function paintOf(look: CanvasStyle, isFillable: boolean): style.Styles {
    // read the edge and the fill from their swatches
    const { mark } = swatches[look.color];
    const { tint, solid } = swatches[look.background];
    const width = STROKES[look.stroke];
    const fills = { none: "none", semi: tint, solid };
    const fill = isFillable ? fills[look.fill] : "none";
    const dashes = DASHES[look.dash].map((share) => String(share * width)).join(" ") || "none";

    return styles.paint(fill, mark, width, dashes);
}

/** Read the size, face and side of a style's text. */
function textOf(look: CanvasStyle): style.Styles {
    return styles.textAt(
        `${String(TEXT_SIZES[look.text])}px`,
        TEXT_LINE,
        FACES[look.font],
        look.align,
    );
}

/** List the knobs of a selected arrow by its screen length: its ends, and a long curve's middle. */
function knobsOf(arrow: CanvasShape, length: number): readonly ("start" | "bend" | "end")[] {
    const isCurve = arrow.form.kind === "arrow" && arrow.form.route === "arc";

    return isCurve && length >= BEND_LENGTH ? ["start", "bend", "end"] : ["start", "end"];
}

/** List the handles of a selection: a text's sides, a picture's corners, else all of both. */
function handlesOf(shape: CanvasShape | undefined, isPicture: boolean): readonly CanvasHandle[] {
    return shape?.form.kind === "text"
        ? ["left", "right"]
        : shape !== undefined && isPicture
          ? CORNERS
          : HANDLES;
}

/** Widen a box on screen to the room its handles need, around its middle. */
function frameOf(box: CanvasBox): CanvasBox {
    const [width, height] = [Math.max(box.width, HANDLE_ROOM), Math.max(box.height, HANDLE_ROOM)];

    return {
        x: box.x - (width - box.width) / 2,
        y: box.y - (height - box.height) / 2,
        width,
        height,
    };
}

/** Decide whether a shape is a stroke of the highlighter. */
function isHighlight(shape: CanvasShape): boolean {
    return shape.form.kind === "stroke" && shape.form.pen === "highlighter";
}

/** Read the paint of a closed stroke's fill, without an edge. */
function fillOf(look: CanvasStyle): style.Styles {
    const { tint, solid } = swatches[look.background];

    return [
        styles.paint(look.fill === "solid" ? solid : tint, "none", 0, "none"),
        styles.pressable,
    ];
}

/** Read the look of a stroke's pen in its swatch on a layer: filled, without a line. */
function inkOf(shape: CanvasShape, layer: InkLayer): style.Styles {
    // fill ink in the swatch's mark, and a highlight strong beneath the shapes and faint over them
    const { solid, mark } = swatches[shape.style.color];
    const share = layer === "under" ? HIGHLIGHT_UNDER : HIGHLIGHT_OVER;
    const fill = isHighlight(shape)
        ? `color-mix(in oklab, ${solid} ${String(share)}%, transparent)`
        : mark;

    return styles.paint(fill, "none", 0, "none");
}

/** Read the look of a fill's preview in a style's swatch. */
function previewOf(fill: CanvasStyle["fill"], look: CanvasStyle): style.Styles {
    // fill the square as the fill draws, in the edge's color
    const { mark } = swatches[look.color];
    const { tint, solid } = swatches[look.background];
    const fills = { none: "transparent", semi: tint, solid };

    return [styles.fillAt(fills[fill]), styles.edgeAt(mark)];
}

/** Read the paint of an arrow's heads, filled for triangles and dots. */
function headPaint(look: CanvasStyle, isFilled: boolean): style.Styles {
    const { mark } = swatches[look.color];

    return styles.paint(isFilled ? mark : "none", mark, STROKES[look.stroke], "none");
}

/** Read the left of a handle on the selection's box. */
function handleLeft(handle: CanvasHandle): string {
    return handle.endsWith("left") ? "0%" : handle.endsWith("right") ? "100%" : "50%";
}

/** Read the top of a handle on the selection's box. */
function handleTop(handle: CanvasHandle): string {
    return handle.startsWith("top") ? "0%" : handle.startsWith("bottom") ? "100%" : "50%";
}

/** Read the cursor of a handle. */
function handleCursor(handle: CanvasHandle): string {
    const cursors: Record<CanvasHandle, string> = {
        top: "ns-resize",
        bottom: "ns-resize",
        left: "ew-resize",
        right: "ew-resize",
        "top-left": "nwse-resize",
        "bottom-right": "nwse-resize",
        "top-right": "nesw-resize",
        "bottom-left": "nesw-resize",
    };

    return cursors[handle];
}

/** Save the shapes an export takes as a file. */
async function exportCanvas(
    canvas: CanvasState,
    format: "json" | "png" | "svg",
    view: HTMLElement,
    dialog: FileDialog,
    environment: Environment,
): Promise<void> {
    // write the shapes
    const { name } = canvas.options;
    if (format === "json") {
        const json = new Blob([canvas.exported()], { type: "application/json" });
        dialog.save(json, `${name}.json`);
    }
    // draw them as vectors
    else if (format === "svg") {
        const shapes = canvas.exportable();
        const images = await imagesOf(canvas, shapes, environment.network);
        const svg = new CanvasSvg(canvas, view, images).write(shapes);
        dialog.save(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`);
    }
    // paint them
    else {
        dialog.save(await pictureOf(canvas, view, environment), `${name}.png`);
    }
}

/** Read the bytes of the pictures some shapes embed, as data addresses by shape. */
async function imagesOf(
    canvas: CanvasState,
    shapes: readonly CanvasShape[],
    network: Network,
): Promise<ReadonlyMap<string, string>> {
    const images = shapes.flatMap(({ id }) => {
        const picture = canvas.options.images?.get(id);

        return picture === undefined
            ? []
            : [Drawing.data(picture.source, network).then((data) => [id, data] as const)];
    });

    return new Map(await Promise.all(images));
}

/** Paint the shapes an export takes as a PNG, with a margin around them. */
async function pictureOf(
    canvas: CanvasState,
    view: HTMLElement,
    environment: Environment,
): Promise<Blob> {
    // read the box around them
    const shapes = canvas.exportable();
    if (shapes.length === 0) {
        throw new TypeError("cannot draw a picture of a canvas without shapes");
    }
    const box = CanvasState.union(shapes.map((shape) => canvas.bounds(shape)));
    const extent = {
        width: Math.ceil(box.width + PICTURE_MARGIN * 2),
        height: Math.ceil(box.height + PICTURE_MARGIN * 2),
    };
    const kept = new Set(shapes.map((shape) => shape.id));
    const isWhole = shapes.length === canvas.shapes().length;

    // draw a copy with those shapes alone, at their own size
    const adapt = (copy: HTMLElement): void => {
        // move the backdrop with the shapes, left out of a selection's picture
        if (isWhole && canvas.options.backdrop !== undefined) {
            copy.style.backgroundSize = `${String(GRID)}px ${String(GRID)}px`;
            copy.style.backgroundPosition = `${String(PICTURE_MARGIN - box.x)}px ${String(PICTURE_MARGIN - box.y)}px`;
        } else {
            copy.style.background = "none";
        }

        // leave out the overlays and the other shapes
        for (const overlay of copy.querySelectorAll(OVERLAYS)) {
            overlay.remove();
        }
        for (const drawn of copy.querySelectorAll("[data-shape], [data-stroke]")) {
            const id = drawn.getAttribute("data-shape") ?? drawn.getAttribute("data-stroke");
            if (id !== null && !kept.has(id)) {
                (drawn.closest("svg") ?? drawn).remove();
            }
        }

        // move the shapes to the picture's corner
        const world = copy.querySelector<HTMLElement>("[data-slot=canvas-world]");
        const [x, y] = [PICTURE_MARGIN - box.x, PICTURE_MARGIN - box.y];
        world?.style.setProperty("transform", `translate(${String(x)}px, ${String(y)}px)`);
    };

    // draw it once the pictures far from the view have loaded too
    return await canvas.whole(async () => {
        if (!(await Drawing.isPainted(view, environment.clock))) {
            throw new Error("cannot draw a picture of the canvas: a part of it did not load");
        }

        return await Drawing.png(view, Drawing.schemeOf(view), environment.network, adapt, extent);
    });
}

/** Report whether a file is JSON. */
function isJson(file: File): boolean {
    return file.type === "application/json" || file.name.endsWith(".json");
}

/** Embed pasted files in the middle of the view, else draw pasted shapes or text. */
function pasteInto(
    canvas: CanvasState,
    transfer: Pick<DataTransfer, "getData">,
    files: readonly File[],
    onFiles: CanvasViewportProperties["onFiles"],
): boolean {
    // embed the files where the owner takes them
    if (files.length > 0 && onFiles !== undefined && canvas.isEditable()) {
        embedInto(canvas, files, onFiles);

        return true;
    }

    return canvas.paste(transfer);
}

/** Embed files in the middle of the view. */
function embedInto(
    canvas: CanvasState,
    files: readonly File[],
    onFiles: NonNullable<CanvasViewportProperties["onFiles"]>,
): void {
    const view = canvas.view();
    const at = canvas.toCanvas({ x: view.width / 2, y: view.height / 2 });
    onFiles(files, (embeds) => canvas.embed(embeds, at));
}

/** Copy the selected shapes to the clipboard, without a copy event. */
async function copyFrom(canvas: CanvasState): Promise<void> {
    const texts: Record<string, string> = {};
    canvas.copy({ setData: (type, content) => (texts[type] = content) });
    await writeClipboard([new ClipboardItem(texts)]);
}

/** Read clipboard items as a paste event has them: text by its type, and images as files. */
async function transferOf(items: readonly ClipboardItem[]): Promise<{
    readonly transfer: Pick<DataTransfer, "getData">;
    readonly files: readonly File[];
}> {
    // read each type of each item
    const texts = new Map<string, string>();
    const files: File[] = [];
    for (const item of items) {
        for (const type of item.types) {
            const content = await item.getType(type);
            if (type.startsWith("image/")) {
                files.push(new File([content], `image.${type.slice("image/".length)}`, { type }));
            } else {
                texts.set(type, await content.text());
            }
        }
    }

    return { transfer: { getData: (type) => texts.get(type) ?? "" }, files };
}

/** Import canvas JSON files and embed the others. */
async function importFiles(
    canvas: CanvasState,
    files: readonly File[],
    onFiles: CanvasViewportProperties["onFiles"],
): Promise<void> {
    // draw each canvas's JSON
    const json = files.filter((file) => isJson(file));
    const others = files.filter((file) => !isJson(file));
    for (const file of json) {
        canvas.import(await file.text());
    }

    // embed the others in the middle of the view
    if (others.length > 0 && onFiles !== undefined) {
        embedInto(canvas, others, onFiles);
    }
}
