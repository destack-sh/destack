import { t } from "@destack/locale";
import type { Upload } from "@destack/object/client";
import type { IconName } from "@destack/icon";
import shapesIcon from "@destack/icon/phosphor/shapes";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color, radius, size, space, stroke, text } from "@destack/theme/tokens.stylex";
import { createContext, createSignal, type JSX, Show, useContext, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { ColorSwatchPicker } from "../color-swatch-picker/index.ts";
import { Dropzone, type DropzoneProperties } from "../dropzone/index.ts";
import { EmojiPicker } from "../emoji-picker/index.ts";
import { FileItem } from "../file-item/index.ts";
import { Glyph, type GlyphValue } from "../glyph/index.ts";
import { Icon } from "../icon/index.ts";
import { IconPicker, IconPickerIcon } from "../icon-picker/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import type { ElementProperties } from "../render/index.ts";

/** The glyphs in each row of the picker's grids. */
const COLUMNS = 10;

/** The swatches in each row of the color popover, the hues in two rows. */
const SWATCH_COLUMNS = 5;

/** The styles of a glyph picker's parts. */
const styles = style.create({
    trigger: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: size[2],
        height: size[2],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[3],
        color: color.mutedForeground,
        backgroundColor: {
            default: color.muted,
            ":hover": {
                default: null,
                [media.hover]: color.hover,
            },
        },
        cursor: "pointer",
    },
    // fit the grids, which set their own width
    content: {
        width: "max-content",
        padding: 0,
    },
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        paddingInline: space[2],
        borderBottomWidth: stroke.border,
        borderBottomStyle: "solid",
        borderBottomColor: color.border,
    },
    // set a tab's parts apart by margins, which leave a grid's width alone
    tab: {
        rowGap: space[2],
        margin: space[2],
    },
    search: {
        display: "flex",
        alignItems: "center",
        columnGap: space[1],
    },
    icon: {
        fontSize: text.xlFontSize,
    },
    dot: {
        width: space[3],
        height: space[3],
        borderRadius: radius.full,
        backgroundColor: color.mutedForeground,
    },
    colors: {
        padding: space[2],
    },
    tint: (fill: string) => ({
        color: fill,
    }),
    tile: (fill: string) => ({
        backgroundColor: fill,
    }),
    fill: (fill: string) => ({
        backgroundColor: fill,
    }),
});

/** A glyph and its color as a glyph picker edits them, and how its parts color them. */
class GlyphPickerControl {
    /** The picker's properties. */
    readonly #properties: GlyphPickerProperties;

    /** Edit the glyph and color a picker's properties give. */
    constructor(properties: GlyphPickerProperties) {
        this.#properties = properties;
    }

    /** The glyph, undefined for none. */
    get glyph(): GlyphValue | undefined {
        return this.#properties.glyph;
    }

    /** The color tinting an icon, undefined for none or for a picker without colors. */
    get color(): Hue | undefined {
        return this.#properties.color;
    }

    /** Take the color a person picks, absent for a picker without colors. */
    get onColorChange(): ((color: Hue) => void) | undefined {
        return this.#properties.onColorChange;
    }

    /** Send the image a person drops, absent for a picker without images. */
    get onImage(): ((file: File) => Upload) | undefined {
        return this.#properties.onImage;
    }

    /** Take the glyph a person picks, undefined once they remove it. */
    pick(glyph: GlyphValue | undefined): void {
        this.#properties.onGlyphChange(glyph);
    }

    /** Lay an icon's tile on its color's tint, the muted fill without a color or for an emoji. */
    tile(): style.Styles {
        const { glyph } = this;
        const isEmoji = glyph !== undefined && "emoji" in glyph;

        return this.color === undefined || isEmoji
            ? undefined
            : styles.tile(swatches[this.color].tint);
    }

    /** Tint an icon by its color, the text's color without one. */
    tint(): style.Styles {
        return this.color === undefined ? undefined : styles.tint(swatches[this.color].mark);
    }

