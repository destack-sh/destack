import { argument, CatalogSource, Locale, Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { TimeZone } from "@destack/schema";
import de from "../../locale/de.json" with { type: "json" };
import es from "../../locale/es.json" with { type: "json" };
import fr from "../../locale/fr.json" with { type: "json" };
import it from "../../locale/it.json" with { type: "json" };
import nl from "../../locale/nl.json" with { type: "json" };
import pt from "../../locale/pt.json" with { type: "json" };
import { MailMarkup } from "../letterhead/markup.ts";
import type { Mailbox } from "../mime/mailbox.ts";

/** The translations of the package, as a quote has the language of the sender. */
const CATALOGS = [de, es, fr, it, nl, pt];

/** How the day of a quoted email is written. */
const DAY: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
};

/** The format of the time of a quoted email, with the zone. */
const TIME: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
};

/** The box around the original of a reply, with the usual line on the left. */
const REPLY_STYLE = "margin: 0 0 0 0.8ex; border-left: 1px solid #ccc; padding-left: 1ex";

/** The line above the original of a reply. */
const WROTE = t`On ${argument("day")} at ${argument("time")}, ${argument("person")} wrote:`;

/** The lines above the original of a forwarded email. */
const FORWARDED = {
    title: t.context("title")`Forwarded message`,
    from: t`From: ${argument("person")}`,
    date: t`Date: ${argument("day")} at ${argument("time")}`,
    subject: t`Subject: ${argument("subject")}`,
    to: t`To: ${argument("people")}`,
    cc: t`Cc: ${argument("people")}`,
};

/** The texts of an email. */
export interface EmailText {
    /** The plain text. */
    readonly text: string;
    /** The HTML, without anything that leaves the box. */
    readonly html: string;
}

/** The email that quotes another one. */
export interface QuotingEmail {
    /** Whether the email is a reply, else a forward. */
    readonly isReply: boolean;
    /** The language of the sender, English by default. */
    readonly locale?: string;
    /** The time zone of the sender, UTC by default. */
    readonly timeZone?: string;
}

/** The header of a quoted email. */
export interface QuotedEmail {
    /** The author. */
    readonly from: Pick<Mailbox, "address" | "name">;
    /** The recipients. */
    readonly to: readonly Pick<Mailbox, "address" | "name">[];
    /** Who gets a copy. */
    readonly cc: readonly Pick<Mailbox, "address" | "name">[];
    /** The subject. */
    readonly subject: string;
    /** When the email left, in UTC epoch milliseconds. */
    readonly at: number;
}

/** An email inside another one: whole in a forwarded email, and below a line in a reply. */
export class EmailQuote {
    /** The email that quotes. */
    readonly #by: QuotingEmail;
    /** The quoted email. */
    readonly #email: QuotedEmail;

    /** Quote an email in another one. */
    constructor(by: QuotingEmail, email: QuotedEmail) {
        this.#by = by;
        this.#email = email;
    }

    /** The lines above the original: the author and the time, or the whole header of a forward. */
    get lines(): readonly string[] {
        // write the time in the sender's zone
        const { from, to, cc, subject, at } = this.#email;
        const localization = localizationOf(this.#by);
        const day = localization.date(at, DAY);
        const time = localization.date(at, TIME);
        const list = (people: QuotedEmail["to"]) => people.map(personOf).join(", ");
        const person = personOf(from);

        return this.#by.isReply
            ? [localization.render(WROTE, { day, time, person })]
            : [
                  `---------- ${localization.render(FORWARDED.title)} ---------`,
                  localization.render(FORWARDED.from, { person }),
                  localization.render(FORWARDED.date, { day, time }),
                  localization.render(FORWARDED.subject, { subject }),
                  localization.render(FORWARDED.to, { people: list(to) }),
                  ...(cc.length === 0
                      ? []
                      : [localization.render(FORWARDED.cc, { people: list(cc) })]),
              ];
    }

    /** Write the texts of the email that quotes, with those of the quoted one below. */
    write(own: EmailText, { text, html }: EmailText): EmailText {
        // write the lines, and mark each line of a reply's text
        const { lines } = this;
        const { isReply } = this.#by;
        const head = lines.map((line) => MailMarkup.escape(line)).join("<br>");
        const marked = text.replaceAll(/^(?=(.?))/gmu, (_, next: string) =>
            next === "" || next === ">" ? ">" : "> ",
        );
        const below = `${lines.join("\n")}\n\n${isReply ? marked : text}`;
        const box = isReply
            ? `<blockquote style="${REPLY_STYLE}">${html}</blockquote>`
            : `<br><div>${html}</div>`;

        return {
            text: own.text === "" ? below : `${own.text}\n\n${below}`,
            html: `${own.html}<br><div>${head}</div>${box}`,
        };
    }
}

/** Read the language and the clock of the person who sends an email. */
function localizationOf({ locale = SOURCE_LOCALE, timeZone = TimeZone.utc }: QuotingEmail) {
    // compile the translations of the language
    const languages = Locale.fallback(locale, SOURCE_LOCALE);
    const catalogs = CATALOGS.filter((source) => languages.includes(source.locale)).map((source) =>
        CatalogSource.compile(CatalogSource.parse(source)),
    );

    return Localization.of(locale, catalogs, { timeZone, bidiIsolation: "none" });
}

/** Write a person with the address. */
function personOf({ address, name = "" }: Pick<Mailbox, "address" | "name">): string {
    return name === "" ? address : `${name} <${address}>`;
}
