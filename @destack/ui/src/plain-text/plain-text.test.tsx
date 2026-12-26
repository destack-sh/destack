import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { markup, render } from "@destack/view/test";
import { PlainText } from "./index.ts";

test("draw paragraphs, quoted replies and addresses", () => {
    const { container } = render(() => (
        <PlainText
            text={[
                "Hi Nora,\r\nsee https://example.org/a_(b)?c=1 " +
                    "(or https://example.org/a_(b)). Or ask mara@example.org!",
                "",
                "<b>Mara</b>",
                "> Which one?",
                "> > The first.",
                ">",
                "> Fine.",
            ].join("\n")}
        />
    ));
    flush();

    expect(markup(container)).toBe(
        [
            '<div data-slot="prose"><p>Hi Nora,<br>see ',
            '<a href="https://example.org/a_(b)?c=1" target="_blank" rel="noopener noreferrer">',
            "https://example.org/a_(b)?c=1</a> (or ",
            '<a href="https://example.org/a_(b)" target="_blank" rel="noopener noreferrer">',
            "https://example.org/a_(b)</a>). Or ask ",
            '<a href="mailto:mara@example.org">mara@example.org</a>!</p>',
            "<p>&lt;b&gt;Mara&lt;/b&gt;</p>",
            "<blockquote><p>Which one?</p><blockquote><p>The first.</p></blockquote>",
            "<p>Fine.</p></blockquote></div>",
        ].join(""),
    );
});

test("draw hostile text in time, its quotations at most five deep", () => {
    // read long runs that end no address, and marks without end
    const length = 200_000;
    const texts = [
        "a".repeat(length),
        `${"a".repeat(length)}@`,
        "a@".repeat(length),
        "http://".repeat(length),
        `https://example.org${".".repeat(length)}`,
        `mara@example.org${".".repeat(length)}`,
        ".".repeat(length),
        `${"> ".repeat(length / 2)}end`,
        ">".repeat(length),
    ];
    const drawn = texts.map((text) => {
        const { container } = render(() => <PlainText text={text} />);
        flush();

        return [
            container.querySelectorAll("a").length,
            container.querySelectorAll("blockquote").length,
            container.textContent.length,
        ];
    });

    // draw each once, a deep line within the last quotation
    expect(drawn).toEqual([
        [0, 0, length],
        [0, 0, length + 1],
        [0, 0, 2 * length],
        [1, 0, 7 * length],
        [1, 0, 19 + length],
        [1, 0, 16 + length],
        [0, 0, length],
        [0, 5, 3],
        [0, 5, 0],
    ]);
});
