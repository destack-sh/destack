import { testSimulation } from "@destack/test/world";
import { nth } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { Mail } from "../transport/index.ts";
import { MimeMessage, type Draft } from "./index.ts";

/** The line length folding aims for, as RFC 2047 sets. */
const LINE_LIMIT = 76;

/** A draft every test varies. */
const DRAFT: Draft = {
    from: "Destack <notices@destack.app>",
    to: ["ada@example.com"],
    subject: "New sign-in",
    date: new Date("2026-09-29T10:00:00Z"),
    key: "security-notice-01",
    text: "A new device signed in.",
};

/** The Message-ID and boundary digest of notices@destack.app and the key security-notice-01. */
const DIGEST = "82598023bb81d5b125fb169a337de9fd";

/** The bytes of a file: 60 zeros, which base64 writes over two lines. */
const PIXEL = new Uint8Array(60);

/** The text part of the message every test varies. */
const TEXT_PART = [
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "A new device signed in.",
    "",
];

test("name the sender and the address that stops its emails", async () => {
    const { crypto } = testSimulation().environment("message");
    const { to, subject, text, key, date } = DRAFT;
    const message = await Mail.compose(
        {
            to: nth(to, 0),
            sender: 'Weber "Bikes"',
            stop: "https://destack.app/stop?token=1",
            subject,
            text,
            key,
            date: date.getTime(),
        },
        "Destack <notices@destack.app>",
        crypto,
    );

    expect(message.content).toBe(
        [
            'From: "Weber \\"Bikes\\" via Destack" <notices@destack.app>',
            "To: ada@example.com",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "List-Unsubscribe: <https://destack.app/stop?token=1>",
            "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
            ...TEXT_PART,
        ].join("\r\n"),
    );
});

test("compose a text message", async () => {
    const { crypto } = testSimulation().environment("message");

    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            to: ["Ada Lovelace <ada@example.com>", "charles@example.com"],
            cc: ['"Babbage, Charles" <babbage@example.com>'],
            replyTo: "support@destack.app",
            headers: { "X-Destack-Kind": "security" },
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: Destack <notices@destack.app>",
            "To: Ada Lovelace <ada@example.com>, charles@example.com",
            'Cc: "Babbage, Charles" <babbage@example.com>',
            "Reply-To: support@destack.app",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "X-Destack-Kind: security",
            ...TEXT_PART,
        ].join("\r\n"),
    );
});

test("compose html after text as multipart/alternative", async () => {
    const { crypto } = testSimulation().environment("message");

    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            html: "<p>A new device signed in.</p>",
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: Destack <notices@destack.app>",
            "To: ada@example.com",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "Content-Type: multipart/alternative;",
            ` boundary="=_${DIGEST}"`,
            "",
            `--=_${DIGEST}`,
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            "A new device signed in.",
            `--=_${DIGEST}`,
            "Content-Type: text/html; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            "<p>A new device signed in.</p>",
            `--=_${DIGEST}--`,
            "",
        ].join("\r\n"),
    );
});

test("compose files", async () => {
    const { crypto } = testSimulation().environment("message");

    // write an image in the text and two files below it
    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            bcc: ["eve@example.com"],
            html: '<img src="cid:image-1">',
            files: [
                { name: "dot.png", type: "image/png", content: PIXEL, contentId: "image-1" },
                { name: 'Größe "a".txt', type: "text/plain", content: PIXEL },
                { name: "empty.bin", type: "application/octet-stream", content: new Uint8Array() },
            ],
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: Destack <notices@destack.app>",
            "To: ada@example.com",
            "Bcc: eve@example.com",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "Content-Type: multipart/mixed;",
            ` boundary="=_mixed_${DIGEST}"`,
            "",
            `--=_mixed_${DIGEST}`,
            "Content-Type: multipart/related;",
            ` boundary="=_related_${DIGEST}"`,
            "",
            `--=_related_${DIGEST}`,
            "Content-Type: multipart/alternative;",
            ` boundary="=_${DIGEST}"`,
            "",
            `--=_${DIGEST}`,
            ...TEXT_PART.slice(0, -1),
            `--=_${DIGEST}`,
            "Content-Type: text/html; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            '<img src=3D"cid:image-1">',
            `--=_${DIGEST}--`,
            `--=_related_${DIGEST}`,
            "Content-Type: image/png",
            "Content-Transfer-Encoding: base64",
            'Content-Disposition: inline; filename="dot.png"',
            "Content-ID: <image-1>",
            "",
            "A".repeat(76),
            "AAAA",
            `--=_related_${DIGEST}--`,
            `--=_mixed_${DIGEST}`,
            "Content-Type: text/plain",
            "Content-Transfer-Encoding: base64",
            "Content-Disposition: attachment;",
            " filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%22a%22.txt",
            "",
            "A".repeat(76),
            "AAAA",
            `--=_mixed_${DIGEST}`,
            "Content-Type: application/octet-stream",
            "Content-Transfer-Encoding: base64",
            'Content-Disposition: attachment; filename="empty.bin"',
            "",
            "",
            `--=_mixed_${DIGEST}--`,
            "",
        ].join("\r\n"),
    );
});

