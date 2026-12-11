import * as z from "zod";
import { Digest, type DigestCrypto } from "../digest/digest.ts";
import type { JsonObject } from "../json/json.ts";
import { present } from "../presence/presence.ts";

/** A package name, such as `@destack/build`: its scope, then its name. */
const PACKAGE = /^@([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/u;

/** A format's name within its package, such as `bundle`. */
const NAME = /^[a-z][a-z0-9-]*$/u;

/** A number as a tag or a token writes it, without leading zeros. */
const NUMBER = /^(?:0|[1-9]\d*)$/u;

/** A format's tag as written: `<scope>.<package>.<name>/<number>`. */
export type FormatTag = `${string}.${string}.${string}/${number}`;

/** A format's token as an HTTP token writes it: `<scope>.<package>.<name>.<number>`. */
export type FormatToken = `${string}.${string}.${string}.${number}`;

/** A format's shape as its test compares it: the tag, the oldest number and the digest. */
export interface FormatDescription {
    /** The tag this code writes. */
    readonly format: FormatTag;
    /** The oldest number this code reads. */
    readonly oldest: number;
    /** The digest of the shape's description. */
    readonly digest: Digest;
}

/** A step from a value of one number of a format to the next number's shape. */
export type FormatStep = (value: JsonObject) => JsonObject;

/** A stored format or a live protocol of a package: its name, its numbers and the steps between. */
export class Format<Step = FormatStep> {
    /** The package that declares the format, such as `@destack/build`. */
    readonly domain: string;
    /** The name within the package, such as `bundle`. */
    readonly name: string;
    /** The number this code writes and offers. */
    readonly current: number;
    /** The oldest number this code reads. */
    readonly oldest: number;
    /** The step from each older number in the range to the next, by the number it reads. */
    readonly steps: Readonly<Record<number, Step>>;
    /** The tag and the token before their number, such as `destack.build.bundle`. */
    readonly stem: `${string}.${string}.${string}`;

    /** Declare a format: its current number, the oldest it reads and the steps between. */
    constructor(
        domain: string,
        name: string,
        numbers: {
            readonly current: number;
            readonly oldest: number;
            readonly steps: Readonly<Record<number, Step>>;
        },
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
        this.steps = numbers.steps;
        this.stem = `${scope}.${unscoped}.${name}`;

        // refuse a range without a step from each older number, or a step outside it
        const read = Object.keys(numbers.steps).map(Number);
        for (let number = this.oldest; number < this.current; number++) {
            if (!read.includes(number)) {
                throw new TypeError(
                    `format '${this.#tag(number)}' is invalid: no step reads it as '${this.#tag(number + 1)}'`,
                );
            }
        }
        const outside = read.find((number) => number < this.oldest || number >= this.current);
        if (outside !== undefined) {
            throw new TypeError(
                `format '${this.#tag(outside)}' is invalid: its step is outside the range '${this.oldest}' to '${this.current}'`,
            );
        }
    }

    /** The tag this code writes, such as `destack.build.bundle/7`. */
    get tag(): FormatTag {
        return this.#tag(this.current);
    }

    /** The token this code offers where a slash cannot travel, such as `destack.object.store.1`. */
    get token(): FormatToken {
        return this.#token(this.current);
    }

    /** The schema of a field with a tag in the range, which refuses any other value. */
    field(): z.ZodType<FormatTag> {
        // list each tag in the range, so the field's description states the range
        const tags = Array.from({ length: this.current - this.oldest + 1 }, (_, index) =>
            this.#tag(this.oldest + index),
        );

        return z.enum(tags, { error: (issue) => this.#refusal("/", issue.input) });
    }

    /** Digest a description of the shape this format covers, beside its tag and oldest number. */
    async describe(shape: unknown, crypto: DigestCrypto): Promise<FormatDescription> {
        return { format: this.tag, oldest: this.oldest, digest: await Digest.json(shape, crypto) };
    }

    /** Convert a value an older number in the range wrote to the current one, step by step. */
    upgrade(this: Format, value: JsonObject): JsonObject {
        // leave a value outside the range as written, which its field then refuses
        const tag = value["format"];
        let number = typeof tag === "string" ? this.#number("/", tag) : undefined;
        if (number === undefined || number < this.oldest || number > this.current) {
            return value;
        }

        // take each step from the number written up to the current one, which the range declares
        let upgraded = value;
        while (number < this.current) {
            const step = present(this.steps[number], `the step from '${this.#tag(number)}'`);
            number += 1;
            upgraded = { ...step(upgraded), format: this.#tag(number) };
        }

        return upgraded;
    }

    /** Select the newest offered token in the range, refusing an offer without one. */
    select(offered: readonly string[]): FormatToken {
        // read the numbers of this format's tokens, as an offer lists credentials beside them
        const own = offered.filter((token) => this.#number(".", token) !== undefined);
        const numbers = own.map((token) => this.#number(".", token) ?? this.oldest - 1);
        const read = numbers.filter((number) => number >= this.oldest && number <= this.current);

        // refuse an offer with no token in the range
        if (read.length === 0) {
            throw new TypeError(this.#refusal(".", own.length === 0 ? undefined : own.join(", ")));
        }

        return this.#token(Math.max(...read));
    }

    /** Write the tag of a number. */
    #tag(number: number): FormatTag {
        return `${this.stem}/${number}`;
    }

    /** Write the token of a number. */
    #token(number: number): FormatToken {
        return `${this.stem}.${number}`;
    }

    /** Read the number of this format's tag or token, absent for any other value. */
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
