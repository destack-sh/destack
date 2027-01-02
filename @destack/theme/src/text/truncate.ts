import * as style from "@destack/style";

/** The styles of text that is cut. */
const styles = style.create({
    truncate: {
        overflow: "hidden",
        // start where the row does, as the text's own direction would choose its side
        textAlign: style.firstThatWorks("match-parent", "-webkit-match-parent"),
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
});

/** Cut text at the end of one line, in the text's own direction. */
export const truncate = styles.truncate;
