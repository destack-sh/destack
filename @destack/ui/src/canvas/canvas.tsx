import { t } from "@destack/locale";
import * as style from "@destack/style";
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
import { exportShapes, importShapes, pointer, TOOLS, useTool } from "./action.ts";
import { Ink } from "./ink.ts";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    For,
    Loading,
    type JSX,
    Match,
    omit,
    onSettled,
    Show,
    Switch,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
    useObjectAppearance,
    usePresences,
} from "@destack/view";
import { Preview } from "@destack/view/media";
import { FileDialog } from "@destack/view/primitives/dialog";
import type { Network } from "@destack/environment";
import { Place } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { ObjectTitle } from "../avatar/index.ts";
import { SwatchName, SWATCHES } from "@destack/style";
import { present } from "@destack/schema";
import { resetZoom, zoomIn, zoomOut, zoomToFit, zoomToSelection } from "../action/action.ts";
import { Button } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuAction } from "../action/index.ts";
import { Icon } from "../icon/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import {
    type CanvasBox,
    type CanvasEmbed,
    CANVAS_TOOLS,
    CanvasContext,
    CanvasState,
    type CanvasHandle,
    type CanvasHead,
    type CanvasOptions,
    type CanvasOutline,
    type CanvasPen,
    type CanvasPoint,
    type CanvasShape,
    type CanvasSnap,
    type CanvasStyle,
    type CanvasTool,
    useCanvas,
} from "./state.ts";
import { FILES_TYPE } from "../drag/item.ts";
import { surface } from "@destack/theme/surface";
import { surfaces } from "@destack/theme/surface.stylex";

/** The canvas pixels between the dots of the grid. */
const GRID = 24;

/** The canvas pixels of each edge thickness. */
const STROKES = { small: 1.5, medium: 2.5, large: 4 } as const;

/** A label's text in canvas pixels: the body's 16, one size down, two up, each about half again. */
const TEXT_SIZES = { small: 12, medium: 16, large: 24, huge: 36 } as const;

/** The line height of labels, a ratio of their text size that reads well in short lines. */
const LINE_HEIGHT = 1.4;

/** The percent of its swatch's fill a highlight shows beneath every shape, to read as a marker. */
const HIGHLIGHT_UNDER = 80;

/** The percent of its swatch's fill a highlight shows in its own place, faint over text. */
const HIGHLIGHT_OVER = 30;

/** The widths where the centred 360 pixel toolbar covers the 132 pixel zoom, with 16 pixel gaps. */
const NARROW_QUERY = "@container canvas (max-width: 42rem)";

/** The layer a stroke draws on: beneath every shape, or in its own place. */
type InkLayer = "under" | "over";

/** The most screen pixels a kept stroke strays from the drawn one, half a pixel showing none. */
const SIMPLIFY_DISTANCE = 0.5;

/** The canvas pixels of an arrow's head along its line. */
const HEAD = 12;

/** The screen pixels a press moves before it drags, a hand's tremor. */
const DRAG_DISTANCE = 3;

/** The screen pixels the rotate handle stands above the selection, clear of its top handles. */
const ROTATE_OFFSET = 24;

/** The bumps around a cloud's outline. */
const CLOUD_BUMPS = 10;

/** The screen pixels a side of the selection needs for its handles: three knobs of 10 px. */
const HANDLE_ROOM = 30;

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

/** The names of the fills. */
const FILLS = {
    none: t.context("option")`None`,
    semi: t.context("option")`Semi`,
    solid: t.context("option")`Solid`,
} as const;

/** The file types an import takes. */
const IMPORT_TYPES = "application/json,.json,image/*";

