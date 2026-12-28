import { expect, test } from "@destack/test";
import { MailError } from "../error/index.ts";
import { MailMarkup } from "./markup.ts";

/** What stands around the hostile cell of a row. */
const ROW = ["<tr><td>", "</td></tr>"] as const;

/** Rows that no part writes, with what refuses each. */
const HOSTILE: readonly (readonly [markup: string, reason: string])[] = [
    // elements that run, load, ask or restyle
    ["<script>alert(1)</script>", "'<script>' stands in 'td'"],
    ["<style>.card{display:none}</style>", "'<style>' stands in 'td'"],
    ['<iframe src="https://a.test"></iframe>', "'<iframe>' stands in 'td'"],
    ['<form action="https://a.test"></form>', "'<form>' stands in 'td'"],
    ['<svg onload="alert(1)"></svg>', "'<svg>' stands in 'td'"],
    ["<!--[if mso]><p>x</p><![endif]-->", "no part writes the tag at character 8"],
    ["<SCRIPT>", "no part writes the tag at character 8"],

    // attributes that run, and quotes that end early
    ['<p onclick="alert(1)">x</p>', `'<p>' has 'onclick="alert(1)"'`],
    ['<img src="https://a.test/a.png" onerror="alert(1)">', `'<img>' has 'onerror="alert(1)"'`],
    ["<p class='text'>x</p>", "no part writes the tag at character 8"],
    ['<p class="text"onclick="alert(1)">x</p>', "no part writes the tag at character 8"],
    ['<p class="text" class="text">x</p>', `'<p>' has 'class="text"'`],

    // addresses that are not HTTPS, or show another host
    ['<a href="javascript:alert(1)">x</a>', `'<a>' has 'href="javascript:alert(1)"'`],
    ['<a href="&#106;avascript:alert(1)">x</a>', `'<a>' has 'href="&#106;avascript:alert(1)"'`],
    ['<a href="http://a.test/">x</a>', `'<a>' has 'href="http://a.test/"'`],
    ['<a href="//a.test/">x</a>', `'<a>' has 'href="//a.test/"'`],
    ['<a href="http://localhost.a.test/">x</a>', `'<a>' has 'href="http://localhost.a.test/"'`],
    [
        '<a href="https://destack.app@a.test/">x</a>',
        `'<a>' has 'href="https://destack.app@a.test/"'`,
    ],
    ['<img src="data:image/svg+xml,x">', `'<img>' has 'src="data:image/svg+xml,x"'`],

    // styles that leave the box, load a file or read as something else
    ['<p style="position:fixed">x</p>', `'<p>' has 'style="position:fixed"'`],
    ['<p style="margin:-200px 0 0">x</p>', `'<p>' has 'style="margin:-200px 0 0"'`],
    ['<p style="margin:0 -.5em">x</p>', `'<p>' has 'style="margin:0 -.5em"'`],
    [
        '<p style="border:url(https://a.test)">x</p>',
        `'<p>' has 'style="border:url(https://a.test)"'`,
    ],
    ['<p style="color:\\72 ed">x</p>', `'<p>' has 'style="color:\\72 ed"'`],
    ['<p style="color:red;">x</p>', `'<p>' has 'style="color:red;"'`],
    ['<p class="card">x</p>', `'<p>' has 'class="card"'`],

    // nesting a mail program would move
    ["<p><p>x</p></p>", "'<p>' stands in 'p'"],
    ["<table>x</table>", "text stands outside a cell"],
    ["</td></tr></tbody></table>", "'</tbody>' closes no element"],
    ["<p>x", "'</td>' closes no element"],
    ["a < b", "no part writes the tag at character 10"],
];

test("refuse rows no part writes", () => {
    const refused = HOSTILE.map(([cell]) => refusalOf(ROW.join(cell)));

    expect(refused).toEqual(HOSTILE.map(([, reason]) => `email markup is invalid: ${reason}`));
});

test("refuse rows that stay open or leave the card", () => {
    // read each refusal
    const refused = ["<tr><td>x</td>", "</tbody></table>", "<p>x</p>"].map(refusalOf);

    expect(refused).toEqual([
        "email markup is invalid: '<tr>' stays open",
        "email markup is invalid: '</tbody>' closes no element",
        "email markup is invalid: '<p>' stands in 'card'",
    ]);
});

test("link a universe on this computer", () => {
    const link = '<a href="http://destack.localhost:4100/sign-up?code=1&amp;b=2">x</a>';

    expect(() => MailMarkup.require(ROW.join(link))).not.toThrow();
});

/** Read why markup is refused. */
function refusalOf(markup: string): string {
    try {
        MailMarkup.require(markup);

        return "taken";
    } catch (error) {
        return MailError.is(error, "MARKUP_INVALID") ? error.message : "failed otherwise";
    }
}
