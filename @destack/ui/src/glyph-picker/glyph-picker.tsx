import { t } from "@destack/locale";
import type { Upload } from "@destack/object/client";
import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color, radius, size, space, stroke, text } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    type JSX,
    omit,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { ColorSwatchPicker } from "../color-swatch-picker/index.ts";
import { Dropzone, type DropzoneProperties } from "../dropzone/index.ts";
import {
    EmojiPicker,
    EmojiPickerCategories,
    EmojiPickerContent,
    EmojiPickerSearch,
    EmojiPickerSkinToneSelector,
} from "../emoji-picker/index.ts";
import { FileItem } from "../file-item/index.ts";
import { Glyph, type GlyphSize, GlyphValue } from "../glyph/index.ts";
import { Icon } from "../icon/index.ts";
import {
    IconPicker,
    IconPickerCategories,
    IconPickerContent,
    IconPickerIcon,
    IconPickerSearch,
} from "../icon-picker/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import { contentOr, type ElementProperties } from "../render/index.ts";
import { Tabs, TabsContent, TabsList, TabsPanels, TabsTitle, TabsTrigger } from "../tabs/index.ts";
import { inset } from "../position/inset.stylex.ts";

/** The glyphs in each row of the picker's grids. */
const COLUMNS = 10;

/** The glyph each trigger size draws, one size below its button. */
const TRIGGER_GLYPHS = { default: "sm", lg: "default", xl: "lg" } as const satisfies Record<
    string,
    GlyphSize
>;

/** How large a glyph picker's trigger draws. */
export type GlyphPickerTriggerSize = keyof typeof TRIGGER_GLYPHS;

/** The media types of an uploaded glyph, which is an image. */
const IMAGE_TYPES = ["image/*"];

/** The swatches in each row of the color popover, the hues in two rows. */
const SWATCH_COLUMNS = 5;

