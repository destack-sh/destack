import { Markdown } from "../markdown/index.ts";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Html } from "./html.ts";

test("read the text of an HTML email", () => {
    // read a newsletter with styles, a table, a list and entities
    const html = `<html><head><title>News</title><style>p { color: red }</style></head>
        <body><!-- <p>hidden</p> --><h1>This&nbsp;week</h1>
        <table><tr><td>One</td><td>&amp; two</td></tr><tr><td>1 &lt; 2 &#8364;&#x1F370;</td></tr></table>
        <ul><li>Tea</li><li><a href="https://example.org">Cake</a></li></ul>
        <p>Bye<br>Ada</p><script>alert("<p>no</p>")</script></body></html>`;

    expect(new Html(html).text()).toBe(
        "This week\n\nOne & two\n1 < 2 €🍰\n\n- Tea\n- Cake\n\nBye\nAda",
    );
});

test("read an HTML email that leaves out end tags", () => {
    // leave out the end of the head and of paragraphs, and cut off a comment
    const html = "<head><title>News</title><meta charset=utf-8><body><p>One<p>Two <!-- three";

    expect(new Html(html).text()).toBe("One\n\nTwo");
});

test("read the lines of an email that Gmail wrote", () => {
    // read a line per block, an empty line and a quote
    const html =
        '<div dir="ltr">Hi Ada,<div>see you.</div><div><br></div><div>Bob</div></div>' +
        "<blockquote><div>When?</div></blockquote>";

    expect(new Html(html).text()).toBe("Hi Ada,\nsee you.\n\nBob\n\nWhen?");
});

test("write an email from Markdown", () => {
    // write each kind of block, a nested list and special characters
    const markdown = [
        "## Move **in**",
        "Hi _Ada_ & [the <team>](https://example.org/?a=1&b=2),",
        "- Tea\n  1. Green\n  2. Black\n- Cake",
        "3. Third",
        "> When?",
        "```\n1 < 2\n```",
        "---",
    ].join("\n\n");
    const html = Html.of(Markdown.parse(markdown));

    expect([html.source, html.text()]).toEqual([
        '<h2 dir="ltr">Move <strong>in</strong></h2>' +
            '<p dir="ltr">Hi <em>Ada</em> &amp; <a href="https://example.org/?a=1&amp;b=2">the &lt;team&gt;</a>,</p>' +
            '<ul dir="ltr"><li>Tea<ol dir="ltr"><li>Green</li><li>Black</li></ol></li><li>Cake</li></ul>' +
            '<ol dir="ltr" start="3"><li>Third</li></ol><blockquote dir="ltr">When?</blockquote>' +
            "<pre><code>1 &lt; 2</code></pre><hr>",
        "Move in\n\nHi Ada & the <team>,\n\n- Tea\n\n- Green\n- Black\n\n- Cake\n\n- Third\n\nWhen?\n\n1 < 2",
    ]);
});

test("write blocks in their own direction", () => {
    // write a list by its first item with a letter, and a paragraph without letters
    const html = Html.of(Markdown.parse("# خطة\n\n- 1\n- خطة\n- Plan\n\n> Plan\n\n12:30"));

    expect(html.source).toBe(
        '<h1 dir="rtl">خطة</h1><ul dir="rtl"><li>1</li><li>خطة</li><li>Plan</li></ul>' +
            '<blockquote dir="ltr">Plan</blockquote><p>12:30</p>',
    );
});

test("link only addresses that lead outside the space", () => {
    // write links to outside, unsafe and inside addresses
    const addresses = [
        "https://example.org/",
        "http://example.org/",
        "mailto:ada@example.org",
        "tel:+41446681800",
        "javascript:alert(1)",
        "data:text/html,Hi",
        "/notes/1",
        "#plan",
    ];
    const written = addresses.map(
        (address) => Html.of(Markdown.parse(`[**Plan**](<${address}>)`)).source,
    );

    expect(written).toEqual([
        '<p dir="ltr"><a href="https://example.org/"><strong>Plan</strong></a></p>',
        '<p dir="ltr"><a href="http://example.org/"><strong>Plan</strong></a></p>',
        '<p dir="ltr"><a href="mailto:ada@example.org"><strong>Plan</strong></a></p>',
        '<p dir="ltr"><a href="tel:+41446681800"><strong>Plan</strong></a></p>',
        ...Array.from({ length: 4 }, () => '<p dir="ltr"><strong>Plan</strong></p>'),
    ]);
});

test("refuse a block without an element", () => {
    const blocks = Markdown.parse("| a |\n| - |\n| b |");
    const message = "block tableCell is invalid: must be one with an element of HTML";
    expect(() => Html.of(blocks)).toThrow(new TypeError(message));
});

test("convert a description to Markdown", () => {
    // convert links, a list, an unknown tag and a link without an end
    const written = [
        '<p>See <a class="x" href="https://example.org">the <b>plan</b></a></p><ul><li>Tea</ul>',
        "1 < 2 and <unknown> stay",
        '<b>Now</b> <x> <a href="https://example.org">open',
    ].map((each) => new Html(each).markdown());

    expect(written).toEqual([
        "See [the **plan**](https://example.org)\n\n- Tea",
        "1 < 2 and <unknown> stay",
        "**Now** <x> open",
    ]);
});

test.each([
    "<title",
    "<!--",
    "<a ",
    '<a href="" ',
    '<a href="">',
    "<script>",
    "</",
    "<",
    "&#",
    "&#x1",
    " \n",
])("read a text of 4 MB from a stranger in time, of %j", (piece) => {
    // repeat a start without an end
    const text = new Html(piece.repeat(Math.ceil((4 * 1024 * 1024) / piece.length)));
    const { clock } = testHost();
    const startedAt = clock.now();
    text.text();
    text.markdown();

    // expect a one pass, as a quadratic reading would take minutes
    expect(clock.now() - startedAt).toBeLessThan(4000);
});
