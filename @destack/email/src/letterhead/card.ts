import type { MailContent } from "./content.ts";
import { MailMarkup } from "./markup.ts";
import { MAIL_FONTS, MAIL_PALETTE } from "./palette.ts";

/** The colors of an email by day, which its styles write inline. */
const { light } = MAIL_PALETTE;

/** The start of a table that only lays out, which mail programs read for its spacing. */
const TABLE = '<table role="presentation" cellpadding="0" cellspacing="0"';

/** The font and the color of each text in a card. */
export const MAIL_STYLES = {
    /** A title. */
    title: { font: `500 34px/1.12 ${MAIL_FONTS.serif}`, color: light.text },
    /** A paragraph. */
    text: { font: `400 16px/1.5 ${MAIL_FONTS.sans}`, color: light.text },
    /** A paragraph that only explains. */
    muted: { font: `400 15px/1.5 ${MAIL_FONTS.sans}`, color: light.muted },
    /** The title of an entry in a list. */
    entry: { font: `600 16px/1.4 ${MAIL_FONTS.sans}`, color: light.text },
    /** The label of a button. */
    button: { font: `600 15px/20px ${MAIL_FONTS.sans}`, color: light.solidText },
} as const;

/** One block of a card, from the top. */
export type MailBlock =
    /** A text: the title, a paragraph, or one that only explains. */
    | { readonly kind: "title" | "text" | "muted"; readonly text: string }
    /** The words somebody wrote, in a box. */
    | { readonly kind: "quote"; readonly text: string }
    /** An entry of a list: its title, which links its object, and a line below. */
    | {
          readonly kind: "entry";
          readonly title: string;
          readonly text: string;
          readonly url: URL;
      }
    /** The button. */
    | { readonly kind: "button"; readonly title: string; readonly url: URL };

/** The card of an email, which writes the same blocks as HTML and as text. */
export class MailCard {
    /** The blocks, from the top. */
    readonly #blocks: readonly MailBlock[];

    /** Create a card of blocks, refusing one without any. */
    constructor(blocks: readonly MailBlock[]) {
        if (blocks.length === 0) {
            throw new TypeError("a card has at least one block");
        }
        this.#blocks = blocks;
    }

    /** Write the card below a subject, in the language of its blocks. */
    write(heading: Pick<MailContent, "subject" | "preview" | "locale">): MailContent {
        return {
            ...heading,
            html: this.#blocks.map((block, index) => writeHtml(block, index === 0)).join(""),
            text: this.#blocks.map(writeText).join("\n\n"),
        };
    }
}

/** Write a block as text, with the address after what links it. */
function writeText(block: MailBlock): string {
    switch (block.kind) {
        case "title":
        case "text":
        case "muted":
        case "quote":
            return block.text;
        case "entry":
            return `${block.title}\n${block.text}\n${block.url.href}`;
        case "button":
            return `${block.title}:\n${block.url.href}`;
    }
}

/** Write a block as a row of the card, the first further from the header. */
function writeHtml(block: MailBlock, isFirst: boolean): string {
    const top = isFirst ? 32 : 0;
    switch (block.kind) {
        case "title":
            return row(
                [top, 14],
                `<h1 ${attributes("title", "text title")}>${MailMarkup.escape(block.text)}</h1>`,
            );
        case "text":
            return row([top, 20], paragraph("text", block.text));
        case "muted":
            return row([top, 6], paragraph("muted", block.text));
        // write each line of the words as a paragraph, an empty one with a space for its height
        case "quote":
            return row(
                [top, 20],
                box(
                    block.text
                        .split("\n")
                        .map((line) => paragraph("text", line === "" ? "\u00A0" : line))
                        .join(""),
                ),
            );
        case "entry": {
            const title = link(block.url, block.title);

            return row(
                [top, 0],
                rule(
                    `<p ${attributes("entry", "text")}>${title}</p>${paragraph("muted", block.text)}`,
                ),
            );
        }
        case "button":
            return row([isFirst ? top : 16, 16], button(block.url, block.title));
    }
}

/** Write a row of the card with the room above and below, in pixels. */
function row([above, below]: readonly [number, number], content: string): string {
    return `<tr><td class="row" style="padding:${above}px 44px ${below}px">${content}</td></tr>`;
}

/** Write a paragraph. */
function paragraph(style: "text" | "muted", text: string): string {
    return `<p ${attributes(style, style)}>${MailMarkup.escape(text)}</p>`;
}

/** Write a box around words. */
function box(content: string): string {
    const style = `padding:14px 16px;border:1px solid ${light.line};border-radius:8px`;

    return `${TABLE} width="100%"><tbody><tr><td class="line" style="${style}">${content}</td></tr></tbody></table>`;
}

/** Write a line above an entry. */
function rule(content: string): string {
    const style = `padding:13px 0;border-top:1px solid ${light.line}`;

    return `${TABLE} width="100%"><tbody><tr><td class="line" style="${style}">${content}</td></tr></tbody></table>`;
}

/** Write a button that links an address. */
function button(url: URL, title: string): string {
    // style the whole cell as the link
    const { font, color } = MAIL_STYLES.button;
    const style = `display:block;padding:11px 20px;font:${font};color:${color};text-decoration:none`;
    const cell = `background-color:${light.solid};border-radius:8px`;

    return `${TABLE}><tbody><tr><td style="${cell}"><a href="${MailMarkup.escape(url.href)}" style="${style}">${MailMarkup.escape(title)}</a></td></tr></tbody></table>`;
}

/** Write a link that looks like the text around it. */
function link(url: URL, title: string): string {
    return `<a href="${MailMarkup.escape(url.href)}" style="color:inherit;text-decoration:none">${MailMarkup.escape(title)}</a>`;
}

/** Write the attributes of a text. */
function attributes(style: keyof typeof MAIL_STYLES, name: string): string {
    const { font, color } = MAIL_STYLES[style];

    return `class="${name}" style="margin:0;font:${font};color:${color}"`;
}