/** The styles of a glyph picker's parts. */
const styles = style.create({
    trigger: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[3],
        color: color.mutedForeground,
        backgroundColor: {
            default: "transparent",
            ":hover:not(:disabled)": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
    // clip a portrait to a circle
    round: {
        borderRadius: radius.full,
        overflow: "hidden",
    },
    // fit the grids, which set their own width
    content: {
        width: "max-content",
        [inset.size]: "0px",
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
        marginBlock: space[3],
        marginInline: space.surfaceInset,
        maxWidth: `calc(100% - 2 * ${space.surfaceInset})`,
    },
    // stretch to the tab's height, as tall as the tallest tab
    stretch: {
        flex: 1,
    },
    // centre the sent image in the tab
    sent: {
        display: "grid",
        placeItems: "center",
    },
    // size the card at half the grid, as wide as five glyphs
    card: {
        inlineSize: `calc(${size[2]} * ${String(COLUMNS / 2)})`,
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
    // fit the popover to its swatches
    colors: {
        width: "max-content",
        padding: space[2],
    },
    tint: (fill: string) => ({
        color: fill,
    }),
    fill: (fill: string) => ({
        backgroundColor: fill,
    }),
});

/** The size of each trigger. */
const triggerSizes = style.create({
    default: { width: size[2], height: size[2] },
    lg: { width: size[3], height: size[3] },
    xl: { width: size[4], height: size[4] },
});

/** A glyph and its color as a glyph picker edits them, and how its parts color them. */
class GlyphPickerState {
    /** The picker's properties. */
    readonly #properties: GlyphPickerProperties;
    /** The glyph, the same while its value stays the same. */
    readonly #glyph: Accessor<GlyphValue | undefined>;

    /** Edit the glyph and color a picker's properties give. */
    constructor(properties: GlyphPickerProperties) {
        // store the properties, and read the glyph anew only when its value changes
        this.#properties = properties;
        this.#glyph = createMemo(() => properties.glyph, {
            equals: (one, other) => GlyphValue.isSame(one, other),
        });
    }

    /** The glyph, undefined for none. */
    get glyph(): GlyphValue | undefined {
        return this.#glyph();
    }

    /** The color tinting an icon, undefined for none or for a picker without colors. */
    get color(): Hue | undefined {
        return this.#properties.color;
    }

    /** Whether the button only shows the glyph. */
    get isDisabled(): boolean {
        return this.#properties.disabled === true;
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

    /** Whether the glyph is an emoji. */
    get isEmoji(): boolean {
        const { glyph } = this;

        return glyph !== undefined && "emoji" in glyph;
    }

    /** Whether the button draws an image round. */
    get isRound(): boolean {
        const { glyph } = this;

        return this.#properties.isPortrait === true && glyph !== undefined && "source" in glyph;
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
const GlyphPickerContext = createContext<GlyphPickerState | null>(null);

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
    /** Whether the glyph is a portrait, whose image the button draws round. */
    readonly isPortrait?: boolean | undefined;
    /** Whether its button only shows the glyph. */
    readonly disabled?: boolean | undefined;
    /** The parts, such as a popover with the trigger and the content. */
    readonly children: JSX.Element;
}

/** Share a glyph and its color with the parts inside that show and change them. */
export function GlyphPicker(properties: GlyphPickerProperties): JSX.Element {
    return (
        <GlyphPickerContext value={new GlyphPickerState(properties)}>
            {properties.children}
        </GlyphPickerContext>
    );
}

/** Render the button that shows the glyph in its color and opens the picker. */
export function GlyphPickerTrigger(
    properties: ElementProperties & {
        /** How large the button draws, the default beside a form's other inputs. */
        readonly size?: GlyphPickerTriggerSize | undefined;
        /** What the button draws, the glyph at its size by default. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    // draw the glyph one size below its button
    const picker = useGlyphPicker();
    const locale = useLocale();
    const drawn = () => properties.size ?? "default";
    const rest = omit(properties, "size", "children");

    return (
        <PopoverTrigger
            {...rest}
            disabled={picker.isDisabled}
            aria-label={locale().render(t.context("action")`Change icon`)}
            xstyle={[styles.trigger, triggerSizes[drawn()], properties.xstyle]}
        >
            {contentOr(properties, () => (
                <Show when={picker.glyph} fallback={<Icon icon="shapes" />}>
                    {(glyph) => (
                        <Glyph
                            glyph={glyph()}
                            size={TRIGGER_GLYPHS[drawn()]}
                            xstyle={[picker.tint(), picker.isRound && styles.round]}
                        />
                    )}
                </Show>
            ))}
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
                {locale().render(t.context("action")`Remove`)}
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
                            xstyle={[styles.tab, styles.stretch, properties.xstyle]}
                        />
                    }
                >
                    {(each) => (
                        <div {...style.attrs(styles.tab, styles.stretch, styles.sent)}>
                            <FileItem
                                layout="card"
                                file={each().file}
                                source={each().file}
                                upload={each().upload}
                                onRetry={() => send(onImage(), each().file)}
                                onRemove={remove}
                                xstyle={styles.card}
                            />
                        </div>
                    )}
                </Show>
            )}
        </Show>
    );
}

/** Render the picker's emojis, icons and upload as tabs, the upload only for a picker of images. */
export function GlyphPickerTabs(): JSX.Element {
    // open on the emojis for an emoji, else on the icons
    const picker = useGlyphPicker();
    const locale = useLocale();

    return (
        <Tabs defaultValue={picker.isEmoji ? "emoji" : "icons"} activationMode="manual">
            {/* Tabs and removing the icon */}
            <GlyphPickerHeader>
                <TabsList variant="line" aria-label={locale().render(t.context("label")`Icon`)}>
                    <TabsTrigger value="emoji">
                        <TabsTitle>{locale().render(t.context("title")`Emoji`)}</TabsTitle>
                    </TabsTrigger>
                    <TabsTrigger value="icons">
                        <TabsTitle>{locale().render(t.context("title")`Icons`)}</TabsTitle>
                    </TabsTrigger>
                    <Show when={picker.onImage}>
                        <TabsTrigger value="upload">
                            <TabsTitle>{locale().render(t.context("title")`Upload`)}</TabsTitle>
                        </TabsTrigger>
                    </Show>
                </TabsList>
                <GlyphPickerRemove />
            </GlyphPickerHeader>

            {/* Panels, at the tallest one's size */}
            <TabsPanels>
                {/* Emoji */}
                <TabsContent value="emoji">
                    <GlyphPickerEmojis>
                        <GlyphPickerSearch>
                            <EmojiPickerSearch autofocus />
                            <EmojiPickerSkinToneSelector
                                render={(attributes) => (
                                    <Button {...attributes} variant="outline" isIconOnly />
                                )}
                            />
                        </GlyphPickerSearch>
                        <EmojiPickerContent />
                        <EmojiPickerCategories />
                    </GlyphPickerEmojis>
                </TabsContent>

                {/* Icons */}
                <TabsContent value="icons">
                    <GlyphPickerIcons>
                        <GlyphPickerSearch>
                            <IconPickerSearch autofocus />
                            <GlyphPickerColor>
                                <GlyphPickerColorTrigger />
                                <GlyphPickerColorContent />
                            </GlyphPickerColor>
                        </GlyphPickerSearch>
                        <IconPickerContent />
                        <IconPickerCategories />
                    </GlyphPickerIcons>
                </TabsContent>

                {/* Image */}
                <TabsContent value="upload">
                    <GlyphPickerUpload limits={{ accept: IMAGE_TYPES }} />
                </TabsContent>
            </TabsPanels>
        </Tabs>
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
            aria-label={locale().render(t.context("label")`Color`)}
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
                aria-label={locale().render(t.context("label")`Color`)}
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
function useGlyphPicker(): GlyphPickerState {
    const picker = useContext(GlyphPickerContext);
    if (picker === null) {
        throw new TypeError("glyph picker parts need a glyph picker around them");
    }

    return picker;
}