    /** Fill the color button's dot with the color, the muted text's without one. */
    fill(): style.Styles {
        return this.color === undefined ? undefined : styles.fill(swatches[this.color].solid);
    }
}

/** The nearest glyph picker, null outside one. */
const GlyphPickerContext = createContext<GlyphPickerControl | null>(null);

/** The properties of a glyph picker. */
export interface GlyphPickerProperties {
    /** The glyph, undefined for none. */
    readonly glyph: GlyphValue | undefined;
    /** The color tinting an icon, undefined for none. */
    readonly color?: Hue | undefined;
    /** Take the glyph a person picks, undefined once they remove it. */
    readonly onGlyphChange: (glyph: GlyphValue | undefined) => void;
    /** Take the color a person picks, which offers the colors. */
    readonly onColorChange?: ((color: Hue) => void) | undefined;
    /** Send the image a person drops, which offers the upload. */
    readonly onImage?: ((file: File) => Upload) | undefined;
    /** The parts, such as a popover with the trigger and the content. */
    readonly children: JSX.Element;
}

/** Share a glyph and its color with the parts inside that show and change them. */
export function GlyphPicker(properties: GlyphPickerProperties): JSX.Element {
    return (
        <GlyphPickerContext value={new GlyphPickerControl(properties)}>
            {properties.children}
        </GlyphPickerContext>
    );
}

/** Render the tile that shows the glyph in its color and opens the picker. */
export function GlyphPickerTrigger(properties: ElementProperties): JSX.Element {
    const picker = useGlyphPicker();
    const locale = useLocale();

    return (
        <PopoverTrigger
            {...properties}
            aria-label={locale.render(t.context("action")`Change icon`)}
            xstyle={[styles.trigger, picker.tile(), properties.xstyle]}
        >
            <Show when={picker.glyph} fallback={<Icon icon={shapesIcon} />}>
                {(glyph) => <Glyph glyph={glyph()} size="sm" xstyle={picker.tint()} />}
            </Show>
        </PopoverTrigger>
    );
}

/** Render the popover of the picker, as wide as its grids. */
export function GlyphPickerContent(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <PopoverContent align="start" xstyle={styles.content}>
            {properties.children}
        </PopoverContent>
    );
}

/** Render the row over the picker's tabs, such as of the tab list and removing the glyph. */
export function GlyphPickerHeader(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="glyph-picker-header" {...style.attrs(styles.header)}>
            {properties.children}
        </div>
    );
}

/** Render the button that removes the glyph and closes the popover, nothing without a glyph. */
export function GlyphPickerRemove(): JSX.Element {
    // remove the glyph and close the popover
    const picker = useGlyphPicker();
    const popover = usePopover();
    const locale = useLocale();
    const remove = () => {
        picker.pick(undefined);
        popover.close();
    };

    return (
        <Show when={picker.glyph}>
            <Button variant="ghost" size="sm" onClick={remove}>
                {locale.render(t.context("action")`Remove`)}
            </Button>
        </Show>
    );
}

/** Render the row of a tab's search and the buttons beside it. */
export function GlyphPickerSearch(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="glyph-picker-search" {...style.attrs(styles.search)}>
            {properties.children}
        </div>
    );
}

/** Render an emoji picker whose pick becomes the glyph and closes the popover. */
export function GlyphPickerEmojis(properties: { readonly children: JSX.Element }): JSX.Element {
    // take a picked emoji as the glyph and close the popover
    const picker = useGlyphPicker();
    const popover = usePopover();
    const pick = (emoji: string) => {
        picker.pick({ emoji });
        popover.close();
    };

    return (
        <EmojiPicker
            columns={COLUMNS}
            onEmojiSelect={(entry) => pick(entry.emoji)}
            xstyle={styles.tab}
        >
            {properties.children}
        </EmojiPicker>
    );
}

