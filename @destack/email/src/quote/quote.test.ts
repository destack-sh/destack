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

/** The texts. */
const TEXT = { text: "New ropes.\n\n> Which?", html: "<p>New ropes.</p>" };

/** The style of the box in a reply. */
const BOX = "margin: 0 0 0 0.8ex; border-left: 1px solid #ccc; padding-left: 1ex";

test("quote an email in a reply", () => {
    // write in the time zone and the language of the sender
    const by = { isReply: true, timeZone: "America/New_York", locale: "de-DE" };
    const line = "Am So. 4. Jan. 2026 um 18:30 GMT-5 schrieb Mara";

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

    expect(lines).toEqual([
        [
            "On Sun, Jan 4, 2026 at 11:30 PM UTC, Mara <Müller> <mara@example.org> wrote:",
            "---------- Forwarded message ---------",
            "From: Mara <Müller> <mara@example.org>",
            "Date: Sun, Jan 4, 2026 at 11:30 PM UTC",
            "Subject: Ropes & tar",
            "To: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            "Am So. 4. Jan. 2026 um 23:30 UTC schrieb Mara <Müller> <mara@example.org>:",
            "---------- Weitergeleitete Nachricht ---------",
            "Von: Mara <Müller> <mara@example.org>",
            "Datum: So. 4. Jan. 2026 um 23:30 UTC",
            "Betreff: Ropes & tar",
            "An: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            "El dom, 4 ene 2026 a las 23:30 UTC, Mara <Müller> <mara@example.org> escribió:",
            "---------- Mensaje reenviado ---------",
            "De: Mara <Müller> <mara@example.org>",
            "Fecha: dom, 4 ene 2026 a las 23:30 UTC",
            "Asunto: Ropes & tar",
            "Para: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            "Le dim. 4 janv. 2026 à 23:30 UTC, Mara <Müller> <mara@example.org> a écrit :",
            "---------- Message transféré ---------",
            "De : Mara <Müller> <mara@example.org>",
            "Date : dim. 4 janv. 2026 à 23:30 UTC",
            "Objet : Ropes & tar",
            "À : Ada <ada@example.org>, emil@example.org",
            "Cc : Lena <lena@example.org>",
        ],
        [
            "Il giorno dom 4 gen 2026 alle ore 23:30 UTC Mara <Müller> <mara@example.org> ha scritto:",
            "---------- Messaggio inoltrato ---------",
            "Da: Mara <Müller> <mara@example.org>",
            "Data: dom 4 gen 2026 alle ore 23:30 UTC",
            "Oggetto: Ropes & tar",
            "A: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            "Op zo 4 jan 2026 om 23:30 UTC schreef Mara <Müller> <mara@example.org>:",
            "---------- Doorgestuurd bericht ---------",
            "Van: Mara <Müller> <mara@example.org>",
            "Datum: zo 4 jan 2026 om 23:30 UTC",
            "Onderwerp: Ropes & tar",
            "Aan: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
        [
            "Em dom., 4 de jan. de 2026 às 23:30 UTC, Mara <Müller> <mara@example.org> escreveu:",
            "---------- Mensagem encaminhada ---------",
            "De: Mara <Müller> <mara@example.org>",
            "Data: dom., 4 de jan. de 2026 às 23:30 UTC",
            "Assunto: Ropes & tar",
            "Para: Ada <ada@example.org>, emil@example.org",
            "Cc: Lena <lena@example.org>",
        ],
    ]);
});
