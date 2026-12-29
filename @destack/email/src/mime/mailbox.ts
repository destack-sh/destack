import { nth } from "@destack/schema";
import { MailError } from "../error/error.ts";
import { Header } from "./header.ts";

/** A dot-atom local part, which needs no quoting and no SMTPUTF8. */
const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/u;

/** A hostname label of letters, digits and hyphens between them. */
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/u;

/** The longest address in a path: RFC 5321 limits a path to 256 octets with angle brackets. */
const MAX_ADDRESS_LENGTH = 254;

/** The longest local part: RFC 5321 section 4.5.3.1.1 limits it to 64 octets. */
const MAX_LOCAL_PART_LENGTH = 64;

/** The longest domain: RFC 5321 section 4.5.3.1.2 limits it to 255 octets. */
const MAX_DOMAIN_LENGTH = 255;

/** The longest domain label: RFC 1035 section 2.3.4 limits it to 63 octets. */
const MAX_LABEL_LENGTH = 63;

/** A display name of atoms split by spaces, which needs no quoting. */
const ATOM_PHRASE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?: [A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/u;

/** A display name of printable ASCII, which quoting leaves as it is. */
const PRINTABLE = /^[\x20-\x7E]*$/u;

/** A mailbox written with a display name: the name, then the address in angle brackets. */
const NAMED_MAILBOX = /^(.*)<([^<>]*)>$/u;

/** The characters that end a word of an address list. */
const WORD_END = /[\s,;"<>()]/u;

/** An RFC 5322 mailbox: an address with an optional display name. */
export class Mailbox {
    /** The addr-spec, such as ada@example.com. */
    readonly address: string;
    /** The display name, such as Ada Lovelace, absent for a bare address. */
    readonly name: string | undefined;

    /** Create a mailbox, refusing an address outside the dot-atom form. */
    constructor(address: string, name?: string) {
        // require an address fit for a path
        if (!Mailbox.isAddress(address)) {
            throw MailError.of(
                "ADDRESS_INVALID",
                `address ${JSON.stringify(address)} is invalid: not a dot-atom addr-spec`,
            );
        }
        this.address = address;
        this.name = name;
    }

    /** Parse a mailbox written as `Name <address>`, `"Quoted Name" <address>` or a bare address. */
    static parse(text: string): Mailbox {
        // split a display name from its address in angle brackets
        const named = NAMED_MAILBOX.exec(text.trim());
        if (named === null) {
            return new Mailbox(text.trim());
        }

        // unquote a quoted display name
        const name = nth(named, 1).trim();
        const isQuoted = name.length >= 2 && name.startsWith('"') && name.endsWith('"');
        const unquoted = isQuoted ? name.slice(1, -1).replaceAll(/\\(.)/gu, "$1") : name;

        return new Mailbox(nth(named, 2), unquoted === "" ? undefined : unquoted);
    }

    /** Read the address list of a stranger's header, without groups and invalid addresses. */
    static list(value: string): Mailbox[] {
        // read the tokens before decoding, as an encoded name can contain a comma
        const mailboxes: Mailbox[] = [];
        let words: string[] = [];
        let bracketed: string | undefined;
        const end = () => {
            // take a bare address, else the words as the name
            const text = Header.decodeWords(words.join(" ")).trim();
            const address = bracketed ?? text;
            if (Mailbox.isAddress(address)) {
                const isNamed = text !== "" && text !== address;
                mailboxes.push(new Mailbox(address, isNamed ? text : undefined));
            }
            words = [];
            bracketed = undefined;
        };
        for (const { kind, text } of tokensOf(value)) {
            if (kind === "separator") {
                end();
            } else if (kind === "address") {
                bracketed = text.trim();
            }
            // start a group anew after its name
            else if (kind === "word" && text.endsWith(":")) {
                words = [];
            } else {
                words.push(text);
            }
        }
        end();

        return mailboxes;
    }

    /** Report whether text is a dot-atom addr-spec within the RFC 5321 length limits. */
    static isAddress(text: string): boolean {
        const at = text.lastIndexOf("@");
        const localPart = text.slice(0, at);

        return (
            at !== -1 &&
            text.length <= MAX_ADDRESS_LENGTH &&
            localPart.length <= MAX_LOCAL_PART_LENGTH &&
            LOCAL_PART.test(localPart) &&
            Mailbox.isDomain(text.slice(at + 1))
        );
    }

    /** Report whether text is a domain of hostname labels within the RFC 5321 length limits. */
    static isDomain(text: string): boolean {
        const labels = text.split(".");

        return (
            text.length <= MAX_DOMAIN_LENGTH &&
            labels.every((label) => label.length <= MAX_LABEL_LENGTH && LABEL.test(label))
        );
    }

    /** Name a sender this mailbox sends for, before its own name. */
    via(sender: string): Mailbox {
        const name = this.name === undefined ? sender : `${sender} via ${this.name}`;

        return new Mailbox(this.address, name);
    }

    /** The domain after the address's `@`. */
    get domain(): string {
        return this.address.slice(this.address.lastIndexOf("@") + 1);
    }

    /** Write the mailbox as header tokens: the display name, then the address. */
    tokens(): string[] {
        // write only a bare address
        const name = this.name;
        if (name === undefined) {
            return [this.address];
        }

        // write the display name as atoms, a quoted string folded at spaces, or encoded-words
        const address = `<${this.address}>`;
        if (ATOM_PHRASE.test(name) && !name.includes("=?")) {
            return [...name.split(" "), address];
        } else if (PRINTABLE.test(name)) {
            return [...`"${name.replaceAll(/["\\]/gu, "\\$&")}"`.split(" "), address];
        } else {
            return [...Header.encodeWords(name), address];
        }
    }
}

/** Read the tokens of an address list in one pass, without comments and spaces. */
function* tokensOf(value: string): Generator<{
    readonly kind: "word" | "quoted" | "address" | "separator";
    readonly text: string;
}> {
    let at = 0;
    while (at < value.length) {
        // read a quoted text, up to the end without a closing mark
        const first = value.charAt(at);
        let end = at + 1;
        if (first === '"') {
            let text = "";
            while (end < value.length && value.charAt(end) !== first) {
                end += value.charAt(end) === "\\" ? 1 : 0;
                text += value.charAt(end);
                end += 1;
            }
            end += 1;
            yield { kind: "quoted", text };
        }
        // skip a comment with the comments inside
        else if (first === "(") {
            let depth = 1;
            while (end < value.length && depth > 0) {
                const character = value.charAt(end);
                depth += character === "(" ? 1 : character === ")" ? -1 : 0;
                end += character === "\\" ? 2 : 1;
            }
        } else if (first === "<") {
            const close = value.indexOf(">", at);
            end = close === -1 ? value.length : close + 1;
            yield { kind: "address", text: value.slice(at + 1, close === -1 ? undefined : close) };
        } else if (first === "," || first === ";") {
            yield { kind: "separator", text: first };
        } else if (!WORD_END.test(first)) {
            while (end < value.length && !WORD_END.test(value.charAt(end))) {
                end += 1;
            }
            yield { kind: "word", text: value.slice(at, end) };
        }
        at = end;
    }
}
