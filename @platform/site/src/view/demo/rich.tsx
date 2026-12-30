import type { Message } from "@destack/locale";
import * as style from "@destack/style";
import { weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";

/** What stands around bold words, as in Markdown. */
const BOLD = "**";

/** Render a message in the reader's language: each argument by its name, words between ** bold. */
export function Rich(properties: {
    readonly message: Message;
    readonly children: (name: string) => JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const parts = () => locale().renderToParts(properties.message);

    return (
        <For each={parts()}>
            {(part) =>
                part.kind === "argument" ? (
                    properties.children(part.name)
                ) : (
                    <Bold text={part.text} />
                )
            }
        </For>
    );
}

/** Render a text with the words between ** bold. */
function Bold(properties: { readonly text: string }) {
    return properties.text
        .split(BOLD)
        .map((run, index) => (index % 2 === 1 ? <b {...style.attrs(styles.bold)}>{run}</b> : run));
}

/** The styles of a message. */
const styles = style.create({ bold: { fontWeight: weight.bold } });
