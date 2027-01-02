import * as style from "@destack/style";

/** The styles of text that is cut after some lines. */
const styles = style.create({
    clamp: (lines: number) => ({
        display: "-webkit-box",
        overflow: "hidden",
        // start where the row does, as the text's own direction would choose its side
        textAlign: style.firstThatWorks("match-parent", "-webkit-match-parent"),
        unicodeBidi: "plaintext",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: lines,
    }),
});

/** Cut text at the end of a number of lines, in the text's own direction. */
export const clamp = styles.clamp;
