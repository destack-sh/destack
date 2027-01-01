import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, Show, untrack, useLocale } from "@destack/view";
import { type CropArea, Cropper, CropperSelection, CropperViewport } from "../cropper/index.ts";
import { pixels } from "../canvas/pixels.ts";

/** The share of the screen on each side that a new area leaves out, so its handles show. */
const AREA_MARGIN = 0.1;

/** The shade over what a picture leaves out, wider than any screen. */
const SHADE = "0 0 0 9999px rgb(0 0 0 / 0.2)";

/** The size of a view in pixels. */
interface ViewSize {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** The part of the screen a picture shows, in pixels from the top left of the drawing. */
export const AnnotationArea = Object.assign(
    schema.object({
        /** The distance from the left. */
        x: schema.number(),
        /** The distance from the top. */
        y: schema.number(),
        /** The width. */
        width: schema.number().positive(),
        /** The height. */
        height: schema.number().positive(),
    }),
    {
        /** Start an area a little inside a view. */
        start(view: ViewSize): CropArea {
            return roundArea({
                x: view.width * AREA_MARGIN,
                y: view.height * AREA_MARGIN,
                width: view.width * (1 - 2 * AREA_MARGIN),
                height: view.height * (1 - 2 * AREA_MARGIN),
            });
        },

        /** Move an area into a view, and shrink an area larger than the view. */
        fit(area: CropArea, view: ViewSize): CropArea {
            const width = Math.min(area.width, view.width);
            const height = Math.min(area.height, view.height);

            return {
                x: Math.max(0, Math.min(area.x, view.width - width)),
                y: Math.max(0, Math.min(area.y, view.height - height)),
                width,
                height,
            };
        },
    },
);
/** The part of the screen a picture shows, in pixels from the top left of the drawing. */
export type AnnotationArea = schema.Infer<typeof AnnotationArea>;

/** The styles of the area. */
const styles = style.create({
    layer: { position: "absolute", inset: 0, overflow: "hidden" },
    passing: { pointerEvents: "none" },
    editing: { pointerEvents: "auto" },
    hidden: { visibility: "hidden" },
    cropper: { position: "absolute", inset: 0 },
    // dim what the picture leaves out, lighter than while the area changes
    outline: (left: string, top: string, width: string, height: string) => ({
        position: "absolute",
        left,
        top,
        width,
        height,
        outlineStyle: "dashed",
        outlineWidth: stroke.border,
        outlineColor: color.mutedForeground,
        boxShadow: SHADE,
    }),
    // stand inside the corner of the frame, where one as large as the screen shows it too
    size: (left: string, top: string) => ({
        position: "absolute",
        left: `calc(${left} + ${space[3]})`,
        top: `calc(${top} + ${space[3]})`,
        paddingInline: space[2],
        paddingBlock: space[1],
        borderRadius: radius[2],
        backgroundColor: color.foreground,
        color: color.background,
        fontVariantNumeric: "tabular-nums",
        pointerEvents: "none",
    }),
});

/** Render the part of the screen a picture shows, in a frame while a person changes the part. */
export function AnnotationFrame(properties: {
    /** The area, null for the whole screen. */
    readonly area: AnnotationArea | null;
    /** Whether a person changes it. */
    readonly isEditing: boolean;
    /** Whether it is out of sight, such as while a picture is taken. */
    readonly isHidden: boolean;
    /** Handle the area a person settles on. */
    readonly onAreaChange: (area: AnnotationArea) => void;
}): JSX.Element {
    return (
        <div
            data-slot="annotation-area"
            {...style.attrs(
                styles.layer,
                properties.isEditing ? styles.editing : styles.passing,
                properties.isHidden && styles.hidden,
            )}
        >
            <Show
                when={properties.isEditing}
                fallback={
                    <Show when={properties.area}>
                        {(area) => (
                            <div
                                {...style.attrs(
                                    styles.outline(
                                        pixels(area().x),
                                        pixels(area().y),
                                        pixels(area().width),
                                        pixels(area().height),
                                    ),
                                )}
                            />
                        )}
                    </Show>
                }
            >
                <AnnotationCropper area={properties.area} onAreaChange={properties.onAreaChange} />
            </Show>
        </div>
    );
}

/** Render the frame a person moves, with its size. */
function AnnotationCropper(properties: {
    /** The area, null for the whole screen. */
    readonly area: AnnotationArea | null;
    /** Handle the area a person settles on. */
    readonly onAreaChange: (area: AnnotationArea) => void;
}): JSX.Element {
    // follow the frame on the move, which goes back to the area once that changes
    const locale = useLocale();
    const [moving, setMoving] = createSignal<CropArea | undefined>(
        () => {
            void properties.area;

            return undefined;
        },
        { ownedWrite: true },
    );
    const shown = (): CropArea | undefined => moving() ?? properties.area ?? undefined;

    return (
        <Cropper
            target="view"
            value={shown()}
            onValueChange={(next) => void setMoving(next)}
            onValueCommitted={(next) => {
                // leave a press that moved nothing
                if (untrack(moving) !== undefined) {
                    properties.onAreaChange(roundArea(next));
                }
            }}
            xstyle={styles.cropper}
        >
            <CropperViewport>
                <CropperSelection
                    ref={(frame: HTMLElement) => queueMicrotask(() => frame.focus())}
                />
                <Show when={shown()}>
                    {(area) => (
                        <div {...style.attrs(styles.size(pixels(area().x), pixels(area().y)))}>
                            {locale().render(
                                t`${locale().number(Math.round(area().width))} × ${locale().number(Math.round(area().height))}`,
                            )}
                        </div>
                    )}
                </Show>
            </CropperViewport>
        </Cropper>
    );
}

/** Round an area to whole pixels. */
function roundArea(area: CropArea): CropArea {
    return {
        x: Math.round(area.x),
        y: Math.round(area.y),
        width: Math.round(area.width),
        height: Math.round(area.height),
    };
}
