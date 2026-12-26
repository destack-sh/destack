import type { TextSpan } from "@destack/object";
import * as style from "@destack/style";
import { createMemo, For, type JSX, Show } from "@destack/view";
import { Prose, type ProseSize } from "../prose/index.ts";
import { TextInline } from "../text/span.tsx";
import "../prose/prose.css";

/**
 * A web or email address within a text, without the punctuation that ends its sentence.
 *
 * An email's name starts where no such character is before it, and has at most the 64 of RFC 5321.
 * So a long run without an `@` is read once.
 */
const ADDRESS =
    /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]']|(?<![\w.+-])[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/giu;

/** The mark that starts a quoted line, with the space after it. */
const QUOTE = /^> ?/u;

/** Every mark that starts a line. */
const QUOTES = /^(?:> ?)+/u;

/** The most quotations drawn within each other, as each takes 20px of a phone's 350px. */
const MAX_DEPTH = 5;

/** The styles of plain text. */
const styles = style.create({
    // keep the line breaks and the spaces as written
    paragraph: {
        whiteSpace: "pre-wrap",
    },
});

/** One block of a plain text: a paragraph's lines, or a quotation's without their marks. */
interface PlainBlock {
    /** What the block is. */
    readonly kind: "paragraph" | "quote";
    /** Its lines, joined. */
    readonly text: string;
}

/** Render a text without markup: its paragraphs, its quoted lines and its addresses as links. */
export function PlainText(properties: {
    /** The text as written, such as an email's. */
    readonly text: string;
    /** The size of the text, base by default. */
    readonly size?: ProseSize;
}): JSX.Element {
    return (
        <Prose size={properties.size ?? "base"}>
            <PlainBlocks text={properties.text} depth={0} />
        </Prose>
    );
}

/** Render the blocks of a text, those of a quotation within it. */
function PlainBlocks(properties: {
    /** The text. */
    readonly text: string;
    /** How many quotations it is in. */
    readonly depth: number;
}): JSX.Element {
    const blocks = createMemo(() => blocksOf(properties.text, properties.depth < MAX_DEPTH));

    return (
        <For each={blocks()} keyed={false}>
            {(block) => (
                <Show
                    when={block().kind === "quote"}
                    fallback={
                        <p {...style.attributes(styles.paragraph)}>
                            <For each={spansOf(block().text)}>
                                {(span) => <TextInline span={span} />}
                            </For>
                        </p>
                    }
                >
                    <blockquote>
                        <PlainBlocks text={block().text} depth={properties.depth + 1} />
                    </blockquote>
                </Show>
            )}
        </For>
    );
}

/** Split a text into its paragraphs and quotations, or into paragraphs alone without any marks. */
function blocksOf(text: string, isQuoting: boolean): PlainBlock[] {
    // gather the lines of each block
    const blocks: { readonly kind: PlainBlock["kind"]; readonly lines: string[] }[] = [];
    let isApart = true;
    for (const written of text.split(/\r\n|\r|\n/u)) {
        const kind = isQuoting && QUOTE.test(written) ? "quote" : "paragraph";
        const line = written.replace(isQuoting ? QUOTE : QUOTES, "");
        const last = blocks.at(-1);

        // end a paragraph at an empty line
        if (kind === "paragraph" && line.trim() === "") {
            isApart = true;
        }
        // go on with a block of the same kind
        else if (last?.kind === kind && !isApart) {
            last.lines.push(line);
        }
        // start the next block
        else {
            blocks.push({ kind, lines: [line] });
            isApart = false;
        }
    }

    return blocks.map(({ kind, lines }) => ({ kind, text: lines.join("\n").trimEnd() }));
}

/** Add the ")" after an address that closes a "(" within it, as in the address of an article. */
function closed(address: string, next: string | undefined): string {
    const opened = address.split("(").length - address.split(")").length;

    return next === ")" && opened > 0 ? `${address})` : address;
}

/** Split a paragraph at its addresses, each a link. */
function spansOf(text: string): TextSpan[] {
    // take the words before each address, then the address
    let end = 0;
    const spans = [...text.matchAll(ADDRESS)].flatMap((match): TextSpan[] => {
        // link the address to its site or to a new email
        const address = closed(match[0], text[match.index + match[0].length]);
        const before = text.slice(end, match.index);
        end = match.index + address.length;
        const href = /^https?:/iu.test(address) ? address : `mailto:${address}`;

        return [
            ...(before === "" ? [] : [{ text: before }]),
            { text: address, marks: { link: { href } } },
        ];
    });

    return end === text.length ? spans : [...spans, { text: text.slice(end) }];
}