/** Render an icon picker in the picker's color whose pick becomes the glyph and closes it. */
export function GlyphPickerIcons(properties: { readonly children: JSX.Element }): JSX.Element {
    // take a picked icon as the glyph and close the popover
    const picker = useGlyphPicker();
    const popover = usePopover();
    const pick = (icon: IconName) => {
        picker.pick({ icon });
        popover.close();
    };

    return (
        <IconPicker
            columns={COLUMNS}
            onIconSelect={pick}
            cell={(cell) => <IconPickerIcon {...cell} xstyle={[styles.icon, picker.tint()]} />}
            xstyle={styles.tab}
        >
            {properties.children}
        </IconPicker>
    );
}

/** Render a dropzone that sends an image, then the image on its way, closing once it arrives. */
export function GlyphPickerUpload(properties: Omit<DropzoneProperties, "onFiles">): JSX.Element {
    // send an image, showing it with its progress until it arrives, then close the popover
    const picker = useGlyphPicker();
    const popover = usePopover();
    const [sent, setSent] = createSignal<SentImage | undefined>(undefined, { ownedWrite: true });
    const send = (onImage: (file: File) => Upload, file: File) => {
        // follow the upload, closing once it is done and leaving a failure on show
        const upload = onImage(file);
        setSent({ file, upload });
        const settle = () => {
            if (upload.status === "done") {
                unwatch();
                setSent(undefined);
                popover.close();
            }
        };
        const unwatch = upload.watch(settle);
        settle();
    };
    const remove = () => {
        sent()?.upload.cancel();
        setSent(undefined);
    };

    return (
        <Show when={picker.onImage}>
            {(onImage) => (
                <Show
                    when={sent()}
                    fallback={
                        <Dropzone
                            {...properties}
                            onFiles={([file]) => {
                                if (file !== undefined) {
                                    send(onImage(), file);
                                }
                            }}
                            xstyle={[styles.tab, properties.xstyle]}
                        />
                    }
                >
                    {(each) => (
                        <FileItem
                            file={each().file}
                            source={each().file}
                            upload={each().upload}
                            onRetry={() => send(onImage(), each().file)}
                            onRemove={remove}
                            xstyle={styles.tab}
                        />
                    )}
                </Show>
            )}
        </Show>
    );
}

/** Render a popover of the colors, nothing for a picker without colors. */
export function GlyphPickerColor(properties: { readonly children: JSX.Element }): JSX.Element {
    const picker = useGlyphPicker();

    return (
        <Show when={picker.onColorChange}>
            <Popover>{properties.children}</Popover>
        </Show>
    );
}

/** Render the button that shows the color and opens the colors. */
export function GlyphPickerColorTrigger(): JSX.Element {
    const picker = useGlyphPicker();
    const locale = useLocale();

    return (
        <PopoverTrigger
            render={(attributes) => <Button {...attributes} variant="outline" isIconOnly />}
            aria-label={locale.render(t.context("label")`Color`)}
        >
            <span {...style.attrs(styles.dot, picker.fill())} />
        </PopoverTrigger>
    );
}

/** Render the colors of the theme in two rows, whose pick becomes the color. */
export function GlyphPickerColorContent(): JSX.Element {
    const picker = useGlyphPicker();
    const locale = useLocale();

    return (
        <PopoverContent align="end" xstyle={styles.colors}>
            <ColorSwatchPicker
                aria-label={locale.render(t.context("label")`Color`)}
                columns={SWATCH_COLUMNS}
                value={picker.color}
                onValueChange={(value) => picker.onColorChange?.(Hue.parse(value))}
            />
        </PopoverContent>
    );
}

/** An image a person dropped, and the upload sending it. */
interface SentImage {
    /** The image. */
    readonly file: File;
    /** The upload sending it. */
    readonly upload: Upload;
}

/** Read the nearest glyph picker, refusing a part outside one. */
function useGlyphPicker(): GlyphPickerControl {
    const picker = useContext(GlyphPickerContext);
    if (picker === null) {
        throw new TypeError("glyph picker parts need a glyph picker around them");
    }

    return picker;
}
