import { type TextBlock, TextValue } from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, useContext, useEnvironment } from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { NESTED_INDENT, TextLine, TextVoid } from "./flow.tsx";

/** The styles of contents blocks. */
const styles = style.create({
    // the headings in small type, one per row
    contents: {
        display: "grid",
        gap: 0,
        listStyleType: "none",
        paddingInlineStart: 0,
        fontSize: "0.875em",
    },
    contentsItem: (level: number) => ({
        paddingInlineStart: `calc(${String(level - 1)} * ${NESTED_INDENT})`,
    }),
    // an entry, muted and underlined
    contentsLink: {
        paddingBlock: 0,
        paddingInline: 0,
        border: "none",
        background: "none",
        color: {
            default: color.mutedForeground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
        font: "inherit",
        textAlign: "start",
        textDecorationLine: "underline",
        textDecorationColor: color.border,
        textUnderlineOffset: "0.2em",
        cursor: "pointer",
    },
});

/** Render the text's headings as links that scroll to them. */
export function TextContentsBlock(properties: TextBlockProperties): JSX.Element {
    // read the headings
    const { blocks, isOpen, open } = useContext(TextContext);
    const environment = useEnvironment();
    const headings = createMemo(() => headingsOf(blocks(), []));

    // open the toggles around a heading, then scroll to it
    const show = (heading: Heading, element: HTMLElement) => {
        for (const each of heading.path.filter((block) => !isOpen(block))) {
            open(each, true);
        }
        void environment.display.frame().then(() => {
            const root = element.closest("[data-slot=prose]");
            const selector = `[data-heading="${CSS.escape(heading.block.key)}"]`;
            root?.querySelector(selector)?.scrollIntoView({ block: "start", behavior: "smooth" });
        });
    };

    return (
        <TextVoid block={properties.block}>
            <ul {...style.attrs(styles.contents)}>
                <For each={headings()} keyed={({ block }) => block.key}>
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
