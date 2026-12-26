import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { markup, render } from "@destack/view/test";
import { PlainText } from "./index.ts";

test("draw paragraphs, quoted replies and addresses", () => {
    const { container } = render(() => (
        <PlainText
            text={[
                "Hi Nora,\r\nsee https://example.org/a_(b)?c=1. Or ask mara@example.org!",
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
            "https://example.org/a_(b)?c=1</a>. Or ask ",
            '<a href="mailto:mara@example.org">mara@example.org</a>!</p>',
            "<p>&lt;b&gt;Mara&lt;/b&gt;</p>",
            "<blockquote><p>Which one?</p><blockquote><p>The first.</p></blockquote>",
            "<p>Fine.</p></blockquote></div>",
        ].join(""),
    );
});
