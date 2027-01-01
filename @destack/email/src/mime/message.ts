import { Digest, type DigestCrypto } from "@destack/schema";
import { MailError } from "../error/error.ts";
import { Header } from "./header.ts";
import { Mailbox } from "./mailbox.ts";

/** The hex digits of a Message-ID and a boundary: 128 bits, unique at any mail volume. */
const DIGEST_HEX_LENGTH = 32;

/** The longest quoted-printable line before its `=`: RFC 2045 limits lines to 76 characters. */
const QUOTED_PRINTABLE_LIMIT = 75;

/** The longest line of base64 in a body (RFC 2045 6.8). */
const BASE64_LINE_LENGTH = 76;

/** A media type without parameters, such as image/png. */
const MEDIA_TYPE = /^[\w.+-]+\/[\w.+-]+$/u;

/** A content identifier without its angle brackets (RFC 2392). */
const CONTENT_ID = /^[\w.+-]+(?:@[\w.-]+)?$/u;

/** A file name that needs no escapes in quotes. */
const QUOTABLE_NAME = /^[\x20\x21\x23-\x5B\x5D-\x7E]+$/u;

/** An RFC 5322 field name: printable ASCII except the colon. */
const FIELD_NAME = /^[\x21-\x39\x3B-\x7E]+$/u;

/** The fields the composer writes itself, in lower case, which extra headers may not repeat. */
const STRUCTURAL_HEADERS = new Set([
    "from",
    "to",
    "cc",
    "bcc",
    "reply-to",
    "subject",
    "date",
    "message-id",
    "mime-version",
    "content-type",
    "content-transfer-encoding",
]);

/** A reference to a file whose bytes stand outside a message, in lines of base64. */
export interface FileReference {
    /** The key of the file. */
    readonly file: string;
}

/** A file of a message. */
export interface Attachment {
    /** The file's name. */
    readonly name: string;
    /** The media type, such as image/png. */
    readonly type: string;
    /** The bytes, or a reference to a file that the sender inserts. */
    readonly content: Uint8Array | FileReference;
    /** The identifier of a file shown in the HTML body. */
    readonly contentId?: string;
}

/** The fields a sender writes, which the composer turns into an RFC 5322 message. */
export interface Draft {
    /** The author's mailbox, whose domain ends the Message-ID. */
    readonly from: string | Mailbox;
    /** The primary recipients' mailboxes. */
    readonly to: readonly string[];
    /** The carbon copy recipients' mailboxes. */
    readonly cc?: readonly string[];
    /** The blind copy recipients' mailboxes, which the provider removes. */
    readonly bcc?: readonly string[];
    /** The mailbox replies go to. */
    readonly replyTo?: string;
    /** The subject line. */
    readonly subject: string;
    /** The origination time. */
    readonly date: Date;
    /** The idempotency key the Message-ID digests with the From address, unique per sender. */
    readonly key: string;
    /** The plain text body. */
    readonly text: string;
    /** The HTML body, which makes the message multipart/alternative after the text. */
    readonly html?: string;
    /** The files. */
    readonly files?: readonly Attachment[];
    /** The extra header fields, written after the structural ones. */
    readonly headers?: Readonly<Record<string, string>>;
}

/** The texts of a message in order, and the references to files between. */
type MimeBody = readonly (string | FileReference)[];

/** A composed RFC 5322 message with MIME bodies, ready for SMTP DATA. */
export class MimeMessage {
    /** The author's mailbox as the From header writes it. */
    readonly from: string;
    /** The Message-ID, in angle brackets. */
    readonly messageId: string;
    /** The texts in 7-bit ASCII, lines ending in CRLF, and the references between. */
    readonly body: MimeBody;

    /** Create a composed message. */
    private constructor(from: string, messageId: string, body: MimeBody) {
        this.from = from;
        this.messageId = messageId;
        this.body = body;
    }

    /** Read the message as one text, refusing one with references. */
    get content(): string {
        return this.body
            .map((piece) => {
                if (typeof piece !== "string") {
                    throw new TypeError(`message is invalid: refers to file '${piece.file}'`);
                }

                return piece;
            })
            .join("");
    }

