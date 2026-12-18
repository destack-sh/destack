import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useContext } from "@destack/view";
import { Glyph } from "../glyph/index.ts";
import {
    GlyphPicker,
    GlyphPickerContent,
    GlyphPickerTabs,
    GlyphPickerTrigger,
} from "../glyph-picker/index.ts";
import { Popover } from "../popover/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextFlow, TextLine, textStyles } from "./flow.tsx";

/** The styles of quote blocks. */
const styles = style.create({
    // a callout: its icon, then its text and nested blocks
    callout: {
        display: "flex",
        gap: space[2],
        padding: space[3],
        borderRadius: radius[3],
        backgroundColor: color.muted,
    },
    // the icon, centred on the text's first line
    calloutIcon: {
        display: "flex",
        alignItems: "center",
        blockSize: "1lh",
        flexShrink: 0,
        userSelect: "none",
    },
    // the icon button that opens the icon picker
    calloutButton: {
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[1],
        background: {
            default: "none",
            ":hover": { default: null, [media.hover]: color.hover },
        },
        font: "inherit",
        cursor: "pointer",
    },
    calloutText: {
        flexGrow: 1,
        minWidth: 0,
    },
});

/** Render a quote: its text, then its nested blocks. */
export function TextQuoteBlock(properties: TextBlockProperties): JSX.Element {
    const { reveal } = useContext(TextContext);

    return (
        <blockquote {...style.attrs(reveal.isWaiting() && textStyles.marked)}>
            <TextLine block={properties.block} />
            <TextFlow blocks={properties.block.blocks} />
        </blockquote>
    );
}

/** Render a callout: its icon, text and nested blocks on its color. */
export function TextCalloutBlock(properties: TextBlockProperties): JSX.Element {
    // read the icon and color
    const { onValueChange } = useContext(TextContext);
    const callout = () => TextValue.callout.parse(properties.block.value);
    const tint = () => {
        const hue = callout().color;

        return hue === null ? null : textStyles.tinted(swatches[hue].tint);
    };

    return (
        <div data-framed="" {...style.attrs(styles.callout, tint())}>
            {/* Icon picker if the owner handles changes, else the icon */}
            <Show
                when={onValueChange()}
                fallback={
                    <Show when={callout().icon}>
                        {(icon) => (
                            <span
                                data-decoration=""
                                contenteditable="false"
                                {...style.attrs(styles.calloutIcon)}
                            >
                                <Glyph glyph={icon()} />
                            </span>
                        )}
                    </Show>
                }
            >
                {(handler) => (
                    <span
                        data-decoration=""
                        contenteditable="false"
                        {...style.attrs(styles.calloutIcon)}
                    >
                        <GlyphPicker
                            glyph={callout().icon ?? undefined}
                            onGlyphChange={(icon) =>
                                handler()(properties.block, { ...callout(), icon: icon ?? null })
                            }
                        >
                            <Popover>
                                <GlyphPickerTrigger xstyle={styles.calloutButton} />
                                <GlyphPickerContent>
                                    <GlyphPickerTabs />
                                </GlyphPickerContent>
                            </Popover>
                        </GlyphPicker>
                    </span>
                )}
            </Show>
            <div {...style.attrs(styles.calloutText)}>
                <TextLine block={properties.block} />
                <TextFlow blocks={properties.block.blocks} />
            </div>
        </div>
    );
}