/** The overlays a canvas's picture leaves out. */
const OVERLAYS = "[data-slot=canvas-selection], [data-slot=canvas-presence]";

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
    grid: (size: string, x: string, y: string) => ({
        backgroundImage: `radial-gradient(circle, ${color.border} 1px, transparent 1.2px)`,
        backgroundSize: `${size} ${size}`,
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
        overflowWrap: "anywhere",
        whiteSpace: "pre-wrap",
        fontFamily: font.text,
        lineHeight: LINE_HEIGHT,
    },
    labelAt: (ink: string) => ({ color: ink }),
    textAt: (size: string) => ({ fontSize: size }),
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
    embed: {
        overflow: "hidden",
        borderRadius: radius[4],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        boxShadow: shadow.cast,
    },
    editor: {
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
        lineHeight: LINE_HEIGHT,
        pointerEvents: "auto",
    }),
    overlay: {
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
    },
    // glide another person's pointer to where it rests
    pointerAt: (left: string, top: string) => ({
        position: "absolute",
        insetBlockStart: 0,
        insetInlineStart: 0,
        display: "flex",
        alignItems: "flex-start",
        transform: `translate(${left}, ${top})`,
        transitionProperty: "transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: "linear",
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
        left: "50%",
        top: -ROTATE_OFFSET,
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
    // centre the toolbar, else end it where the centre would cover the zoom
    bottom: {
        insetBlockEnd: space[4],
        insetInlineStart: { default: "50%", [NARROW_QUERY]: "auto" },
        insetInlineEnd: { default: "auto", [NARROW_QUERY]: space[4] },
        transform: { default: "translateX(-50%)", [NARROW_QUERY]: "none" },
    },
    corner: {
        insetBlockEnd: space[4],
        insetInlineStart: space[4],
    },
    // sit at the top start corner
    start: {
        insetBlockStart: space[4],
        insetInlineStart: space[4],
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
        cursor: "pointer",
    }),
    // draw a fill's preview as a small rounded square
    preview: {
        inlineSize: 14,
        blockSize: 14,
        borderRadius: 3,
        borderWidth: 1.5,
        borderStyle: "solid",
    },
    percent: {
        minInlineSize: 52,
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
    const canvas = new CanvasState(properties);
    const rest = omit(properties, "shapes", "name", "newId", "onShapesChange", "onShapeSelect");

    return (
        <CanvasContext value={canvas}>
            {renderElement("div", "canvas", rest, [surface.page, styles.canvas], {
                role: "application" as const,
                ref: canvas.handleActions(),
            })}
        </CanvasContext>
    );
}

/** The properties of a canvas's viewport. */
export interface CanvasViewportProperties extends CanvasElementProperties {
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
    let isSpaceHeld = false;

    // follow where the pointer rests on the canvas, which its places give
    const actions = useActions();
    const [hovered, setHovered] = createSignal<CanvasPoint | null>(null, { ownedWrite: true });

    // fit the shapes once the view has a size and the shapes have arrived
    createEffect(
        () => [canvas.view().width, canvas.children().get(null)?.length ?? 0],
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
            const at = canvas.toCanvas(pointOf(event, view));
            setHovered({ x: Math.round(at.x), y: Math.round(at.y) });
        };
        view.addEventListener("pointermove", hover, { passive: true, signal: listening.signal });
        view.addEventListener("pointerleave", () => setHovered(null), {
            passive: true,
            signal: listening.signal,
        });
        const unplace = actions.place(() => {
            const at = hovered();

            return at === null ? new Place() : new Place().with(pointer, at);
        }, view);

        // pan by the wheel, and zoom by it with Control or a pinch
        view.addEventListener(
            "wheel",
            (event) => {
                event.preventDefault();
                if (event.ctrlKey || event.metaKey) {
                    canvas.wheel(event.deltaY, pointOf(event, view));
                } else {
                    canvas.pan({ x: -event.deltaX, y: -event.deltaY });
                }
            },
            { passive: false, signal: listening.signal },
        );

        // handle export and import
        const dialog = new FileDialog(view.ownerDocument, environment.clock);
        const unexport = actions.handle(exportShapes, {
            run: ({ values }) =>
                exportCanvas(canvas, values.format, view, dialog, environment.network),
        });
        const unimport = actions.handle(importShapes, {
            isEnabled: () => canvas.isEditable(),
            run: async () => {
                const files = await dialog.open({ accept: IMPORT_TYPES, isMultiple: true });
                await importFiles(canvas, files, properties.onFiles);
            },
        });

        return () => {
            // stop following the view
            resizes.disconnect();
            listening.abort();
            unplace();
            unexport();
            unimport();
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
        event.currentTarget.focus();

        // find the shape a secondary press is on
        const id = event.button === 2 ? shapeOf(target) : undefined;

        // pan by the middle button, Space or the hand
        if (event.button === 1 || isSpaceHeld || canvas.tool() === "hand") {
            panFrom(event, canvas);
        }
        // do what the tool does with the main button
        else if (event.button === 0) {
            pressWith(event, canvas);
        }
        // select a shape outside the selection with the secondary button, which its menu acts on
        else if (event.button === 2 && id !== undefined && !canvas.selection().includes(id)) {
            canvas.select([id]);
        }
    };

    // edit a shape's text, or write a new text where there is none
    const doubleClick = (event: MouseEvent & { readonly currentTarget: HTMLElement }): void => {
        const id = shapeOf(event.target);
        const shape = id === undefined ? undefined : canvas.byId().get(id);
        if (shape !== undefined) {
            const isWritten = !["stroke", "group", "embed"].includes(shape.form.kind);
            if (isWritten) {
                canvas.edit(shape.id);
            }
        } else if (canvas.tool() === "select") {
            const point = canvas.toCanvas(pointOf(event, event.currentTarget));
            canvas.create(canvas.draft("text", point));
        }
    };

    // pan while Space is down, the canvas actions taking the other keys
    const keyDown = (event: KeyboardEvent): void => {
        if (event.key === " " && !(event.target instanceof HTMLTextAreaElement)) {
            isSpaceHeld = true;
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
        // embed pasted files in the middle of the view
        const files = [...event.clipboardData.files];
        const { onFiles } = properties;
        if (files.length > 0 && onFiles !== undefined && canvas.isEditable()) {
            event.preventDefault();
            const view = canvas.view();
            const at = canvas.toCanvas({ x: view.width / 2, y: view.height / 2 });
            onFiles(files, (embeds) => canvas.embed(embeds, at));
        }
        // paste copied shapes or text
        else if (canvas.paste(event.clipboardData)) {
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

    // show the grid where the camera stands while editable, and the tool's cursor
    const placed = () => {
        const { x, y, zoom } = canvas.camera();
        const size = `${String(GRID * zoom)}px`;

        return [
            styles.viewport,
            canvas.isEditable() && styles.grid(size, `${String(x)}px`, `${String(y)}px`),
            styles.pointer(cursorOf(canvas.tool())),
        ];
    };

    return renderElement("div", "canvas-viewport", omit(properties, "onFiles"), placed, {
        // take the focus so tool keys work
        ref: [(created: HTMLElement) => (element = created), autofocus()],
        autofocus: true,
        tabindex: 0,
        get "aria-label"() {
            return locale().render(t.context("label")`Canvas`);
        },
        onPointerDown: press,
        onDblClick: doubleClick,
        onCopy: copy,
        onCut: copy,
        onPaste: paste,
        onDragOver: dragOver,
        onDrop: drop,
        onKeyDown: keyDown,
        onKeyUp: (event: KeyboardEvent) => {
            if (event.key === " ") {
                isSpaceHeld = false;
            }
        },
    });
}

/** The properties of the people on a canvas. */
export interface CanvasPresenceProperties {
    /** The object the canvas shows, such as a board. */
    readonly reference: ObjectReference;
}

/** Render the pointers of the other people on a canvas's object, each named in their hue. */
export function CanvasPresence(properties: CanvasPresenceProperties): JSX.Element {
    return (
        <div data-slot="canvas-presence" {...style.attrs(styles.overlay)}>
            <Loading>
                <CanvasPointers reference={properties.reference} />
            </Loading>
        </div>
    );
}

/** Render the pointers once the presences on the object load. */
function CanvasPointers(properties: CanvasPresenceProperties): JSX.Element {
    // read the people whose pointers rest on the canvas
    const canvas = useCanvas();
    const people = usePresences(() => properties.reference);

    return (
        <For each={people()} keyed={(person) => person.principal.id}>
            {(person) => {
                // read the person's color, which their pointer and frames show in
                const appearance = useObjectAppearance(() => person().principal);
                const own = () => {
                    const shown = appearance()?.color;

                    return shown === undefined ? undefined : swatches[shown];
                };

                // place the pointer, and frame the shapes the person selects
                const at = () => pointer.read([person().place]);
                const boxes = () =>
                    Place.selection([person().place]).flatMap((reference) => {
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

                                {/* Pointer */}
                                <Show when={at()}>
                                    {(point) => {
                                        const screen = () =>
                                            canvas.toScreen({ ...point(), width: 0, height: 0 });

                                        return (
                                            <div
                                                data-slot="canvas-pointer"
                                                {...style.attrs(
                                                    styles.pointerAt(
                                                        `${String(screen().x)}px`,
                                                        `${String(screen().y)}px`,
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
                                                    <ObjectTitle reference={person().principal} />
                                                </span>
                                            </div>
                                        );
                                    }}
                                </Show>
                            </>
                        )}
                    </Show>
                );
            }}
        </For>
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
    const ordered = createMemo(() => {
        const children = canvas.children();
        const walk = (parent: string | null): CanvasShape[] =>
            (children.get(parent) ?? []).flatMap((shape) => [shape, ...walk(shape.id)]);

        return walk(null);
    });
    const transform = () => {
        const { x, y, zoom } = canvas.camera();

        return `translate(${String(x)}px, ${String(y)}px) scale(${String(zoom)})`;
    };

    return (
        <div {...style.attrs(styles.world(transform()))}>
            {/* Highlights beneath every shape */}
            <For each={ordered()} keyed={(shape) => shape.id}>
                {(shape) => (
                    <Show when={isHighlight(shape())}>
                        <StrokeView shape={shape()} layer="under" />
                    </Show>
                )}
            </For>

            {/* Each shape by its id, kept while it moves or restyles */}
            <For each={ordered()} keyed={(shape) => shape.id}>
                {(shape) => <ShapeView shape={shape()} embed={properties.children} />}
            </For>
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
        const { fill } = properties.shape.style;

        return kind() === "box" && fill === "solid" ? colors().label : colors().tintText;
    };
    const look = () => {
        const kindOf = kind();
        if (kindOf === "note") {
            return [styles.note, styles.fillAt(colors().tint)];
        }

        return kindOf === "frame"
            ? [surface.card, styles.frame]
            : kindOf === "embed"
              ? [surface.card, styles.embed]
              : null;
    };

    return (
        <div
            data-shape={properties.shape.id}
            {...style.attrs(
                placed(),
                look(),
                properties.canvas.erasing().includes(properties.shape.id) && styles.erasing,
            )}
        >
            {/* Outline */}
            <Show
                when={
                    properties.shape.form.kind === "box" ? properties.shape.form.outline : undefined
                }
            >
                {(outline) => <Outline outline={outline()} box={box()} shape={properties.shape} />}
            </Show>

            {/* Frame title */}
            <Show when={kind() === "frame"}>
                <div
                    data-shape={properties.shape.id}
                    data-slot="canvas-frame-title"
                    {...style.attrs(text.sm, styles.frameTitle)}
                >
                    {properties.shape.label === ""
                        ? locale().render(t.context("title")`Frame`)
                        : properties.shape.label}
                </div>
            </Show>

            {/* Embedded content */}
            {kind() === "embed" && properties.embed !== undefined
                ? properties.embed(() => properties.shape)
                : undefined}

            {/* Label, or its editor */}
            <Show when={kind() !== "frame" && kind() !== "embed"}>
                <div
                    {...style.attrs(
                        styles.label,
                        kind() === "note" && styles.noteLabel,
                        kind() === "text" && styles.textLabel,
                        styles.labelAt(kind() === "text" ? colors().text : ink()),
                        styles.textAt(textOf(properties.shape.style)),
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

/** Edit a shape's text in place, settling it when the editor loses focus. */
function LabelEditor(properties: {
    readonly shape: CanvasShape;
    readonly canvas: CanvasState;
}): JSX.Element {
    // grow a note or box to its text, from the height it had when the edit began
    const base = untrack(() => properties.shape);
    const grown = (area: HTMLTextAreaElement): CanvasShape => {
        // add the label's padding above and below to the text's own height
        const label = present(area.parentElement, "a label editor's label");
        const padding = getComputedStyle(label);
        const inset = parseFloat(padding.paddingBlockStart) + parseFloat(padding.paddingBlockEnd);

        return CanvasState.grow({ ...base, label: area.value }, area.scrollHeight + inset);
    };

    // end the edit with the text and its height
    const settle = (area: HTMLTextAreaElement): void => {
        // stop editing with the grown shape
        const { canvas } = properties;
        const shape = grown(area);
        canvas.edit(undefined);

        // change the shape when its text or height differ
        if (JSON.stringify(shape) !== JSON.stringify(base)) {
            canvas.change(shape);
        }
        // drop the preview otherwise
        else {
            canvas.revert();
        }
    };

    return (
        <textarea
            {...style.attrs(styles.editor)}
            rows={1}
            value={untrack(() => properties.shape.label)}
            ref={(created: HTMLTextAreaElement) => queueMicrotask(() => created.focus())}
            onInput={(event) => properties.canvas.preview([grown(event.currentTarget)])}
            onBlur={(event) => settle(event.currentTarget)}
            onKeyDown={(event) => {
                if (
                    event.key === "Escape" ||
                    (event.key === "Enter" && (event.metaKey || event.ctrlKey))
                ) {
                    // settle the text and give the keys back to the canvas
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
function Outline(properties: {
    readonly outline: CanvasOutline;
    readonly box: CanvasBox;
    readonly shape: CanvasShape;
}): JSX.Element {
    const paint = () => paintOf(properties.shape.style, true);
    const path = () => outlinePath(properties.outline, properties.box);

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
    const curve = () => {
        const { start, middle, end } = line();
        const pull = {
            x: 2 * middle.x - (start.x + end.x) / 2,
            y: 2 * middle.y - (start.y + end.y) / 2,
        };

        return { start, pull, end, middle };
    };
    const path = () => {
        // run an elbow through its corners, else one curve through the pull
        const { corners } = line();
        const { start, pull, end } = curve();
        if (corners.length > 0) {
            return `M ${pathPoint(start.x, start.y)} ${corners.map((corner) => `L ${pathPoint(corner.x, corner.y)}`).join(" ")} L ${pathPoint(end.x, end.y)}`;
        }

        return `M ${pathPoint(start.x, start.y)} Q ${pathPoint(pull.x, pull.y)} ${pathPoint(end.x, end.y)}`;
    };
    const heads = () => {
        // draw a head at each end that has one, aimed along the run it ends
        const { form } = properties.shape;
        if (form.kind !== "arrow") {
            return "";
        }
        const { start, pull, end } = curve();
        const { corners } = line();
        const first = corners[0] ?? pull;
        const last = corners.at(-1) ?? pull;

        return [headPath(form.startHead, start, first), headPath(form.endHead, end, last)].join(
            " ",
        );
    };
    const isFilled = () => {
        const { form } = properties.shape;

        return form.kind === "arrow" && (form.endHead === "triangle" || form.endHead === "dot");
    };

    return (
        <>
            <svg
                {...style.attrs(
                    styles.line,
                    canvas.erasing().includes(properties.shape.id) && styles.erasing,
                )}
                aria-hidden="true"
            >
                <path d={path()} {...style.attrs(paintOf(properties.shape.style, false))} />
                <path d={heads()} {...style.attrs(headPaint(properties.shape.style, isFilled()))} />
                <path data-shape={properties.shape.id} d={path()} {...style.attrs(styles.hit)} />
            </svg>
            <Show when={properties.shape.label !== "" || canvas.editing() === properties.shape.id}>
                <div
                    data-shape={properties.shape.id}
                    {...style.attrs(
                        styles.arrowLabel(
                            `${String(curve().middle.x)}px`,
                            `${String(curve().middle.y)}px`,
                        ),
                        styles.labelAt(swatches[properties.shape.style.color].text),
                        styles.textAt(textOf(properties.shape.style)),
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
    const canvas = useCanvas();
    const path = () => {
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
    };

    return (
        <svg
            {...style.attrs(
                styles.line,
                canvas.erasing().includes(properties.shape.id) && styles.erasing,
            )}
            aria-hidden="true"
        >
            <path d={path()} {...style.attrs(inkOf(properties.shape, properties.layer))} />
            <Show when={properties.layer === "over"}>
                <path data-shape={properties.shape.id} d={path()} {...style.attrs(styles.hit)} />
            </Show>
        </svg>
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
    const isArrow = () => single()?.form.kind === "arrow";
    const isResizable = () => canvas.movable(canvas.selection()).length > 0;
    const box = createMemo(
        () => {
            // frame a lone turned shape in its own box, turned with it, else the box around all
            const lone = single();
            const selected =
                lone === undefined ? canvas.selected(canvas.selection()) : canvas.box(lone);

            return selected === undefined ? undefined : canvas.toScreen(selected);
        },
        { equals: (one, other) => CanvasState.isSame(one, other) },
    );
    const turn = () => `rotate(${String(single()?.rotation ?? 0)}rad)`;
    const isRotatable = () => {
        // turn a selection of shapes drawn in boxes of their own
        const selected = canvas.selection().map((id) => canvas.byId().get(id));

        return (
            selected.length > 0 &&
            selected.every((shape) => shape !== undefined && CanvasState.isRotatable(shape))
        );
    };

    return (
        <div data-slot="canvas-selection" {...style.attrs(styles.overlay)}>
            {/* Selection box */}
            <Show when={!isArrow() && canvas.editing() === undefined ? box() : undefined}>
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
                        <Show when={isRotatable()}>
                            <div
                                data-handle="rotate"
                                {...style.attrs(styles.rotateHandle, styles.knob, styles.round)}
                            />
                        </Show>
                        <Show when={isResizable()}>
                            <For each={handlesOf(at(), single())}>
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
            </Show>

            {/* Arrow ends */}
            <Show when={isArrow() ? single() : undefined}>
                {(arrow) => (
                    <For each={["start", "end"] as const}>
                        {(end) => {
                            const at = () => {
                                // place the knob on the arrow's end, on screen
                                const line = canvas.arrow(arrow());
                                const point = line[end];
                                const { zoom, x, y } = canvas.camera();

                                return { x: point.x * zoom + x, y: point.y * zoom + y };
                            };

                            return (
                                <div
                                    data-handle={end}
                                    {...style.attrs(
                                        styles.handle(pixels(at().x), pixels(at().y), "crosshair"),
                                        styles.knob,
                                        styles.round,
                                    )}
                                />
                            );
                        }}
                    </For>
                )}
            </Show>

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

/** Render the tools a person picks from, each with its key. */
export function CanvasToolbar(properties: CanvasElementProperties): JSX.Element {
    // pick a tool through its action, from the toolbar
    const canvas = useCanvas();
    const locale = useLocale();
    const actions = useActions();
    let element: HTMLElement | undefined;

    return renderElement(
        "div",
        "canvas-toolbar",
        properties,
        [[surface.popover, styles.dock], styles.bottom],
        {
            ref: (created: HTMLElement) => (element = created),
            role: "toolbar" as const,
            get "aria-label"() {
                return locale().render(t.context("label")`Tools`);
            },
            get children() {
                return (
                    <ToggleGroup
                        value={canvas.tool()}
                        disallowEmptySelection
                        onValueChange={(value: string) =>
                            pickFrom(value, CANVAS_TOOLS, (tool) => {
                                actions.start(useTool, element ?? null, { tool });
                            })
                        }
                    >
                        <For each={canvas.tools()}>
                            {(tool) => {
                                // say each tool's title and its keys in a tooltip
                                const choice = TOOLS[tool];
                                const keys = () => actions.shortcut(useTool, { tool });

                                return (
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={(attributes) => (
                                                <ToggleGroupItem
                                                    {...attributes}
                                                    value={tool}
                                                    isIconOnly
                                                    aria-label={locale().render(choice.title)}
                                                >
                                                    <Icon icon={choice.icon} />
                                                </ToggleGroupItem>
                                            )}
                                        />
                                        <TooltipContent>
                                            {locale().render(choice.title)}
                                            <Show when={keys()}>
                                                {(shortcut) => <KbdShortcut keys={shortcut()} />}
                                            </Show>
                                        </TooltipContent>
                                    </Tooltip>
                                );
                            }}
                        </For>
                    </ToggleGroup>
                );
            },
        },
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
                                                onClick={() => canvas.restyle({ color: each })}
                                            />
                                        )}
                                    </For>
                                </div>

                                {/* Fill */}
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

                                {/* Edge */}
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
                                        aria-label={locale().render(t.context("option")`Dashed`)}
                                    >
                                        <Icon icon="ellipsis" />
                                    </ToggleGroupItem>
                                    <ToggleGroupItem
                                        value="dotted"
                                        isIconOnly
                                        aria-label={locale().render(t.context("option")`Dotted`)}
                                    >
                                        <Icon icon="grip-horizontal" />
                                    </ToggleGroupItem>
                                </ToggleGroup>

                                {/* Thickness */}
                                <ToggleGroup
                                    value={current().stroke}
                                    disallowEmptySelection
                                    aria-label={locale().render(t.context("label")`Thickness`)}
                                    onValueChange={(value: string) =>
                                        pickFrom(value, ["small", "medium", "large"], (size) =>
                                            canvas.restyle({ stroke: size }),
                                        )
                                    }
                                >
                                    <ToggleGroupItem value="small">S</ToggleGroupItem>
                                    <ToggleGroupItem value="medium">M</ToggleGroupItem>
                                    <ToggleGroupItem value="large">L</ToggleGroupItem>
                                </ToggleGroup>

                                {/* Text size */}
                                <ToggleGroup
                                    value={current().text}
                                    disallowEmptySelection
                                    aria-label={locale().render(t.context("label")`Text size`)}
                                    onValueChange={(value: string) =>
                                        pickFrom(
                                            value,
                                            ["small", "medium", "large", "huge"],
                                            (size) => canvas.restyle({ text: size }),
                                        )
                                    }
                                >
                                    <ToggleGroupItem value="small">S</ToggleGroupItem>
                                    <ToggleGroupItem value="medium">M</ToggleGroupItem>
                                    <ToggleGroupItem value="large">L</ToggleGroupItem>
                                    <ToggleGroupItem value="huge">XL</ToggleGroupItem>
                                </ToggleGroup>
                            </>
                        );
                    },
                },
            )}
        </Show>
    );
}

/** Render the zoom: out, the menu of zoom actions under its percent, and in. */
export function CanvasZoom(properties: CanvasElementProperties): JSX.Element {
    const canvas = useCanvas();
    const locale = useLocale();

    return renderElement(
        "div",
        "canvas-zoom",
        properties,
        [[surface.popover, styles.dock], styles.corner],
        {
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
                                    <Button variant="ghost" xstyle={styles.percent} {...trigger} />
                                )}
                                aria-label={locale().render(t.context("label")`Zoom`)}
                            >
                                {locale().number(canvas.camera().zoom, { style: "percent" })}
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
}

/** Render the canvas's file menu. */
export function CanvasMenu(properties: CanvasElementProperties): JSX.Element {
    const locale = useLocale();

    return renderElement(
        "div",
        "canvas-menu",
        properties,
        [[surface.popover, styles.dock], styles.start],
        {
            get children() {
                return (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={(trigger) => <Button variant="ghost" isIconOnly {...trigger} />}
                            aria-label={locale().render(t.context("label")`Canvas menu`)}
                        >
                            <Icon icon="menu" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" side="bottom">
                            <MenuAction action={importShapes} />
                            <MenuAction action={exportShapes} given={{ format: "json" }} />
                            <MenuAction action={exportShapes} given={{ format: "png" }} />
                        </DropdownMenuContent>
                    </DropdownMenu>
                );
            },
        },
    );
}

// ================================================================================
// Gestures
// ================================================================================

/** Follow a pointer from a press until it lets go, past a hand's tremor first. */
function follow(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    move: (screen: CanvasPoint, step: PointerEvent) => void,
    end: (isMoved: boolean, step: PointerEvent) => void,
): void {
    // follow the drag from the press
    const view: HTMLElement = event.currentTarget;
    const from = pointOf(event, view);
    let isMoved = false;
    event.preventDefault();
    view.setPointerCapture(event.pointerId);
    const listening = new AbortController();
    const { signal } = listening;
    view.addEventListener(
        "pointermove",
        (step) => {
            const point = pointOf(step, view);
            isMoved ||= Math.hypot(point.x - from.x, point.y - from.y) > DRAG_DISTANCE;
            if (isMoved) {
                move(point, step);
            }
        },
        { signal },
    );
    view.addEventListener(
        "pointerup",
        (step) => {
            listening.abort();
            end(isMoved, step);
        },
        { signal },
    );
    view.addEventListener(
        "pointercancel",
        (step) => {
            listening.abort();
            end(false, step);
        },
        { signal },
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
        (point) => {
            canvas.pan({ x: point.x - last.x, y: point.y - last.y });
            last = point;
        },
        () => undefined,
    );
}

/** Do what the tool does with a press: select, move, resize, or draw a new shape. */
function pressWith(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
): void {
    // read where the press starts and what the tool draws
    const view: HTMLElement = event.currentTarget;
    const start = canvas.toCanvas(pointOf(event, view));
    const tool = canvas.tool();
    const handle =
        event.target instanceof Element
            ? event.target.closest("[data-handle]")?.getAttribute("data-handle")
            : undefined;
    const id = shapeOf(event.target);

    // turn the selection around its middle
    if (tool === "select" && handle === "rotate") {
        rotateFrom(event, canvas, start);
    }
    // resize the selected shape, or move an arrow's end
    else if (tool === "select" && handle !== undefined && handle !== null) {
        dragHandle(event, canvas, handle);
    }
    // select a shape and move the selection
    else if (tool === "select" && id !== undefined) {
        const selection = canvas.selection().includes(id)
            ? canvas.selection()
            : canvas.select([id], event.shiftKey);
        const moved = canvas.movable(selection);
        const before = canvas.selected(selection);
        const snap = canvas.snapper(new Set(selection));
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
            (point, step) => canvas.move(moved, shiftOf(point, step), false),
            (isMoved, step) => {
                // settle the move, else select the shape alone
                if (isMoved) {
                    canvas.move(moved, shiftOf(pointOf(step, view), step), true);
                    canvas.commit();
                } else if (!event.shiftKey) {
                    canvas.select([id]);
                }
                canvas.showGuides([]);
            },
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
            (point) =>
                canvas.drag(
                    CanvasState.around([start, canvas.toCanvas(point)]),
                    event.shiftKey,
                    before,
                ),
            () => canvas.drag(undefined, false, before),
        );
    }
    // draw a box, note, text or frame over a dragged box, or a click's default size
    else if (tool === "box" || tool === "note" || tool === "text" || tool === "frame") {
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
            (point, step) =>
                canvas.preview([{ ...canvas.draft(tool, spanned(point, step)), id: DRAFT }]),
            (isMoved, step) => {
                // create the shape the drag spans, or a default one at the press
                const box = spanned(pointOf(step, view), step);
                canvas.showGuides([]);
                canvas.revert();
                canvas.use("select");
                canvas.create(canvas.draft(tool, isMoved ? box : start));
            },
        );
    }
    // draw an arrow, or a line without heads, from the shape or point pressed to the one let go at
    else if (tool === "arrow" || tool === "line") {
        const frame = canvas.frameAt(start, new Set());
        const base = frame === undefined ? { x: 0, y: 0 } : canvas.origin(frame);
        const origin = { parent: frame?.id ?? null, x: start.x - base.x, y: start.y - base.y };
        const first = canvas.endAt(origin, start);
        const arrowTo = (point: CanvasPoint) => ({
            ...origin,
            rotation: 0,
            isLocked: false,
            style: canvas.style(),
            label: "",
            form: {
                kind: "arrow" as const,
                start: first,
                end: canvas.endAt(origin, point),
                bend: 0,
                route: "arc" as const,
                startHead: "none" as const,
                endHead: tool === "arrow" ? ("arrow" as const) : ("none" as const),
            },
        });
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
            (point, step) => canvas.preview([{ ...arrowTo(reached(point, step)), id: DRAFT }]),
            (isMoved, step) => {
                canvas.revert();
                canvas.use("select");
                if (isMoved) {
                    canvas.create(arrowTo(reached(pointOf(step, view), step)));
                }
            },
        );
    }
    // erase the shapes the pointer passes over
    else if (tool === "eraser") {
        eraseFrom(event, canvas);
    }
    // draw freehand with ink or a highlighter, from where the pen went down
    else if (tool === "draw" || tool === "highlighter") {
        const pen: CanvasPen = tool === "draw" ? "ink" : "highlighter";
        const points: number[] = [0, 0, event.pressure];
        const strokeOf = () => ({
            parent: null,
            x: start.x,
            y: start.y,
            rotation: 0,
            isLocked: false,
            style: canvas.style(),
            label: "",
            form: { kind: "stroke" as const, points: [...points], isClosed: false, pen },
        });
        follow(
            event,
            (point, step) => {
                const at = canvas.toCanvas(point);
                points.push(at.x - start.x, at.y - start.y, step.pressure);
                canvas.preview([{ ...strokeOf(), id: DRAFT }]);
            },
            () => {
                // keep the points that shape the stroke at half a screen pixel
                canvas.revert();
                if (points.length > 3) {
                    const tolerance = SIMPLIFY_DISTANCE / canvas.camera().zoom;
                    const kept = Ink.simplify(points, tolerance);
                    canvas.create({ ...strokeOf(), form: { ...strokeOf().form, points: kept } });
                }
            },
        );
    }
}

/** Mark the shapes the pointer passes over, a frame by its title, and remove them on release. */
function eraseFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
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
    follow(
        event,
        (_point, step) => mark(ownerDocument.elementFromPoint(step.clientX, step.clientY)),
        () => canvas.remove(canvas.erasing()),
    );
}

/** Scale the selection's movable shapes by a handle of the box around them. */
function scaleSelection(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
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
    follow(
        event,
        (point, step) => {
            const at = snapPoint(canvas, snap, canvas.toCanvas(point), step);
            canvas.scale(from, before, side, at, step.shiftKey);
        },
        (isMoved) => {
            canvas.showGuides([]);
            if (isMoved) {
                canvas.commit();
            } else {
                canvas.revert();
            }
        },
    );
}

/** Resize the selected shape by a handle, or move the selected arrow's end. */
function dragHandle(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    handle: string,
): void {
    // scale a selection of several shapes, a group or a stroke within the box around it
    const selection = canvas.selection();
    const [id, ...rest] = selection;
    const shape = id === undefined ? undefined : canvas.byId().get(id);
    if (shape === undefined || shape.isLocked) {
        return;
    } else if (rest.length > 0 || !(CanvasState.isSized(shape) || shape.form.kind === "arrow")) {
        scaleSelection(event, canvas, handle);
        return;
    }
    const before = canvas.box(shape);
    const isEnd = handle === "start" || handle === "end";
    const snap = canvas.snapper(new Set([shape.id]));
    const settle = (point: CanvasPoint, step: PointerEvent): void => {
        const { form } = shape;
        // move an arrow's end, bound to the shape under it
        if (isEnd && form.kind === "arrow") {
            const end = canvas.endAt(shape, point);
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
            const at = shape.rotation === 0 ? snapPoint(canvas, snap, point, step) : point;
            canvas.resize(shape, before, side, at, step.shiftKey);
        }
    };
    follow(
        event,
        (point, step) => settle(canvas.toCanvas(point), step),
        (isMoved) => {
            canvas.showGuides([]);
            if (isMoved) {
                canvas.commit();
            } else {
                canvas.revert();
            }
        },
    );
}

/** Turn the selection around its middle, in steps with Shift. */
function rotateFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    canvas: CanvasState,
    start: CanvasPoint,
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
        (screen, step) => {
            // read the angle from the press, then turn
            const point = canvas.toCanvas(screen);
            const swept = Math.atan2(point.y - middle.y, point.x - middle.x) - first;
            const angle = step.shiftKey ? CanvasState.stepped(base + swept) - base : swept;
            canvas.rotate(rotated, middle, angle);
        },
        (isMoved) => (isMoved ? canvas.commit() : canvas.revert()),
    );
}

// ================================================================================
// Drawing
// ================================================================================

/** The identifier of a shape a person draws before its owner creates it. */
const DRAFT = "draft";

/** Decide whether a target edits text of its own: an input, a text area or editable content. */
function isEditable(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
    );
}

/** Read the shape a target belongs to. */
function shapeOf(target: EventTarget | null): string | undefined {
    return target instanceof Element
        ? (target.closest("[data-shape]")?.getAttribute("data-shape") ?? undefined)
        : undefined;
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
    // read the edge and fill from the swatch
    const { tint, solid, mark } = swatches[look.color];
    const width = STROKES[look.stroke];
    const fills = { none: "none", semi: tint, solid };
    const fill = isFillable ? fills[look.fill] : "none";
    const dashes =
        look.dash === "dashed"
            ? `${String(width * 3)} ${String(width * 2.5)}`
            : look.dash === "dotted"
              ? `0.01 ${String(width * 2.5)}`
              : "none";

    return styles.paint(fill, mark, width, dashes);
}

/** Read the size of a style's text in canvas pixels. */
function textOf(look: CanvasStyle): string {
    return `${String(TEXT_SIZES[look.text])}px`;
}

/** List the handles a selection box on screen has room for, a text's sides alone. */
function handlesOf(box: CanvasBox, shape: CanvasShape | undefined): readonly CanvasHandle[] {
    // read which sides have room for their knobs
    const isWide = box.width >= HANDLE_ROOM;
    const isTall = box.height >= HANDLE_ROOM;

    // resize a text by its sides
    if (shape?.form.kind === "text") {
        return ["left", "right"];
    }
    // resize a roomy box by every side and corner
    else if (isWide && isTall) {
        return HANDLES;
    }
    // resize a flat box by its ends
    else if (isWide) {
        return ["left", "right"];
    }
    // resize a narrow box by its ends
    else if (isTall) {
        return ["top", "bottom"];
    }
    // move a box too small for handles
    else {
        return [];
    }
}

/** Decide whether a shape is a stroke of the highlighter. */
function isHighlight(shape: CanvasShape): boolean {
    return shape.form.kind === "stroke" && shape.form.pen === "highlighter";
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
    // fill the square as the fill draws, edged in the swatch's mark
    const { tint, solid, mark } = swatches[look.color];
    const fills = { none: "transparent", semi: tint, solid };

    return [styles.fillAt(fills[fill]), styles.edgeAt(mark)];
}

/** Read the paint of an arrow's heads, filled for triangles and dots. */
function headPaint(look: CanvasStyle, isFilled: boolean): style.Styles {
    const { mark } = swatches[look.color];

    return styles.paint(isFilled ? mark : "none", mark, STROKES[look.stroke], "none");
}

/** Read the path of a head at an arrow's end, pointing away from the curve's pull. */
function headPath(head: CanvasHead, at: CanvasPoint, pull: CanvasPoint): string {
    // aim the head along the curve's pull
    const length = Math.hypot(at.x - pull.x, at.y - pull.y) || 1;
    const along = { x: (at.x - pull.x) / length, y: (at.y - pull.y) / length };
    const across = { x: -along.y, y: along.x };
    const back = (distance: number, side: number) =>
        `${String(at.x - along.x * distance + across.x * side)} ${String(at.y - along.y * distance + across.y * side)}`;
    const tip = `${String(at.x)} ${String(at.y)}`;

    // open chevron, closed triangle, dot or bar
    if (head === "arrow") {
        return `M ${back(HEAD, HEAD / 2)} L ${tip} L ${back(HEAD, -HEAD / 2)}`;
    } else if (head === "triangle") {
        return `M ${back(HEAD, HEAD / 2)} L ${tip} L ${back(HEAD, -HEAD / 2)} Z`;
    } else if (head === "dot") {
        const reach = HEAD / 3;

        return `M ${String(at.x - reach)} ${String(at.y)} a ${String(reach)} ${String(reach)} 0 1 0 ${String(reach * 2)} 0 a ${String(reach)} ${String(reach)} 0 1 0 ${String(-reach * 2)} 0`;
    } else if (head === "bar") {
        return `M ${back(0, HEAD / 2)} L ${back(0, -HEAD / 2)}`;
    } else {
        return "";
    }
}

/** Read the path of a box's outline in its own pixels, inset by half an edge. */
function outlinePath(outline: CanvasOutline, box: CanvasBox): string {
    const { width, height } = box;

    // a rounded rectangle, an ellipse, a diamond, a triangle or a cloud of bumps
    if (outline === "rectangle") {
        const round = Math.min(8, width / 4, height / 4);

        return `M ${pathPoint(round, 0)} H ${String(width - round)} Q ${pathPoint(width, 0)} ${pathPoint(width, round)} V ${String(height - round)} Q ${pathPoint(width, height)} ${pathPoint(width - round, height)} H ${String(round)} Q ${pathPoint(0, height)} ${pathPoint(0, height - round)} V ${String(round)} Q ${pathPoint(0, 0)} ${pathPoint(round, 0)} Z`;
    } else if (outline === "ellipse") {
        const rx = width / 2;
        const ry = height / 2;

        return `M ${pathPoint(0, ry)} A ${pathPoint(rx, ry)} 0 1 0 ${pathPoint(width, ry)} A ${pathPoint(rx, ry)} 0 1 0 ${pathPoint(0, ry)} Z`;
    } else if (outline === "diamond") {
        return `M ${pathPoint(width / 2, 0)} L ${pathPoint(width, height / 2)} L ${pathPoint(width / 2, height)} L ${pathPoint(0, height / 2)} Z`;
    } else if (outline === "triangle") {
        return `M ${pathPoint(width / 2, 0)} L ${pathPoint(width, height)} L ${pathPoint(0, height)} Z`;
    } else {
        return cloudPath(width, height);
    }
}

/** Read the path of a cloud: bumps around an ellipse inside the box. */
function cloudPath(width: number, height: number): string {
    // place the bumps around an ellipse
    const rx = width / 2;
    const ry = height / 2;
    const corners = Array.from({ length: CLOUD_BUMPS }, (_, index) => {
        const angle = (index / CLOUD_BUMPS) * Math.PI * 2;

        return { x: rx + Math.cos(angle) * rx * 0.82, y: ry + Math.sin(angle) * ry * 0.78 };
    });
    const bumps = corners.map((from, index) => {
        // bulge each bump outward between two corners
        const to = corners[(index + 1) % CLOUD_BUMPS] ?? from;
        const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        const out = { x: middle.x - rx, y: middle.y - ry };
        const length = Math.hypot(out.x, out.y) || 1;
        const bulge = Math.hypot(to.x - from.x, to.y - from.y) * 0.45;
        const pull = {
            x: middle.x + (out.x / length) * bulge,
            y: middle.y + (out.y / length) * bulge,
        };

        return `Q ${String(pull.x)} ${String(pull.y)} ${String(to.x)} ${String(to.y)}`;
    });
    const first = corners[0] ?? { x: 0, y: ry };

    return `M ${String(first.x)} ${String(first.y)} ${bumps.join(" ")} Z`;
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

/** Write a length in CSS pixels. */
function pixels(value: number): string {
    return `${String(value)}px`;
}

/** Write a point of an SVG path. */
function pathPoint(x: number, y: number): string {
    return `${String(x)} ${String(y)}`;
}

/** Save a canvas as a file. */
async function exportCanvas(
    canvas: CanvasState,
    format: "json" | "png",
    view: HTMLElement,
    dialog: FileDialog,
    network: Network,
): Promise<void> {
    // write the shapes
    const { name } = canvas.options;
    if (format === "json") {
        const json = new Blob([canvas.exported()], { type: "application/json" });
        dialog.save(json, `${name}.json`);
    }
    // TODO #Incomplete: fit every shape, not only the visible view
    else {
        const scheme = Preview.schemeOf(view);
        const png = await Preview.png(view, scheme, network, bare);
        dialog.save(png, `${name}.png`);
    }
}

/** Remove the grid and overlays from a canvas view's copy. */
function bare(copy: HTMLElement): void {
    // remove the overlays, then the grid
    for (const overlay of copy.querySelectorAll(OVERLAYS)) {
        overlay.remove();
    }
    copy.style.backgroundImage = "none";
}

/** Report whether a file is JSON. */
function isJson(file: File): boolean {
    return file.type === "application/json" || file.name.endsWith(".json");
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
        const view = canvas.view();
        const at = canvas.toCanvas({ x: view.width / 2, y: view.height / 2 });
        onFiles(others, (embeds) => canvas.embed(embeds, at));
    }
}
