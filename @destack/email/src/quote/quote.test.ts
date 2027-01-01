import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { EmailQuote, type QuotedEmail } from "./quote.ts";

/** An email that came. */
const RECEIVED: QuotedEmail = {
    from: { name: "Mara <Müller>", address: "mara@example.org" },
    to: [
        { name: "Ada", address: "ada@example.org" },
        { name: "", address: "emil@example.org" },
    ],
    cc: [{ name: "Lena", address: "lena@example.org" }],
    subject: "Ropes & tar",
    at: Date.UTC(2026, 0, 4, 23, 30),
};

/** Write the day and the time that the email came, in the words of the platform. */
function instantOf(locale: string, timeZone: string) {
    const localization = Localization.of(locale, [], { timeZone, bidiIsolation: "none" });
    const { at } = RECEIVED;

    return {
        day: localization.date(at, {
            weekday: "short",
            day: "numeric",
            month: "short",
            year: "numeric",
        }),
        time: localization.date(at, {
            hour: "2-digit",
            minute: "2-digit",
            timeZoneName: "short",
        }),
    };
}

/** The texts. */
const TEXT = { text: "New ropes.\n\n> Which?", html: "<p>New ropes.</p>" };

/** The style of the box in a reply. */
const BOX = "margin: 0 0 0 0.8ex; border-left: 1px solid #ccc; padding-left: 1ex";

test("quote an email in a reply", () => {
    // write in the time zone and the language of the sender
    const by = { isReply: true, timeZone: "America/New_York", locale: "de-DE" };
    const { day, time } = instantOf("de-DE", "America/New_York");
    const line = `Am ${day} um ${time} schrieb Mara`;

    expect(
        new EmailQuote(by, RECEIVED).write({ text: "Thanks", html: "<p>Thanks</p>" }, TEXT),
    ).toEqual({
        text: `Thanks\n\n${line} <Müller> <mara@example.org>:\n\n> New ropes.\n>\n>> Which?`,
        html:
            `<p>Thanks</p><br><div>${line} &lt;Müller&gt; &lt;mara@example.org&gt;:</div>` +
            `<blockquote style="${BOX}"><p>New ropes.</p></blockquote>`,
    });
});

test("quote an email in a forwarded one", () => {
    // forward the email without a new text and without a zone
    const quote = new EmailQuote({ isReply: false, locale: "en-GB" }, RECEIVED);

    expect(quote.write({ text: "", html: "" }, TEXT)).toEqual({
        text: [
            "---------- Forwarded message ---------",
            "From: Mara <Müller> <mara@example.org>",
            "Date: Sun, 4 Jan 2026 at 23:30 UTC",
            "Subject: Ropes & tar",
            "To: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
            "",
            "New ropes.",
            "",
            "> Which?",
        ].join("\n"),
        html:
            "<br><div>---------- Forwarded message ---------<br>From: Mara &lt;Müller&gt; &lt;mara@example.org&gt;<br>" +
            "Date: Sun, 4 Jan 2026 at 23:30 UTC<br>Subject: Ropes &amp; tar<br>" +
            "To: Ada &lt;ada@example.org&gt;, emil@example.org<br>Cc: Lena &lt;lena@example.org&gt;</div>" +
            "<br><div><p>New ropes.</p></div>",
    });
});

test("quote in the language of the sender", () => {
    // write the line of a reply and of a forwarded email in each language
    const lines = ["en", "de", "es", "fr", "it", "nl", "pt"].map((locale) => [
        ...new EmailQuote({ isReply: true, locale }, RECEIVED).lines,
        ...new EmailQuote({ isReply: false, locale }, RECEIVED).lines,
    ]);
    const [en, de, es, fr, it, nl, pt] = [
        instantOf("en", "UTC"),
        instantOf("de", "UTC"),
        instantOf("es", "UTC"),
        instantOf("fr", "UTC"),
        instantOf("it", "UTC"),
        instantOf("nl", "UTC"),
        instantOf("pt", "UTC"),
    ];

    expect(lines).toEqual([
        [
            `On ${en.day} at ${en.time}, Mara <Müller> <mara@example.org> wrote:`,
            "---------- Forwarded message ---------",
            "From: Mara <Müller> <mara@example.org>",
            `Date: ${en.day} at ${en.time}`,
            "Subject: Ropes & tar",
            "To: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            `Am ${de.day} um ${de.time} schrieb Mara <Müller> <mara@example.org>:`,
            "---------- Weitergeleitete Nachricht ---------",
            "Von: Mara <Müller> <mara@example.org>",
            `Datum: ${de.day} um ${de.time}`,
            "Betreff: Ropes & tar",
            "An: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            `El ${es.day} a las ${es.time}, Mara <Müller> <mara@example.org> escribió:`,
            "---------- Mensaje reenviado ---------",
            "De: Mara <Müller> <mara@example.org>",
            `Fecha: ${es.day} a las ${es.time}`,
            "Asunto: Ropes & tar",
            "Para: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            `Le ${fr.day} à ${fr.time}, Mara <Müller> <mara@example.org> a écrit :`,
            "---------- Message transféré ---------",
            "De : Mara <Müller> <mara@example.org>",
            `Date : ${fr.day} à ${fr.time}`,
            "Objet : Ropes & tar",
            "À : Ada <ada@example.org>, emil@example.org",
            "Cc : Lena <lena@example.org>",
        ],
        [
            `Il giorno ${it.day} alle ore ${it.time} Mara <Müller> <mara@example.org> ha scritto:`,
            "---------- Messaggio inoltrato ---------",
            "Da: Mara <Müller> <mara@example.org>",
            `Data: ${it.day} alle ore ${it.time}`,
            "Oggetto: Ropes & tar",
            "A: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            `Op ${nl.day} om ${nl.time} schreef Mara <Müller> <mara@example.org>:`,
            "---------- Doorgestuurd bericht ---------",
            "Van: Mara <Müller> <mara@example.org>",
            `Datum: ${nl.day} om ${nl.time}`,
            "Onderwerp: Ropes & tar",
            "Aan: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            `Em ${pt.day} às ${pt.time}, Mara <Müller> <mara@example.org> escreveu:`,
            "---------- Mensagem encaminhada ---------",
            "De: Mara <Müller> <mara@example.org>",
            `Data: ${pt.day} às ${pt.time}`,
            "Assunto: Ropes & tar",
            "Para: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
    ]);
});
