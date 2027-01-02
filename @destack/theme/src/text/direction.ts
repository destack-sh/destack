import * as style from "@destack/style";

/** Lines of text in their own direction. */
export const direction = style.create({
    // start where the row does, such as beside an icon or in a cell
    row: {
        textAlign: style.firstThatWorks("match-parent", "-webkit-match-parent"),
        unicodeBidi: "plaintext",
    },
});
