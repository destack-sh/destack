import type { TextSpan } from "@destack/object";
import * as style from "@destack/style";
import { createMemo, For, type JSX, Show } from "@destack/view";
import { Prose, type ProseSize } from "../prose/index.ts";
import { TextInline } from "../text/span.tsx";
import "../prose/prose.css";

/** A web or email address within a text, without the punctuation that ends its sentence. */
const ADDRESS = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]']|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu;

/** The mark that starts a quoted line, with the space after it. */
const QUOTE = /^> ?/u;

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
            <PlainBlocks text={properties.text} />
        </Prose>
    );
}

/** Render the blocks of a text, a quotation's within it. */
function PlainBlocks(properties: {
    /** The text. */
    readonly text: string;
}): JSX.Element {
    const blocks = createMemo(() => blocksOf(properties.text));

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
                        <PlainBlocks text={block().text} />
                    </blockquote>
                </Show>
            )}
        </For>
    );
}

/** Split a text into its paragraphs and quotations, at empty lines and at quote marks. */
function blocksOf(text: string): PlainBlock[] {
    // gather the lines of each block
    const blocks: { readonly kind: PlainBlock["kind"]; readonly lines: string[] }[] = [];
    let isApart = true;
    for (const line of text.split(/\r\n|\r|\n/u)) {
        const kind = QUOTE.test(line) ? "quote" : "paragraph";
        const last = blocks.at(-1);

        // end a paragraph at an empty line
        if (line.trim() === "") {
            isApart = true;
        }
        // go on with a block of the same kind
        else if (last?.kind === kind && !isApart) {
            last.lines.push(line.replace(QUOTE, ""));
        }
        // start the next block
        else {
            blocks.push({ kind, lines: [line.replace(QUOTE, "")] });
            isApart = false;
        }
    }

    return blocks.map(({ kind, lines }) => ({ kind, text: lines.join("\n").trimEnd() }));
}

/** Split a paragraph at its addresses, each a link. */
function spansOf(text: string): TextSpan[] {
    // take the words before each address, then the address
    let end = 0;
    const spans = [...text.matchAll(ADDRESS)].flatMap((match): TextSpan[] => {
        // link the address to its site or to a new email
        const [address] = match;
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
