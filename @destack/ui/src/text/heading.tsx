import { nth } from "@destack/schema";
import { TextBlock, TextValue } from "@destack/object";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useContext, useLocale } from "@destack/view";
import { indicator } from "../disclosure/indicator.tsx";
import { Icon } from "../icon/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { HEADINGS, TextFlow, type TextElement, TextLine, textStyles } from "./flow.tsx";

/** The styles of heading blocks. */
const styles = style.create({
    // a line with a caret that opens and closes its nested blocks
    toggle: {
        display: "flex",
        alignItems: "baseline",
        gap: space[1],
    },
    toggleText: {
        flexGrow: 1,
        minWidth: 0,
    },
    toggleButton: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        inlineSize: "1.25em",
        blockSize: "1.25em",
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[1],
        background: "none",
        color: color.mutedForeground,
        userSelect: "none",
    },
});

/** Render a heading by level; a toggle heading folds its nested blocks. */
export function TextHeadingBlock(properties: TextBlockProperties): JSX.Element {
    const heading = () => TextValue.heading.parse(properties.block.value);
    const element = () => nth(HEADINGS, heading().level - 1);

    return (
        <Show
            when={heading().isToggle}
            fallback={
                <>
                    <TextLine block={properties.block} element={element()} />
                    <Show when={properties.block.blocks.length > 0}>
                        <div
                            dir={TextBlock.direction([properties.block])}
                            {...style.attrs(textStyles.nested)}
                        >
                            <TextFlow blocks={properties.block.blocks} />
                        </div>
                    </Show>
                </>
            }
        >
            <Toggle block={properties.block} element={element()} />
        </Show>
    );
}

/** Render a toggle line. */
export function TextToggleBlock(properties: TextBlockProperties): JSX.Element {
    return <Toggle block={properties.block} element="p" />;
}

/** Render a line with a caret that opens and closes its nested blocks. */
function Toggle(properties: {
    /** The block. */
    readonly block: TextBlock;
    /** The text element. */
    readonly element: TextElement;
}): JSX.Element {
    // read whether the toggle is open
    const { isOpen, open } = useContext(TextContext);
    const locale = useLocale();
    const isShown = () => isOpen(properties.block);

    return (
        <>
            {/* Caret and text */}
            <div dir={TextBlock.direction([properties.block])} {...style.attrs(styles.toggle)}>
                <button
                    type="button"
                    data-decoration=""
                    contenteditable="false"
                    aria-expanded={isShown() ? "true" : "false"}
                    aria-label={locale().render(
                        isShown() ? t.context("action")`Hide` : t.context("action")`Show`,
                    )}
                    onClick={() => open(properties.block, !isShown())}
                    {...style.attrs(styles.toggleButton)}
                >
                    <span {...style.attrs(indicator.base, isShown() && indicator.open)}>
                        <Icon icon="chevron-right" />
                    </span>
                </button>
                <TextLine
                    block={properties.block}
                    element={properties.element}
                    xstyle={styles.toggleText}
                />
            </div>

            {/* Nested blocks, while open */}
            <Show when={isShown()}>
                <div
                    dir={TextBlock.direction([properties.block])}
                    {...style.attrs(textStyles.nested)}
                >
                    <TextFlow blocks={properties.block.blocks} />
                </div>
            </Show>
        </>
    );
}
