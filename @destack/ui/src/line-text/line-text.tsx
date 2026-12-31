import type { Search } from "@destack/db";
import { type MarkdownLine, TITLE_LINE } from "@destack/object";
import * as style from "@destack/style";
import { color, font, radius, weight } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, Show, useContext } from "@destack/view";
import { Highlight, SearchContext } from "../highlight/index.ts";

/** The styles of a line of text. */
const styles = style.create({
    // set code as prose does, without making the line taller
    code: {
        paddingInline: "0.3em",
        borderRadius: radius[1],
        backgroundColor: color.muted,
        fontFamily: font.code,
        fontSize: "0.9em",
        lineHeight: 1,
    },
    // set the title of a linked object apart, as the whole line is often a link itself
    link: {
        fontWeight: weight.medium,
    },
});

/** The properties of a line of text. */
export interface LineTextProperties {
    /** The text as written, such as an object's title. */
    readonly text: string;
    /** The marks it allows, a title's by default. */
    readonly line?: MarkdownLine;
    /** The search whose matches it highlights, the one around by default. */
    readonly search?: Search | undefined;
}

/** Render one line of text with the marks it allows, such as the code in an object's title. */
export function LineText(properties: LineTextProperties): JSX.Element {
    // mark by its own search, else by the one around
    const context = useContext(SearchContext);
    const search = () => {
        const nearest = properties.search ?? context?.();

        return nearest === undefined || nearest.isEmpty ? undefined : nearest;
    };
    const spans = createMemo(() => (properties.line ?? TITLE_LINE).spans(properties.text));

    return (
        <For each={spans()} keyed={false}>
            {(span) => {
                // read the span's text and whether it is code
                const text = () => {
                    const shown = span();

                    return "text" in shown ? shown.text : "";
                };
                const isCode = () => {
                    const shown = span();

                    return "text" in shown && shown.marks?.["code"] !== undefined;
                };
                const isLink = () => {
                    const shown = span();

                    return "text" in shown && shown.marks?.["link"] !== undefined;
                };
                const words = () => (
                    <Show when={search()} fallback={text()}>
                        {(nearest) => <Highlight text={text()} search={nearest()} />}
                    </Show>
                );

                return (
                    <Show
                        when={isCode()}
                        fallback={
                            <Show when={isLink()} fallback={words()}>
                                <span data-slot="line-text-link" {...style.attrs(styles.link)}>
                                    {words()}
                                </span>
                            </Show>
                        }
                    >
                        <code data-slot="line-text-code" {...style.attrs(styles.code)}>
                            {words()}
                        </code>
                    </Show>
                );
            }}
        </For>
    );
}
