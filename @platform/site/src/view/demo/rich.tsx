import type { Message } from "@destack/locale";
import * as style from "@destack/style";
import { weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";

/** What stands around bold words, as in Markdown. */
const BOLD = "**";

/** The punctuation that stays on the line of the argument before it. */
const PUNCTUATION = /^[,.:;]/u;

/** Render a message in the reader's language: each argument by its name, words between ** bold. */
export function Rich(properties: {
    readonly message: Message;
    readonly children: (name: string) => JSX.Element;
}): JSX.Element {
    // move the punctuation after an argument to the argument
    const locale = useLocale();
    const parts = () =>
        locale()
            .renderToParts(properties.message)
            .map((part, index, all) => {
                // read the punctuation the text after an argument starts with
                const text = part.kind === "argument" ? all[index + 1] : part;
                const written = text?.kind === "text" ? text.text : "";
                const mark = index === 0 && part.kind === "text" ? "" : punctuationOf(written);

                return part.kind === "argument"
                    ? { kind: part.kind, name: part.name, mark }
                    : { kind: part.kind, text: written.slice(mark.length) };
            });

    return (
        <For each={parts()}>
            {(part) =>
                part.kind === "argument" ? (
                    <span {...style.attrs(styles.argument)}>
                        {properties.children(part.name)}
                        {part.mark}
                    </span>
                ) : (
                    <Bold text={part.text} />
                )
            }
        </For>
    );
}

/** Read the punctuation a text starts with. */
function punctuationOf(written: string): string {
    return PUNCTUATION.exec(written)?.[0] ?? "";
}

/** Render a text with the words between ** bold. */
function Bold(properties: { readonly text: string }) {
    return properties.text
        .split(BOLD)
        .map((run, index) => (index % 2 === 1 ? <b {...style.attrs(styles.bold)}>{run}</b> : run));
}

/** The styles of a message. */
const styles = style.create({
    argument: { whiteSpace: "nowrap" },
    bold: { fontWeight: weight.bold },
});
