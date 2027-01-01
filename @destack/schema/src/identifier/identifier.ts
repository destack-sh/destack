import * as z from "zod";
import { brand } from "./brand.ts";
import type { DigestCrypto } from "../digest/digest.ts";
import { Uuid, type UuidEnvironment } from "./uuid.ts";

/** The characters of a UUID's canonical text form, RFC 9562. */
const UUID_LENGTH = 36;

/** The position of a UUID's version digit in its text form (RFC 9562 4.2). */
const VERSION_POSITION = 14;

/** The literal prefix at the start of an identifier pattern. */
const PREFIX_PATTERN = /^\^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)-/u;

/** The canonical lowercase UUIDv7, or name-based UUIDv8, representation from RFC 9562. */
const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[78][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/** The text of a UUID's bytes 11 to 13, random bits after a UUIDv7's counter (RFC 9562 5.7). */
const POSITION_RANGE = { start: 26, end: 32 } as const;

/** The positions bytes 11 to 13 take: 2^24. */
const POSITION_LIMIT = 2 ** 24;

/** The characters of a compact identifier: base 32 without i, l, o and u, in order. */
const COMPACT_CHARACTERS = "0123456789abcdefghjkmnpqrstvwxyz";

/** The bits of a character of a compact identifier. */
const CHARACTER_BITS = 5;

/** The characters of a compact identifier: a UUID's 128 bits at 5 bits each, rounded up. */
const COMPACT_LENGTH = 26;

/** The hexadecimal digits of a UUID. */
const UUID_DIGITS = 32;

/** The identifier validators by prefix, each built and registered once. */
const VALIDATORS = new Map<string, z.ZodString>();

/** A prefixed UUIDv7, or named UUIDv8, identifier. */
export type Identifier<Prefix extends string> = z.output<ReturnType<typeof identifier<Prefix>>>;

/** Define a typed entity identifier with a lowercase prefix and a UUIDv7 or UUIDv8 suffix. */
export function identifier<const Prefix extends string>(
    prefix: Prefix,
): z.core.$ZodBranded<z.ZodString, Prefix> {
    // reuse the prefix's validator
    const known = VALIDATORS.get(prefix);
    if (known !== undefined) {
        return brand<Prefix>(known);
    }

    // refuse a prefix that is not literal and unambiguous before appending the UUID
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(prefix)) {
        throw new TypeError(`invalid identifier prefix: '${prefix}'`);
    }

    // match the prefix followed by a UUIDv7 or UUIDv8, and register the validator
    const validator = z.string().regex(new RegExp(`^${prefix}-${UUID_PATTERN}$`, "u"));
    VALIDATORS.set(prefix, validator);

    return brand<Prefix>(validator);
}

/** The validator matching an identifier of any valid prefix, built once. */
const ANY_IDENTIFIER = z
    .string()
    .regex(new RegExp(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-${UUID_PATTERN}$`, "u"))
    .brand<string>();

/** Define an identifier of any entity kind: any lowercase prefix and a UUIDv7 or UUIDv8 suffix. */
export function anyIdentifier(): z.core.$ZodBranded<z.ZodString, string> {
    return ANY_IDENTIFIER;
}

/** Create and read prefixed identifiers. */
export const Identifier = {
    /** Create a new identifier with a prefix at the environment's time from its randomness. */
    create<const Prefix extends string>(
        prefix: Prefix,
        environment: UuidEnvironment,
    ): Identifier<Prefix> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a prefix and a UUIDv7 make an identifier
        return `${prefix}-${Uuid.v7(environment)}` as Identifier<Prefix>;
    },

    /** Hash a name in a namespace into a prefixed UUIDv8 identifier, the same everywhere. */
    async hash<const Prefix extends string>(
        prefix: Prefix,
        namespace: Uuid,
        name: string,
        crypto: DigestCrypto,
    ): Promise<Identifier<Prefix>> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a prefix and a UUIDv8 make an identifier
        return `${prefix}-${await Uuid.v8(namespace, name, crypto)}` as Identifier<Prefix>;
    },

    /** Derive a request object's identifier: the request's time and bits as a UUIDv7. */
    derive<const Prefix extends string>(
        prefix: Prefix,
        requestId: string,
        position?: number,
    ): Identifier<Prefix> {
        // mark the request's bits as a UUIDv7
        const head = requestId.slice(0, VERSION_POSITION);
        const tail = requestId.slice(VERSION_POSITION + 1);
        const uuid = `${head}7${tail}`;
        if (position === undefined) {
            return identifier(prefix).parse(`${prefix}-${uuid}`);
        }

        // write the position over bytes 11 to 13
        if (!Number.isInteger(position) || position < 0 || position >= POSITION_LIMIT) {
            throw new RangeError(`identifier position '${position}' is outside 0 to 2^24`);
        }
        const width = POSITION_RANGE.end - POSITION_RANGE.start;
        const written = position.toString(16).padStart(width, "0");
        const positioned = `${uuid.slice(0, POSITION_RANGE.start)}${written}${uuid.slice(POSITION_RANGE.end)}`;

        return identifier(prefix).parse(`${prefix}-${positioned}`);
    },

    /** Filter the values that are identifiers of a prefix, in their order. */
    filter<const Prefix extends string>(
        prefix: Prefix,
        values: readonly unknown[],
    ): Identifier<Prefix>[] {
        // parse each value by the prefix's validator
        const validator = identifier(prefix);

        return values.flatMap((value) => {
            const parsed = validator.safeParse(value);

            return parsed.success ? [parsed.data] : [];
        });
    },

    /** Write an identifier's UUID in 26 characters, in the order of the UUIDs. */
    compact(value: Identifier<string>): string {
        const bits = BigInt(`0x${Identifier.uuid(value).replaceAll("-", "")}`);

        return Array.from({ length: COMPACT_LENGTH }, (_, index) => {
            const shift = BigInt(CHARACTER_BITS * (COMPACT_LENGTH - 1 - index));

            return COMPACT_CHARACTERS.charAt(Number(BigInt.asUintN(CHARACTER_BITS, bits >> shift)));
        }).join("");
    },

    /** Read the identifier of a prefix a compact text writes, absent for other text. */
    expand<const Prefix extends string>(
        prefix: Prefix,
        text: string,
    ): Identifier<Prefix> | undefined {
        // read each character's bits, refusing another length or character
        const values = Array.from(text.toLowerCase(), (each) => COMPACT_CHARACTERS.indexOf(each));
        if (values.length !== COMPACT_LENGTH || values.includes(-1)) {
            return undefined;
        }
        const bits = values.reduce(
            (sum, value) => (sum << BigInt(CHARACTER_BITS)) | BigInt(value),
            0n,
        );

        // write the UUID, refusing another version
        const digits = bits.toString(16).padStart(UUID_DIGITS, "0");
        const uuid = digits.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u, "$1-$2-$3-$4-$5");

        return identifier(prefix).safeParse(`${prefix}-${uuid}`).data;
    },

    /** Read the UUID an identifier ends with. */
    uuid(value: Identifier<string>): string {
        return value.slice(-UUID_LENGTH);
    },

    /** Read the prefix an identifier starts with, its type's identity. */
    prefix(value: Identifier<string>): string {
        return value.slice(0, -UUID_LENGTH - 1);
    },

    /** Read the identity of the identifiers a schema's pattern takes, if it takes identifiers. */
    identity(pattern: string): string | undefined {
        // match one literal prefix followed by the UUID
        const prefix = PREFIX_PATTERN.exec(pattern)?.[1];

        return pattern === `^${prefix}-${UUID_PATTERN}$` ? prefix : undefined;
    },
};