    /** Compose a draft: its headers, then its text body or both bodies as alternatives. */
    static async compose(draft: Draft, crypto: DigestCrypto): Promise<MimeMessage> {
        // refuse an empty key and an invalid date
        if (draft.key === "") {
            throw MailError.of("KEY_INVALID", "message key is invalid: empty");
        } else if (Number.isNaN(draft.date.getTime())) {
            throw MailError.of("DATE_INVALID", "message date is invalid: not a date");
        }

        // derive the Message-ID and the boundary from the digest of the From address and the key
        const from = typeof draft.from === "string" ? Mailbox.parse(draft.from) : draft.from;
        const digest = await digestKey(from.address, draft.key, crypto);
        const author = from.tokens().join(" ");
        const messageId = `<${digest}@${from.domain}>`;

        // write the structural headers, skipping empty address lists
        const to = draft.to.map((mailbox) => Mailbox.parse(mailbox));
        const cc = (draft.cc ?? []).map((mailbox) => Mailbox.parse(mailbox));
        const bcc = (draft.bcc ?? []).map((mailbox) => Mailbox.parse(mailbox));
        const headers = [
            Header.mailboxes("From", [from]),
            ...(to.length === 0 ? [] : [Header.mailboxes("To", to)]),
            ...(cc.length === 0 ? [] : [Header.mailboxes("Cc", cc)]),
            ...(bcc.length === 0 ? [] : [Header.mailboxes("Bcc", bcc)]),
            ...(draft.replyTo === undefined
                ? []
                : [Header.mailboxes("Reply-To", [Mailbox.parse(draft.replyTo)])]),
            Header.unstructured("Subject", draft.subject),
            new Header("Date", [writeDate(draft.date)]),
            new Header("Message-ID", [messageId]),
            new Header("MIME-Version", ["1.0"]),
        ];

        // write the extra headers, refusing a malformed or structural field
        for (const [name, value] of Object.entries(draft.headers ?? {})) {
            if (!FIELD_NAME.test(name)) {
                throw MailError.of(
                    "HEADER_INVALID",
                    `header name ${JSON.stringify(name)} is invalid: contains a character outside printable ASCII or a colon`,
                );
            } else if (STRUCTURAL_HEADERS.has(name.toLowerCase())) {
                throw MailError.of(
                    "HEADER_INVALID",
                    `header '${name}' is invalid: set by the composer`,
                );
            }
            headers.push(Header.unstructured(name, value));
        }

        // write the text and the HTML
        const { text, html, files = [] } = draft;
        const plain = writePart("text/plain", text);
        const body =
            html === undefined
                ? plain
                : writeMultipart("alternative", `=_${digest}`, [
                      plain,
                      writePart("text/html", html),
                  ]);

        // add the files the HTML shows, then the others
        const shown = files.filter((file) => file.contentId !== undefined);
        const others = files.filter((file) => file.contentId === undefined);
        const related =
            shown.length === 0
                ? body
                : writeMultipart("related", `=_related_${digest}`, [body, ...shown.map(writeFile)]);
        const content =
            others.length === 0
                ? related
                : writeMultipart("mixed", `=_mixed_${digest}`, [related, ...others.map(writeFile)]);

        return new MimeMessage(author, messageId, [writeHeaders(headers), ...content]);
    }
}

/** Digest a sender's address and a key with SHA-256 for a Message-ID and a boundary. */
async function digestKey(address: string, key: string, crypto: DigestCrypto): Promise<string> {
    // join the two with a space, which no address contains
    const digest = await Digest.of(`${address} ${key}`, crypto);

    return digest.slice(0, DIGEST_HEX_LENGTH);
}

/** Write header fields in order. */
function writeHeaders(headers: readonly Header[]): string {
    return headers.map((header) => header.write()).join("");
}

/** Write one UTF-8 body part: its content headers, a blank line, and its quoted-printable body. */
function writePart(type: "text/plain" | "text/html", body: string): MimeBody {
    const headers = writeHeaders([
        new Header("Content-Type", [`${type};`, "charset=utf-8"]),
        new Header("Content-Transfer-Encoding", ["quoted-printable"]),
    ]);

    return [`${headers}\r\n${writeQuotedPrintable(body)}\r\n`];
}