test("refer to a file by its key", async () => {
    // write the message around the file
    const { crypto } = testSimulation().environment("message");
    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            files: [{ name: "plan.pdf", type: "application/pdf", content: { file: "file-1" } }],
        },
        crypto,
    );
    const text = message.body
        .map((piece) => (typeof piece === "string" ? piece : `[${piece.file}]`))
        .join("");

    expect(text.slice(text.indexOf("Content-Type: application/pdf"))).toBe(
        [
            "Content-Type: application/pdf",
            "Content-Transfer-Encoding: base64",
            'Content-Disposition: attachment; filename="plan.pdf"',
            "",
            "[file-1]",
            `--=_mixed_${DIGEST}--`,
            "",
        ].join("\r\n"),
    );
    expect(() => message.content).toThrow(
        new TypeError("message is invalid: refers to file 'file-1'"),
    );
});

test("refuse malformed files", async () => {
    const { crypto } = testSimulation().environment("message");
    const file = { name: "dot.png", type: "image/png", content: PIXEL };

    // compose each with a line break
    const failures = await Promise.all(
        [
            { ...DRAFT, files: [{ ...file, type: "image/png\r\nBcc: eve@example.com" }] },
            { ...DRAFT, files: [{ ...file, contentId: "one>\r\n" }] },
        ].map((draft) => refusal(MimeMessage.compose(draft, crypto))),
    );
    expect(failures).toEqual([
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            `media type "image/png\\r\\nBcc: eve@example.com" is invalid: must be a type and a subtype`,
        ],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            `content id "one>\\r\\n" is invalid: must be letters, digits and dots`,
        ],
    ]);
});

test("encode non-ASCII headers", async () => {
    const { crypto } = testSimulation().environment("message");

    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            from: "Zoë Destack <notices@destack.app>",
            subject: "Neue Anmeldung auf einem Gerät in Zürich, Österreich und Übersee",
            headers: {
                "X-Note": "=?looks encoded?=",
                "X-Lines": "one\r\nBcc: injected@example.com",
            },
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: =?UTF-8?B?Wm/DqyBEZXN0YWNr?= <notices@destack.app>",
            "To: ada@example.com",
            "Subject: =?UTF-8?B?TmV1ZSBBbm1lbGR1bmcgYXVmIGVpbmVtIEdlcsOkdCBpbiBa?=",
            " =?UTF-8?B?w7xyaWNoLCDDlnN0ZXJyZWljaCB1bmQgw5xiZXJzZWU=?=",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "X-Note: =?looks encoded?=",
            "X-Lines: =?UTF-8?B?b25lDQpCY2M6IGluamVjdGVkQGV4YW1wbGUuY29t?=",
            ...TEXT_PART,
        ].join("\r\n"),
    );
});

test("fold long ASCII headers", async () => {
    const { crypto } = testSimulation().environment("message");

    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            from: '"Destack Security Notices, for every account and every device" <notices@destack.app>',
            to: [
                "Ada Lovelace <ada.lovelace@analytical-engine.example.com>",
                "Charles Babbage <charles.babbage@difference-engine.example.com>",
            ],
            subject:
                "A new device signed in to your account from a browser we have not seen before today",
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            'From: "Destack Security Notices, for every account and every device"',
            " <notices@destack.app>",
            "To: Ada Lovelace <ada.lovelace@analytical-engine.example.com>, Charles",
            " Babbage <charles.babbage@difference-engine.example.com>",
            "Subject: A new device signed in to your account from a browser we have not",
            " seen before today",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            ...TEXT_PART,
        ].join("\r\n"),
    );
});

