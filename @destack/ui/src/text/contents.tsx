import { type TextBlock, TextValue } from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { t } from "@destack/locale";
import { createMemo, For, type JSX, useContext, useEnvironment, useLocale } from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { NESTED_INDENT, TextLine, TextVoid } from "./flow.tsx";

/** The styles of contents blocks. */
const styles = style.create({
    // the headings on a thin rule, one quiet row each
    contents: {
        display: "grid",
        gap: 0,
        marginBlock: 0,
        paddingInlineStart: space[2],
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
        listStyleType: "none",
        fontSize: "0.875em",
        lineHeight: 1.5,
    },
    contentsItem: (level: number) => ({
        paddingInlineStart: `calc(${String(level - 1)} * ${NESTED_INDENT})`,
    }),
    // an entry, muted until hovered
    contentsLink: {
        display: "block",
        width: "100%",
        paddingBlock: `calc(${space[1]} / 2)`,
        paddingInline: space[2],
        border: "none",
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
        color: {
            default: color.mutedForeground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
        font: "inherit",
        textAlign: "start",
        cursor: "pointer",
    },
    // the hint without headings
    contentsEmpty: {
        paddingBlock: `calc(${space[1]} / 2)`,
        paddingInline: space[2],
        color: color.mutedForeground,
    },
});

/** Render the text's headings as links that scroll to them. */
export function TextContentsBlock(properties: TextBlockProperties): JSX.Element {
    // read the headings
    const { blocks, isOpen, open } = useContext(TextContext);
    const environment = useEnvironment();
    const locale = useLocale();
    const headings = createMemo(() => headingsOf(blocks(), []));

    // open the toggles around a heading, then scroll to it
    const show = (heading: Heading, element: HTMLElement) => {
        for (const each of heading.path.filter((block) => !isOpen(block))) {
            open(each, true);
        }
        environment.display
            .frame()
            .then(() => {
                const root = element.closest("[data-slot=prose]");
                const selector = `[data-heading="${CSS.escape(heading.block.key)}"]`;
                root?.querySelector(selector)?.scrollIntoView({
                    block: "start",
                    behavior: "smooth",
                });
            })
            .catch(reportError);
    };

    return (
        <TextVoid block={properties.block}>
            {/* Headings, else a hint to add some */}
            <nav aria-label={locale().render(t.context("label")`Table of contents`)}>
                <ul {...style.attrs(styles.contents)}>
                    <For
                        each={headings()}
                        keyed={({ block }) => block.key}
                        fallback={
                            <li {...style.attrs(styles.contentsEmpty)}>
                                {locale().render(t`Add headings to list them here.`)}
                            </li>
                        }
                    >
                        {(heading) => (
                            <li {...style.attrs(styles.contentsItem(heading().level))}>
                                <button
                                    type="button"
                                    {...style.attrs(styles.contentsLink)}
                                    onClick={(event) => show(heading(), event.currentTarget)}
                                >
                                    <TextLine block={heading().block} element={null} />
                                </button>
                            </li>
                        )}
                    </For>
                </ul>
            </nav>
        </TextVoid>
    );
}

/** A heading in the table of contents: its block, level and ancestors. */
interface Heading {
    /** The heading's block. */
    readonly block: TextBlock;
    /** The level, one the largest. */
    readonly level: number;
    /** The ancestor blocks, outermost first. */
    readonly path: readonly TextBlock[];
}

/** List the headings in blocks, in order, with their ancestors. */
function headingsOf(blocks: readonly TextBlock[], path: readonly TextBlock[]): Heading[] {
    return blocks.flatMap((block) => {
        const heading = block.type === "heading" ? TextValue.heading.parse(block.value) : undefined;

        return [
            ...(heading === undefined ? [] : [{ block, level: heading.level, path }]),
            ...headingsOf(block.blocks, [...path, block]),
        ];
    });
}
