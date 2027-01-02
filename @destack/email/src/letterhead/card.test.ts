import { LocaleTag } from "@destack/locale";
import { expect, test } from "@destack/test";
import { MailCard, type MailBlock } from "./card.ts";
import { MailMarkup } from "./markup.ts";

/** An address with a character that HTML escapes. */
const url = new URL("https://example.test/object?a=1&b=2");

/** One block of each kind, with markup in every text. */
const BLOCKS: readonly MailBlock[] = [
    { kind: "muted", text: "Ada <ada> commented" },
    { kind: "title", text: "Translate & publish" },
    { kind: "text", text: "Wants to <b>view</b> tasks" },
    { kind: "quote", text: "First line\n\nSecond <i>line</i>" },
    { kind: "entry", title: "Draw <emblems>", text: "Claude mentioned you", url },
    { kind: "button", title: "Open", url },
];

test("write every block as text and as markup", () => {
    const heading = { subject: "Translate", preview: "First line", locale: LocaleTag.parse("en") };
    const { html, text, ...rest } = new MailCard(BLOCKS).write(heading);

    // take the markup that the letterhead requires
    MailMarkup.require(html);

    // show the same words in both, and link the address twice
    const words = [...html.matchAll(/>([^<]+)</gu)].map(([, word]) => word);
    const links = [...html.matchAll(/href="([^"]*)"/gu)].map(([, address]) => address);
    expect({ rest, text, words, links }).toEqual({
        rest: heading,
        text: `Ada <ada> commented

Translate & publish

Wants to <b>view</b> tasks

First line

Second <i>line</i>

Draw <emblems>
Claude mentioned you
https://example.test/object?a=1&b=2

Open:
https://example.test/object?a=1&b=2`,
        words: [
            "Ada &lt;ada&gt; commented",
            "Translate &amp; publish",
            "Wants to &lt;b&gt;view&lt;/b&gt; tasks",
            "First line",
            "\u00A0",
            "Second &lt;i&gt;line&lt;/i&gt;",
            "Draw &lt;emblems&gt;",
            "Claude mentioned you",
            "Open",
        ],
        links: [
            "https://example.test/object?a=1&amp;b=2",
            "https://example.test/object?a=1&amp;b=2",
        ],
    });
});

test("refuse a card without blocks", () => {
    expect(() => new MailCard([])).toThrow("a card has at least one block");
});
