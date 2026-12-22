import type { TextSpan } from "./mark.ts";

/** How a line writes each mark it may allow, the marked text in a group of the mark's name. */
const MARKS = {
    // a run of backticks up to the next run of its length, as Markdown reads it
    code: "(?<!`)(?<fence>`+)(?!`)(?<code>.+?)(?<!`)\\k<fence>(?!`)",
} as const;

/** One line of text with some Markdown marks, all other syntax staying as written. */
export class MarkdownLine {
    /** The marks it allows. */
    readonly #allowed: readonly (keyof typeof MARKS)[];
    /** The writing of any of them. */
    readonly #pattern: RegExp;

    /** Allow some marks. */
    constructor(allowed: readonly (keyof typeof MARKS)[]) {
        this.#allowed = allowed;
        this.#pattern = new RegExp(allowed.map((mark) => MARKS[mark]).join("|") || "(?!)", "dgu");
    }

    /** Read a line's text with its marks. */
    spans(text: string): readonly TextSpan[] {
        return this.#pieces(text).map(({ text: shown, mark }) =>
            mark === undefined ? { text: shown } : { text: shown, marks: { [mark]: true } },
        );
    }

    /** Find the offset in a line as written of an offset in its plain text. */
    offset(text: string, plain: number): number {
        // find the piece the offset is in, the earlier one between two
        let before = 0;
        for (const piece of this.#pieces(text)) {
            if (plain <= before + piece.text.length) {
                return piece.start + plain - before;
            }
            before += piece.text.length;
        }

        return text.length;
    }

    /** Read a line's text without the syntax of its marks, for labels and tab titles. */
    plain(text: string): string {
        return this.spans(text)
            .map((span) => ("text" in span ? span.text : ""))
            .join("");
    }

    /** Split a line into its marked texts and the text between them. */
    #pieces(text: string): readonly LinePiece[] {
        // take each marked text, and what is before it
        const pieces: LinePiece[] = [];
        let last = 0;
        for (const match of text.matchAll(this.#pattern)) {
            if (match.index > last) {
                pieces.push({ text: text.slice(last, match.index), start: last });
            }
            const marked = this.#allowed.flatMap((mark): LinePiece[] => {
                const range = match.indices?.groups?.[mark];

                return range === undefined ? [] : [{ ...unpadded(text, ...range), mark }];
            });
            pieces.push(...marked);
            last = match.index + match[0].length;
        }

        return last < text.length ? [...pieces, { text: text.slice(last), start: last }] : pieces;
    }
}

/** A run of a line's text with one mark or none. */
interface LinePiece {
    /** The text as shown. */
    readonly text: string;
    /** The offset in the line where the text starts. */
    readonly start: number;
    /** The mark, absent for none. */
    readonly mark?: keyof typeof MARKS;
}

/** The line a title is, which marks code such as the name of a function. */
export const TITLE_LINE = new MarkdownLine(["code"]);

/** Take off one space on each side, which sets a backtick in code apart from its fence. */
function unpadded(line: string, start: number, end: number): LinePiece {
    const code = line.slice(start, end);
    const isPadded = /^ .*[^ ].* $/u.test(code);

    return isPadded ? { text: code.slice(1, -1), start: start + 1 } : { text: code, start };
}
