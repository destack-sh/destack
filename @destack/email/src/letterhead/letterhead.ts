import { argument, CatalogSource, Localization, t } from "@destack/locale";
import de from "../../locale/de.json" with { type: "json" };
import es from "../../locale/es.json" with { type: "json" };
import fr from "../../locale/fr.json" with { type: "json" };
import it from "../../locale/it.json" with { type: "json" };
import nl from "../../locale/nl.json" with { type: "json" };
import pt from "../../locale/pt.json" with { type: "json" };
import type { Mail } from "../transport/index.ts";
import type { MailContent } from "./content.ts";
import { MailMarkup } from "./markup.ts";
import { MAIL_FONTS, MAIL_PALETTE, type MailColors } from "./palette.ts";

/** The translations of the package, which a sender reads without a build. */
const CATALOGS = [de, es, fr, it, nl, pt];

/** Where each color of the sky stands, from the zenith to the horizon. */
const SKY_STOPS = ["0%", "55%", "84%", "100%"] as const;

/** The start of a table that only lays out, which mail programs read for its spacing. */
const TABLE = '<table role="presentation" cellpadding="0" cellspacing="0"';

/** The colors of an email by day, which its styles write inline. */
const { light, dark } = MAIL_PALETTE;

/** The rules of phones and of dark mail programs, for the classes the rows have. */
const RULES = [
    "@media (max-width:480px){",
    ".frame{padding:20px 12px 36px!important}",
    ".row{padding-left:22px!important;padding-right:22px!important}",
    ".title{font-size:29px!important}",
    ".code{font-size:44px!important}",
    "}",
    "@media (prefers-color-scheme:dark){",
    `.ground{background-color:${dark.sky[3]}!important}`,
    `.sky{background-color:${dark.sky[1]}!important;background-image:${gradient(dark)}!important}`,
    `.card{background:${dark.card}!important;border-color:${dark.line}!important}`,
    `.text{color:${dark.text}!important}`,
    `.muted{color:${dark.muted}!important}`,
    `.line{border-color:${dark.line}!important}`,
    "}",
].join("");

/** Who emails are from. */
export interface LetterheadOptions {
    /** The title. */
    readonly title: string;
    /** The public address of the icon, a picture of at least 84 pixels a side, absent for none. */
    readonly icon?: URL;
    /** What the footer links: the sender's page, the person's settings, or the page to stop. */
    readonly footer: { readonly kind: "page" | "settings" | "stop"; readonly url: URL };
}

/** The header and the footer of a sender's emails. */
export class Letterhead {
    /** Who the emails are from. */
    readonly #options: LetterheadOptions;

    /** Write the emails of a sender. */
    constructor(options: LetterheadOptions) {
        this.#options = options;
    }

    /** Put what an email says between the header and the footer. */
    wrap(content: MailContent): Required<Pick<Mail, "subject" | "text" | "html">> {
        // refuse rows that no part writes, which could draw over the header
        const { subject, preview, html, text, locale } = content;
        MailMarkup.require(html);

        // read the footer in the language of the content
        const catalogs = CATALOGS.map((source) =>
            CatalogSource.compile(CatalogSource.parse(source)),
        );
        const localization = Localization.of(locale, catalogs, {
            timeZone: "UTC",
            bidiIsolation: "none",
        });
        const { title } = this.#options;
        const footer = this.#footer(localization);

        return {
            subject,
            text: [title, text, `--\n${footer.text}`].join("\n\n"),
            html: page(card([this.#header(), html, footer.html], preview), localization),
        };
    }

    /** Write the icon and the title of the sender. */
    #header(): string {
        // write the icon before the title
        const { title, icon } = this.#options;
        const picture =
            icon === undefined
                ? ""
                : `<td style="padding:0 10px 0 0"><img src="${MailMarkup.escape(icon.href)}" width="28" height="28" alt="" style="display:block;border:0"></td>`;
        const name = `<td class="text" style="font:600 15px/20px ${MAIL_FONTS.sans};color:${light.text}">${MailMarkup.escape(title)}</td>`;

        return row("36px 44px 0", `${TABLE}><tbody><tr>${picture}${name}</tr></tbody></table>`);
    }

    /** Write the link of the footer as text and as HTML. */
    #footer(localization: Localization): { readonly text: string; readonly html: string } {
        // link the sender's page
        const { title, footer } = this.#options;
        const { kind, url } = footer;
        if (kind === "page") {
            return { text: url.href, html: closing(link(url, url.host)) };
        }
        // link the person's settings
        else if (kind === "settings") {
            const settings = localization.render(t.context("title")`Notification settings`);

            return { text: `${settings}:\n${url.href}`, html: closing(link(url, settings)) };
        }

        // name the platform, and link the page that stops the sender's emails
        const sent = localization.render(t`Sent with Destack`);
        const stop = localization.render(t`Stop emails from ${argument("space")}`, {
            space: title,
        });

        return {
            text: `${sent}\n${stop} (${url.href})`,
            html: closing(`${MailMarkup.escape(sent)} · ${link(url, stop)}`),
        };
    }
}

/** Write a row of the card. */
function row(padding: string, content: string): string {
    return `<tr><td class="row" style="padding:${padding}">${content}</td></tr>`;
}

/** Write the last row of the card, below a line. */
function closing(content: string): string {
    const style = `border-top:1px solid ${light.line};font:400 13px/20px ${MAIL_FONTS.sans};color:${light.muted};padding:18px 0 0`;

    return row(
        "24px 44px 28px",
        `${TABLE} width="100%"><tbody><tr><td class="line muted" style="${style}">${content}</td></tr></tbody></table>`,
    );
}

/** Write a link. */
function link(url: URL, title: string): string {
    return `<a href="${MailMarkup.escape(url.href)}" style="color:inherit;text-decoration:underline">${MailMarkup.escape(title)}</a>`;
}

/** Write the sky, and the card with its rows on it. */
function card(bodies: readonly string[], preview: string | undefined): string {
    // hide the line that a list of emails shows
    const hidden =
        preview === undefined
            ? ""
            : `<div style="display:none;max-height:0;overflow:hidden">${MailMarkup.escape(preview)}</div>`;

    // draw the card on the sky
    const rows = bodies.map((body) => `<tbody>${body}</tbody>`).join("");
    const sky = `background-color:${light.sky[1]};background-image:${gradient(light)}`;
    const box = `background-color:${light.card};width:100%;max-width:580px;text-align:start;border:1px solid ${light.line};border-radius:10px;border-collapse:separate`;

    return [
        `${hidden}${TABLE} width="100%" class="sky" style="${sky}"><tbody><tr>`,
        '<td align="center" class="frame" style="padding:48px 20px 72px">',
        `${TABLE} width="580" class="card" style="${box}">${rows}</table>`,
        "</td></tr></tbody></table>",
    ].join("");
}

/** Write the document around the sky. */
function page(body: string, { tag, direction }: Localization): string {
    return [
        `<!doctype html><html lang="${tag}" dir="${direction}"><head>`,
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width">',
        '<meta name="color-scheme" content="light dark">',
        '<meta name="supported-color-schemes" content="light dark">',
        `<style>${RULES}</style></head>`,
        `<body class="ground" style="margin:0;padding:0;background-color:${light.sky[3]}">`,
        `${body}</body></html>`,
    ].join("");
}

/** Draw the sky of an appearance, from the zenith to the horizon. */
function gradient({ sky }: MailColors): string {
    const stops = sky.map((color, index) => `${color} ${SKY_STOPS[index]}`);

    return `linear-gradient(180deg,${stops.join(",")})`;
}
