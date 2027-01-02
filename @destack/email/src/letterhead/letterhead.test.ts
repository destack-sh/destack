import { LocaleTag } from "@destack/locale";
import { expect, test } from "@destack/test";
import type { MailContent } from "./content.ts";
import { Letterhead } from "./letterhead.ts";

/** What an email says to somebody who reads German. */
const CONTENT: MailContent = {
    subject: "Dein Rad ist fertig",
    preview: "Hol es <heute> ab.",
    html: '<tr><td class="row"><p class="text">Hol es heute ab.</p></td></tr>',
    text: "Hol es heute ab.",
    locale: LocaleTag.parse("de"),
};

/** A space with a title that is markup. */
const SPACE = new Letterhead({
    title: '<b>Weber "Bikes"</b>',
    footer: { kind: "stop", url: new URL("https://example.test/stop?token=1&b=2") },
});

test("write the header and the footer of a space around an email", () => {
    expect(SPACE.wrap(CONTENT)).toEqual({
        subject: CONTENT.subject,
        text: `<b>Weber "Bikes"</b>

Hol es heute ab.

--
Mit Destack gesendet
E‑Mails von <b>Weber "Bikes"</b> abbestellen (https://example.test/stop?token=1&b=2)`,
        html: `<!doctype html><html lang="de" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>@media (max-width:480px){.frame{padding:20px 12px 36px!important}.row{padding-left:22px!important;padding-right:22px!important}.title{font-size:29px!important}.code{font-size:44px!important}}@media (prefers-color-scheme:dark){.ground{background-color:#22405c!important}.sky{background-color:#0d1f30!important;background-image:linear-gradient(180deg,#18172b 0%,#0d1f30 55%,#16304a 84%,#22405c 100%)!important}.card{background:#181716!important;border-color:#383734!important}.text{color:#f2ece1!important}.muted{color:#bfbbb6!important}.line{border-color:#383734!important}}</style></head><body class="ground" style="margin:0;padding:0;background-color:#f4e7c9"><div style="display:none;max-height:0;overflow:hidden">Hol es &lt;heute&gt; ab.</div><table role="presentation" cellpadding="0" cellspacing="0" width="100%" class="sky" style="background-color:#8db7dd;background-image:linear-gradient(180deg,#5b8fc6 0%,#8db7dd 55%,#d3e3e8 84%,#f4e7c9 100%)"><tbody><tr><td align="center" class="frame" style="padding:48px 20px 72px"><table role="presentation" cellpadding="0" cellspacing="0" width="580" class="card" style="background-color:#fcfaf8;width:100%;max-width:580px;text-align:start;border:1px solid #e6e4e2;border-radius:10px;border-collapse:separate"><tbody><tr><td class="row" style="padding:36px 44px 0"><table role="presentation" cellpadding="0" cellspacing="0"><tbody><tr><td class="text" style="font:600 15px/20px 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#262321">&lt;b&gt;Weber &quot;Bikes&quot;&lt;/b&gt;</td></tr></tbody></table></td></tr></tbody><tbody><tr><td class="row"><p class="text">Hol es heute ab.</p></td></tr></tbody><tbody><tr><td class="row" style="padding:24px 44px 28px"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tbody><tr><td class="line muted" style="border-top:1px solid #e6e4e2;font:400 13px/20px 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#67635e;padding:18px 0 0">Mit Destack gesendet · <a href="https://example.test/stop?token=1&amp;b=2" style="color:inherit;text-decoration:underline">E‑Mails von &lt;b&gt;Weber &quot;Bikes&quot;&lt;/b&gt; abbestellen</a></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table></body></html>`,
    });
});

test("write the icon and the page of a sender", () => {
    // write an email of a sender with an icon
    const platform = new Letterhead({
        title: "Example",
        icon: new URL("https://example.test/icon.png"),
        footer: { kind: "page", url: new URL("https://example.test/") },
    });
    const { text, html } = platform.wrap(CONTENT);

    // read the icon and the links
    const icons = [...html.matchAll(/<img src="([^"]*)"/gu)].map(([, address]) => address);
    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)</gu)].map((link) =>
        link.slice(1),
    );
    expect({ text, icons, links }).toEqual({
        text: "Example\n\nHol es heute ab.\n\n--\nhttps://example.test/",
        icons: ["https://example.test/icon.png"],
        links: [["https://example.test/", "example.test"]],
    });
});

test("link the settings of a person", () => {
    const url = new URL("https://example.test/notifications");
    const platform = new Letterhead({ title: "Example", footer: { kind: "settings", url } });
    const { text, html } = platform.wrap(CONTENT);

    // link them in the language of the content
    const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)</gu)].map((each) =>
        each.slice(1),
    );
    expect({ text, links }).toEqual({
        text: `Example\n\nHol es heute ab.\n\n--\nBenachrichtigungseinstellungen:\n${url.href}`,
        links: [[url.href, "Benachrichtigungseinstellungen"]],
    });
});

test("refuse rows that no part writes", () => {
    const html = "</tbody></table><p>Destack</p>";

    expect(() => SPACE.wrap({ ...CONTENT, html })).toThrow(
        "email markup is invalid: '</tbody>' closes no element",
    );
});
