import { expect, test } from "@destack/test";
import { Html } from "./html.ts";

/** Clean a text with one picture that goes along. */
const clean = (html: string) =>
    new Html(html).clean(new Map([["logo@example.org", "picture-1"]]))?.source;

test("keep the elements and attributes of a newsletter", () => {
    // clean a table with the look on the elements
    const html =
        '<!doctype html><html><head><title>News</title></head><body bgcolor="#eee">' +
        '<table width="600" cellpadding="0" align="center" style="background: #fff; border-radius: 8px">' +
        "<tr><td colspan=2 style=\"padding: 24px; font-family: 'Inter', sans-serif\">" +
        '<h1 style="color: rgb(20, 20, 20)">Rope &amp; tar</h1>' +
        '<a href="https://example.org/?a=1&amp;b=2" class="x" onclick="run()">Read</a>' +
        '<img src="cid:logo@example.org" alt="Logo" width=80><img src="cid:other"></td></tr></table></body></html>';

    expect(clean(html)).toBe(
        '<div><div bgcolor="#eee" style="display: flow-root">' +
            '<table width="600" cellpadding="0" align="center" style="background: #fff; border-radius: 8px">' +
            '<tr><td colspan="2" style="padding: 24px; font-family: \'Inter\', sans-serif">' +
            '<h1 style="color: rgb(20, 20, 20)">Rope &amp; tar</h1>' +
            '<a href="https://example.org/?a=1&amp;b=2">Read</a>' +
            '<img src="cid:picture-1" alt="Logo" width="80"></td></tr></table></div></div>',
    );
});

test("remove what runs, loads or asks", () => {
    // clean scripts, frames, forms and drawings with the content
    const html =
        '<script>run()</script><p onmouseover="run()">One</p><iframe src="https://example.org">in</iframe>' +
        '<form action="https://example.org"><input name="q"><textarea>text</textarea>Two</form>' +
        "<svg><a>drawn</a><svg/></svg><style>p { color: red }</style><!-- note --><object>in</object>Three";

    expect(clean(html)).toBe('<p style="color: red">One</p><div>Two</div>Three');
});

test("link only addresses that lead outside", () => {
    // clean links with other protocols, some written with entities
    const addresses = [
        "HTTPS://example.org/",
        "//example.org/a",
        "mailto:ada@example.org",
        "tel:+41446681800",
        "javascript:run()",
        "&#106;avascript:run()",
        "java&#10;script:run()",
        "data:text/html,Hi",
        "/notes/1",
    ];

    expect(addresses.map((address) => clean(`<a href="${address}">Plan</a>`))).toEqual([
        '<a href="https://example.org/">Plan</a>',
        '<a href="https://example.org/a">Plan</a>',
        '<a href="mailto:ada@example.org">Plan</a>',
        '<a href="tel:+41446681800">Plan</a>',
        ...Array.from({ length: 5 }, () => "<a>Plan</a>"),
    ]);
});

test("keep the styles that leave an element in its place", () => {
    // clean one declaration at a time
    const styles = [
        "position: fixed",
        "POSITION:absolute; color: red",
        "z-index: 9",
        "transform: scale(9)",
        "margin-top: -400px",
        "margin: 0 auto !important",
        "background: url(http://example.org/a.png) no-repeat -4px 0",
        "background-image: url('javascript:run()')",
        "background-image: \\75rl(https://example.org/a.png)",
        "width: expression(run())",
        "color: red } p { color: blue",
        "content: 'x'",
    ];

    expect(styles.map((each) => clean(`<p style="${each}">One</p>`))).toEqual([
        "<p>One</p>",
        '<p style="color: red">One</p>',
        "<p>One</p>",
        "<p>One</p>",
        "<p>One</p>",
        '<p style="margin: 0 auto">One</p>',
        "<p style=\"background: url('https://example.org/a.png') no-repeat -4px 0\">One</p>",
        ...Array.from({ length: 5 }, () => "<p>One</p>"),
    ]);
});