test("fold structured headers", async () => {
    const { crypto } = testSimulation().environment("message");

    const unsubscribe = `https://destack.app/unsubscribe/${"a1b2c3d4".repeat(12)}`;
    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            headers: {
                "List-Unsubscribe": `<${unsubscribe}>, <mailto:unsubscribe@destack.app?subject=unsubscribe>`,
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                "In-Reply-To": "<0123456789abcdef0123456789abcdef@destack.app>",
                References:
                    "<0123456789abcdef0123456789abcdef@destack.app> <fedcba9876543210fedcba9876543210@destack.app>",
            },
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: Destack <notices@destack.app>",
            "To: ada@example.com",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "List-Unsubscribe:",
            ` <${unsubscribe}>,`,
            " <mailto:unsubscribe@destack.app?subject=unsubscribe>",
            "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
            "In-Reply-To: <0123456789abcdef0123456789abcdef@destack.app>",
            "References: <0123456789abcdef0123456789abcdef@destack.app>",
            " <fedcba9876543210fedcba9876543210@destack.app>",
            ...TEXT_PART,
        ].join("\r\n"),
    );
});

test("encode quoted-printable bodies", async () => {
    const { crypto } = testSimulation().environment("message");

    const message = await MimeMessage.compose(
        {
            ...DRAFT,
            text: `Price = 5 €\nTrailing space \r\nTrailing tab\t\r${"x".repeat(80)}\n.leading dot`,
        },
        crypto,
    );

    expect(message.content).toBe(
        [
            "From: Destack <notices@destack.app>",
            "To: ada@example.com",
            "Subject: New sign-in",
            "Date: Tue, 29 Sep 2026 10:00:00 +0000",
            `Message-ID: <${DIGEST}@destack.app>`,
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=utf-8",
            "Content-Transfer-Encoding: quoted-printable",
            "",
            "Price =3D 5 =E2=82=AC",
            "Trailing space=20",
            "Trailing tab=09",
            `${"x".repeat(75)}=`,
            "xxxxx",
            ".leading dot",
            "",
        ].join("\r\n"),
    );
});

test("derive the Message-ID", async () => {
    const { crypto } = testSimulation().environment("message");

    const first = await MimeMessage.compose(DRAFT, crypto);
    const resent = await MimeMessage.compose(
        {
            ...DRAFT,
            from: "Destack Notices <notices@destack.app>",
            date: new Date("2026-09-30T10:00:00Z"),
            text: "A new device signed in again.",
        },
        crypto,
    );
    const other = await MimeMessage.compose({ ...DRAFT, key: "security-notice-02" }, crypto);
    const sender = await MimeMessage.compose({ ...DRAFT, from: "alerts@destack.app" }, crypto);
    const relayed = await MimeMessage.compose(
        { ...DRAFT, from: "notices@mail.destack.app" },
        crypto,
    );

    // derive the same Message-ID across resends of one key, and another with another key or address
    expect([
        first.messageId,
        resent.messageId,
        other.messageId,
        sender.messageId,
        relayed.messageId,
    ]).toEqual([
        `<${DIGEST}@destack.app>`,
        `<${DIGEST}@destack.app>`,
        "<0226d785f39f5d91d080a62a32401cf5@destack.app>",
        "<f4578e06603c0641d26aefac781ab9f5@destack.app>",
        "<e1c4cb0bfa85996a1e1500481fbdebfa@mail.destack.app>",
    ]);
});

test("refuse structural and malformed headers", async () => {
    const { crypto } = testSimulation().environment("message");

    const longName = `X-${"a".repeat(997)}`;
    const failures = await Promise.all(
        [
            { ...DRAFT, headers: { Subject: "Other" } },
            { ...DRAFT, headers: { bcc: "eve@example.com" } },
            { ...DRAFT, headers: { "Content-Transfer-Encoding": "8bit" } },
            { ...DRAFT, headers: { "X Kind": "security" } },
            { ...DRAFT, headers: { "X-Kind:": "security" } },
            { ...DRAFT, headers: { [longName]: "security" } },
            { ...DRAFT, subject: "x".repeat(998) },
        ].map((message) => refusal(MimeMessage.compose(message, crypto))),
    );

    expect(failures).toEqual([
        ["BAD_REQUEST", "HEADER_INVALID", "header 'Subject' is invalid: set by the composer"],
        ["BAD_REQUEST", "HEADER_INVALID", "header 'bcc' is invalid: set by the composer"],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            "header 'Content-Transfer-Encoding' is invalid: set by the composer",
        ],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            `header name "X Kind" is invalid: contains a character outside printable ASCII or a colon`,
        ],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            `header name "X-Kind:" is invalid: contains a character outside printable ASCII or a colon`,
        ],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            `header '${longName}' is invalid: a line exceeds 998 characters`,
        ],
        [
            "BAD_REQUEST",
            "HEADER_INVALID",
            "header 'Subject' is invalid: a line exceeds 998 characters",
        ],
    ]);
});

