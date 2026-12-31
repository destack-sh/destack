import type { Message } from "@destack/locale";
import * as style from "@destack/style";
import { weight } from "@destack/theme/tokens.stylex";
import { type JSX, useLocale } from "@destack/view";

/** What stands around bold words, as in Markdown. */
const BOLD = "**";

/** Render a message in the reader's language, its words between ** bold. */
export function Rich(properties: { readonly message: Message }): JSX.Element {
    // split the message at the marks, every second run bold
    const locale = useLocale();
    const runs = () => locale().render(properties.message).split(BOLD);

    return (
        <>
            {runs().map((run, index) =>
                index % 2 === 1 ? <b {...style.attrs(styles.bold)}>{run}</b> : run,
            )}
        </>
    );
}

/** The styles of a message. */
const styles = style.create({
    bold: { fontWeight: weight.bold },
});