/** Write a multipart body. */
function writeMultipart(
    subtype: "alternative" | "related" | "mixed",
    boundary: string,
    parts: readonly MimeBody[],
): MimeBody {
    const type = new Header("Content-Type", [`multipart/${subtype};`, `boundary="${boundary}"`]);
    const written = parts.flatMap((part) => [`--${boundary}\r\n`, ...part]);

    return [`${type.write()}\r\n`, ...written, `--${boundary}--\r\n`];
}

/** Write a file as a base64 body part. */
function writeFile(file: Attachment): MimeBody {
    // refuse a malformed media type or identifier
    const { name, type, content, contentId } = file;
    if (!MEDIA_TYPE.test(type)) {
        throw MailError.of(
            "HEADER_INVALID",
            `media type ${JSON.stringify(type)} is invalid: must be a type and a subtype`,
        );
    } else if (contentId !== undefined && !CONTENT_ID.test(contentId)) {
        throw MailError.of(
            "HEADER_INVALID",
            `content id ${JSON.stringify(contentId)} is invalid: must be letters, digits and dots`,
        );
    }

    // write its headers
    const isShown = contentId !== undefined;
    const headers = writeHeaders([
        new Header("Content-Type", [type]),
        new Header("Content-Transfer-Encoding", ["base64"]),
        new Header("Content-Disposition", [
            isShown ? "inline;" : "attachment;",
            writeFileName(name),
        ]),
        ...(isShown ? [new Header("Content-ID", [`<${contentId}>`])] : []),
    ]);

    // write the bytes in lines, or refer to the file
    const written = "file" in content ? content : writeLines(content);

    return [`${headers}\r\n`, written, "\r\n"];
}

/** Write bytes in lines of base64, without a break at the end (RFC 2045 6.8). */
function writeLines(bytes: Uint8Array): string {
    // cut the text into lines
    const encoded = bytes.toBase64();
    const lines: string[] = [];
    for (let at = 0; at < encoded.length; at += BASE64_LINE_LENGTH) {
        lines.push(encoded.slice(at, at + BASE64_LINE_LENGTH));
    }

    return lines.join("\r\n");
}

/** Write a file name as a parameter, with UTF-8 escapes where needed (RFC 2231). */
function writeFileName(name: string): string {
    // write a plain name in quotes
    if (QUOTABLE_NAME.test(name)) {
        return `filename="${name}"`;
    }

    // escape the other names in UTF-8
    const bytes = new TextEncoder().encode(name);
    const escaped = Array.from(bytes, (byte) => {
        const character = String.fromCharCode(byte);

        return /[\w.-]/u.test(character)
            ? character
            : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    });

    return `filename*=UTF-8''${escaped.join("")}`;
}

/** Write an RFC 5322 date-time in UTC, such as `Tue, 29 Sep 2026 10:00:00 +0000`. */
function writeDate(date: Date): string {
    return date.toUTCString().replace("GMT", "+0000");
}

/** Encode text as RFC 2045 quoted-printable UTF-8 with CRLF line breaks and soft breaks. */
function writeQuotedPrintable(text: string): string {
    // encode each line apart, since line breaks stay literal
    const encoder = new TextEncoder();
    const lines = text.split(/\r\n|\r|\n/u).map((line) => {
        // escape each byte outside literal ASCII, and whitespace ending the line
        const bytes = encoder.encode(line);
        const pieces = Array.from(bytes, (byte, index) => {
            const isLiteral =
                (byte >= 0x21 && byte <= 0x7e && byte !== 0x3d) ||
                ((byte === 0x20 || byte === 0x09) && index < bytes.length - 1);

            return isLiteral
                ? String.fromCharCode(byte)
                : `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;
        });

        // break softly before a piece that would overrun the line
        const written: string[] = [];
        let current = "";
        for (const piece of pieces) {
            if (current.length + piece.length > QUOTED_PRINTABLE_LIMIT) {
                written.push(`${current}=`);
                current = "";
            }
            current += piece;
        }
        written.push(current);

        return written.join("\r\n");
    });

    return lines.join("\r\n");
}
