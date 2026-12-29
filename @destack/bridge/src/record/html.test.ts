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