test("refuse invalid inputs", async () => {
    const { crypto } = testSimulation().environment("message");

    const failures = await Promise.all(
        [
            { ...DRAFT, to: ["ada@example.com>\r\nBcc: eve@example.com"] },
            { ...DRAFT, cc: ["Ada <ada at example.com>"] },
            { ...DRAFT, to: [`${"a".repeat(65)}@example.com`] },
            { ...DRAFT, to: [`ada@${"a".repeat(64)}.example.com`] },
            { ...DRAFT, from: "notices" },
            { ...DRAFT, key: "" },
            { ...DRAFT, date: new Date("not a date") },
        ].map((message) => refusal(MimeMessage.compose(message, crypto))),
    );

    expect(failures).toEqual([
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            `address "ada@example.com>\\r\\nBcc: eve@example.com" is invalid: not a dot-atom addr-spec`,
        ],
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            `address "ada at example.com" is invalid: not a dot-atom addr-spec`,
        ],
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            `address "${"a".repeat(65)}@example.com" is invalid: not a dot-atom addr-spec`,
        ],
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            `address "ada@${"a".repeat(64)}.example.com" is invalid: not a dot-atom addr-spec`,
        ],
        [
            "BAD_REQUEST",
            "ADDRESS_INVALID",
            `address "notices" is invalid: not a dot-atom addr-spec`,
        ],
        ["BAD_REQUEST", "KEY_INVALID", "message key is invalid: empty"],
        ["BAD_REQUEST", "DATE_INVALID", "message date is invalid: not a date"],
    ]);
});

test("roundtrip within line limits", async () => {
    const { crypto } = testSimulation().environment("message");

    // compose messages from seeded random text over ASCII, controls, Latin-1, CJK and emoji
    const random = seeded(7);
    const alphabet = [...Array.from("abc XYZ.=?\t\r\n-_:;<>"), "é", "€", "日本", "😀", "\u0000"];
    for (let round = 0; round < 200; round += 1) {
        const pick = () =>
            Array.from({ length: Math.floor(random() * 120) }, () =>
                nth(alphabet, Math.floor(random() * alphabet.length)),
            ).join("");
        const subject = pick().replaceAll(/[\r\n]/gu, "");
        const text = pick();
        const message = await MimeMessage.compose({ ...DRAFT, subject, text }, crypto);

        // fit every line within the limit, and decode the subject and body back
        const lines = message.content.split("\r\n");
        expect(lines.filter((line) => line.length > LINE_LIMIT)).toEqual([]);
        expect(decodeSubject(message.content)).toBe(subject);
        expect(decodeQuotedPrintable(readBody(message.content))).toBe(
            text.replaceAll(/\r\n|\r|\n/gu, "\r\n"),
        );
    }
});

/** Read a single-part message's body. */
function readBody(content: string): string {
    return content.slice(content.indexOf("\r\n\r\n") + 4);
}

/** Unfold the Subject field and decode its encoded-words. */
function decodeSubject(content: string): string {
    // unfold the header section and take the Subject value
    const headers = content.slice(0, content.indexOf("\r\n\r\n"));
    const unfolded = headers.replaceAll("\r\n ", " ");
    const field = /^Subject:(.*)$/mu.exec(unfolded);
    if (field === null) {
        throw new TypeError("message has no subject");
    }
    const value = nth(field, 1).slice(1);
    if (!value.startsWith("=?UTF-8?B?")) {
        return value;
    }

    // join adjacent encoded-words, dropping the whitespace between them
    const words = value.split(" ").map((word) => {
        const encoded = /^=\?UTF-8\?B\?(.*)\?=$/u.exec(word);
        if (encoded === null) {
            throw new TypeError(`subject word '${word}' is not an encoded-word`);
        }

        return nth(encoded, 1);
    });

    return words.map((word) => new TextDecoder().decode(Uint8Array.fromBase64(word))).join("");
}

/** Decode a quoted-printable body into text. */
function decodeQuotedPrintable(body: string): string {
    // drop the final line break and the soft breaks, then decode the escapes as UTF-8
    const joined = body.slice(0, -2).replaceAll("=\r\n", "");
    const bytes = joined.replaceAll(
        /=([0-9A-F]{2})|([\s\S])/gu,
        (_, hex: string, literal: string) =>
            hex === undefined ? literal : String.fromCharCode(Number.parseInt(hex, 16)),
    );

    return new TextDecoder().decode(Uint8Array.from(bytes, (character) => character.charCodeAt(0)));
}

/** Seed a pseudo-random generator: mulberry32. */
function seeded(seed: number): () => number {
    let state = seed;

    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
}
