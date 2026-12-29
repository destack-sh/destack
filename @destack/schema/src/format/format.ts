import * as z from "zod";
import { Digest, type DigestCrypto } from "../digest/digest.ts";

/** A package name, such as `@destack/build`: its scope, then its name. */
const PACKAGE = /^@([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/u;

/** A format's name within its package, such as `bundle`. */
const NAME = /^[a-z][a-z0-9-]*$/u;

/** A number in a tag or a protocol, without leading zeros. */
const NUMBER = /^(?:0|[1-9]\d*)$/u;

/** A format's tag as written: `<scope>.<package>.<name>/<number>`. */
export type FormatTag = `${string}.${string}.${string}/${number}`;

/** A format as a WebSocket subprotocol: `<scope>.<package>.<name>.<number>`. */
export type FormatProtocol = `${string}.${string}.${string}.${number}`;

/** A format's shape as its test compares it: the tag, the oldest number and the digest. */
export interface FormatDescription {
    /** The tag this code writes. */
    readonly format: FormatTag;
    /** The oldest number this code reads. */
    readonly oldest: number;
    /** The digest of the shape's description. */
    readonly digest: Digest;
}

/** A stored format or a live protocol of a package: its name, its current and oldest numbers. */
export class Format {
    /** The package that declares the format, such as `@destack/build`. */
    readonly domain: string;
    /** The name within the package, such as `bundle`. */
    readonly name: string;
    /** The number this code writes and offers. */
    readonly current: number;
    /** The oldest number this code reads. */
    readonly oldest: number;
    /** The tag and the protocol before their number, such as `destack.build.bundle`. */
    readonly stem: `${string}.${string}.${string}`;

    /** Declare a package's format with its current number and the oldest it reads. */
    constructor(
        domain: string,
        name: string,
        numbers: { readonly current: number; readonly oldest: number },
    ) {
        // refuse a package or a name a tag cannot carry
        const [, scope, unscoped] = PACKAGE.exec(domain) ?? [];
        if (scope === undefined || unscoped === undefined || !NAME.test(name)) {
            throw new TypeError(
                `format '${name}' of '${domain}' is invalid: must be a package and a lowercase name`,
            );
        }

        // keep the package, the name, the numbers and the stem they write
        this.domain = domain;
        this.name = name;
        this.current = numbers.current;
        this.oldest = numbers.oldest;
        this.stem = `${scope}.${unscoped}.${name}`;
    }

    /** The tag this code writes, such as `destack.build.bundle/7`. */
    get tag(): FormatTag {
        return this.#tag(this.current);
    }

    /** The subprotocol of the current number, such as `destack.object.store.1`. */
    get protocol(): FormatProtocol {
        return this.#protocol(this.current);
    }

    /** The subprotocols of each number in the range, newest first. */
    get protocols(): readonly FormatProtocol[] {
        return Array.from({ length: this.current - this.oldest + 1 }, (_, index) =>
            this.#protocol(this.current - index),
        );
    }

    /** The schema of a field with a tag in the range, which refuses any other value. */
    field(): z.ZodType<FormatTag> {
        // list each tag in the range, so the field's description states the range
        const tags = Array.from({ length: this.current - this.oldest + 1 }, (_, index) =>
            this.#tag(this.oldest + index),
        );

        return z.enum(tags, { error: (issue) => this.#refusal("/", issue.input) });
    }

    /** Compare a tag with the range, absent for another format's or a malformed tag. */
    compare(tag: unknown): "older" | "readable" | "newer" | undefined {
        // read the tag's number
        const number = typeof tag === "string" ? this.#number("/", tag) : undefined;
        if (number === undefined) {
            return undefined;
        }

        // place it against the range
        if (number < this.oldest) {
            return "older";
        } else if (number > this.current) {
            return "newer";
        } else {
            return "readable";
        }
    }

    /** Digest a description of the shape this format covers, beside its tag and oldest number. */
    async describe(shape: unknown, crypto: DigestCrypto): Promise<FormatDescription> {
        return { format: this.tag, oldest: this.oldest, digest: await Digest.json(shape, crypto) };
    }

    /** Select the newest offered protocol in the range, refusing an offer without one. */
    select(offered: readonly string[]): FormatProtocol {
        // read the numbers of this format's protocols, as an offer lists credentials beside them
        const own = offered.filter((protocol) => this.#number(".", protocol) !== undefined);
        const numbers = own.map((protocol) => this.#number(".", protocol) ?? this.oldest - 1);
        const read = numbers.filter((number) => number >= this.oldest && number <= this.current);

        // refuse an offer with no protocol in the range
        if (read.length === 0) {
            throw new TypeError(this.#refusal(".", own.length === 0 ? undefined : own.join(", ")));
        }

        return this.#protocol(Math.max(...read));
    }

    /** Write the tag of a number. */
    #tag(number: number): FormatTag {
        return `${this.stem}/${number}`;
    }

    /** Write the protocol of a number. */
    #protocol(number: number): FormatProtocol {
        return `${this.stem}.${number}`;
    }

    /** Read the number of this format's tag or protocol, absent for any other value. */
    #number(separator: "/" | ".", value: string): number | undefined {
        const prefix = `${this.stem}${separator}`;
        const rest = value.slice(prefix.length);

        return value.startsWith(prefix) && NUMBER.test(rest) ? Number(rest) : undefined;
    }

    /** State why a written value is refused, and the range this code reads. */
    #refusal(separator: "/" | ".", value: unknown): string {
        // state the range in the value's writing
        const { stem } = this;
        const range = `this reads '${stem}${separator}${this.oldest}' to '${stem}${separator}${this.current}'`;

        // refuse a missing value
        if (value === undefined) {
            return `format '${stem}' is required: ${range}`;
        }

        // refuse this format's other numbers as unsupported, and any other value as invalid
        const text = typeof value === "string" ? value : JSON.stringify(value);
        const isOwn = text.split(", ").every((each) => this.#number(separator, each) !== undefined);

        return `format '${text}' is ${isOwn ? "not supported" : "invalid"}: ${range}`;
    }
}