test("write the rules of a style block onto the elements", () => {
    // write rules of each weight, for a phone, for the dark and for a wide screen
    const html = `<html><head><style><!-- body { color: #333 }
        /* { */ p { margin: 0; color: black } .card p, h2 { color: green }
        #top { color: blue } td > .card { padding: 8px 4px } a:hover { color: red }
        .phone { display: none } .card { padding-top: 2px; position: fixed }
        @media (max-width: 480px) { .phone { display: block } p { color: red } }
        @media (prefers-color-scheme: dark) { p { color: white } }
        @media only screen and (min-width: 600px) { h2 { font-size: 30px } }
        @font-face { font-family: X } i { color: gray !important } --></style>
        <style media="print">p { color: pink }</style></head>
        <body><table><tr><td><div class="card wide"><h2>One</h2><p>Two</p><p id="top">Three</p>
        <p style="color: teal">Four</p><i style="color: teal">Five</i></div></td></tr></table>
        <p class="phone">Six</p></body></html>`;

    expect(clean(html)?.replaceAll(/\s*\n\s*/gu, "")).toBe(
        '<div><div style="display: flow-root; color: #333"><table><tr><td><div style="padding-top: 2px; padding: 8px 4px">' +
            '<h2 style="color: green; font-size: 30px">One</h2><p style="margin: 0; color: green">Two</p>' +
            '<p style="margin: 0; color: blue">Three</p><p style="margin: 0; color: teal">Four</p>' +
            '<i style="color: gray">Five</i></div></td></tr></table>' +
            '<p style="margin: 0; color: black; display: none">Six</p></div></div>',
    );
});

test("skip a rule that is unreadable alone", () => {
    // read the rules around an unknown one and a variable
    const html = `<style>@import url("https://example.org/a.css"); p:has(> i) { color: red }
        p { color: var(--ink); margin: 0 } ] { } .preview { display: none; max-height: 0 }
        p { line-height: 2 }</style><div class="preview">Four sizes</div><p>One</p>`;

    expect(clean(html)).toBe(
        '<div style="display: none; max-height: 0">Four sizes</div><p style="margin: 0; line-height: 2">One</p>',
    );
});

test("refuse a text that takes too long", () => {
    // clean many rules, a deep nesting and many declarations for many elements
    const texts = [
        `<style>${"p { color: red } ".repeat(5000)}</style>${"<p>".repeat(5000)}`,
        `<style>${"p ".repeat(400)}{ color: red }</style>${"<b>".repeat(400)}${"<p>".repeat(90_000)}`,
        `<style>p { ${"color: red; ".repeat(5000)} }</style>${"<p>".repeat(5000)}`,
    ];

    expect(texts.map((each) => clean(each))).toEqual([undefined, undefined, undefined]);
});

test("close every element in its own place", () => {
    // clean elements without an end, and ends without an element
    const texts = [
        "</div></td><div><b>One",
        "<p>One<p>Two<div>Three</p>",
        "<ul><li>One<li>Two<ul><li>Three</ul></ul>",
        "<table><tr><td><div>One</table></div>Two",
        "<table><tr><td>One<td><b>Two<tr><td>Three</table>",
        "<table><div><table><td>One</table></div></table></div>Two",
        "<table>One<form><tr><td>Two</form></table>",
        "<td>One</td>1 < 2 <",
    ];

    expect(texts.map((each) => clean(each))).toEqual([
        "<div><b>One</b></div>",
        "<p>One</p><p>Two</p><div>Three</div>",
        "<ul><li>One</li><li>Two<ul><li>Three</li></ul></li></ul>",
        "<table><tr><td><div>One</div></td></tr></table>Two",
        "<table><tr><td>One</td><td><b>Two</b></td></tr><tr><td>Three</td></tr></table>",
        "<table><div><table><td>One</td></table></div></table>Two",
        "<table>One<div></div><tr><td>Two</td></tr></table>",
        "One1 &lt; 2 &lt;",
    ]);
});

test.each([
    ["<div>", "<div>".repeat(500) + "</div>".repeat(500)],
    ["<table>", "<table>".repeat(500) + "</table>".repeat(500)],
    ["<div></b>", "<div>".repeat(500) + "</div>".repeat(500)],
    ['<p style="url(', "<p></p>"],
    ['<p style="color:red;', '<p style="color: red"></p>'],
    ["<a x='", "<a></a>"],
    ["<svg>", ""],
    ["<td>a", "a".repeat(209_716)],
    ["<style>/*", ""],
    ["<style>p{", ""],
    ["<style>@media x{", ""],
    ["<style>a,", ""],
])("clean 1 MB of %j", (piece, expected) => {
    // repeat a start without an end, which a quadratic reading would not finish
    const text = piece.repeat(Math.ceil((1024 * 1024) / piece.length));

    expect(clean(text)).toBe(expected);
});
