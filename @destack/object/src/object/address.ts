import type { Condition } from "@destack/db";
import { Identifier, schema } from "@destack/schema";
import { Numbered } from "../trait/numbered.ts";
import type { ObjectType } from "./object.ts";

/** The most characters of a title an address has, about ten words. */
const WORDS_LENGTH = 60;

/** The character between the words of an address, its identifier last. */
const SEPARATOR = "-";

/** How the addresses of a type's objects are written and read. */
export class ObjectAddress {
    /** The schema of an exact address: an identifier, a live number or a key. */
    readonly schema: schema.Schema<string>;

    /** The type. */
    readonly #type: ObjectType;

    /** Write and read the addresses of a type. */
    constructor(type: ObjectType) {
        // refer to the type
        this.#type = type;

        // accept the identifier, a live number, or the key
        const { idSchema, keySchema, numbering } = type;
        const schemas = [
            idSchema,
            ...(numbering?.identifier === "live"
                ? [schema.string().regex(Numbered.pattern(numbering))]
                : []),
            ...(keySchema === undefined ? [] : [keySchema]),
        ];
        this.schema = schemas.length === 1 ? idSchema : schema.union(schemas);
    }

    /** Write an object's address: its numbered identifier, its key, or its title and identifier. */
    write(row: Readonly<Record<string, unknown>>): string {
        // write the number of a numbered object, after its key where it has one
        const type = this.#type;
        const { number, identifier: numbered } = row;
        if (type.numbering?.identifier === "live" && typeof number === "number") {
            const hasKey = typeof numbered === "string" && /^\p{L}/u.test(numbered);

            return hasKey ? numbered : String(number);
        }

        // write the key of an object that keeps it, in lower case where that reads back
        const isKeyed = Object.keys(type.lifecycle.unique).every(
            (mark) => (row[mark] ?? null) === null,
        );
        const key = isKeyed ? type.readKey(row) : undefined;
        if (key !== undefined) {
            const lower = key.toLowerCase();

            return this.parse(lower) === key ? lower : key;
        }

        // write the whole identifier where a key is required but the row lacks it, as a reference does
        const id = schema.identifier(type.identity).parse(row["id"]);
        if (this.#isKeyRequired()) {
            return id;
        }

        // write the words of the title before the identifier
        const { title, address } = type.presentation;
        const shown = address === "identifier" || title === undefined ? undefined : row[title];
        const words = typeof shown === "string" ? ObjectAddress.#words(shown) : [];

        return [...words, Identifier.compact(id)].join(SEPARATOR);
    }

    /** Read a typed word as an exact address, a key in either case, absent for another word. */
    parse(word: string): string | undefined {
        // read the identifier a word ends in, unless every object has a key
        const type = this.#type;
        const id =
            type.identifies(word) || this.#isKeyRequired()
                ? undefined
                : Identifier.expand(type.identity, word.slice(word.lastIndexOf(SEPARATOR) + 1));
        const words = [word, word.toUpperCase(), word.toLowerCase()];

        return id ?? words.find((each) => this.schema.safeParse(each).success);
    }

    /** Read the text of a page's path as an exact address, its number without a key. */
    parsePath(text: string): string | undefined {
        // read the number alone, as a move changes the key
        const address = this.parse(text);
        const number =
            address === undefined || this.identify(address) !== "number"
                ? undefined
                : Numbered.parse(this.#type, address);

        return number === undefined
            ? address
            : Numbered.format(Numbered.numbering(this.#type), undefined, number);
    }

    /** Read the column an exact address selects by: the identifier, the number or the key. */
    identify(address: string): string {
        // select by identifier, by a live number, else by key
        const type = this.#type;
        const isNumbered =
            type.numbering?.identifier === "live" && Numbered.parse(type, address) !== undefined;
        if (type.identifies(address)) {
            return "id";
        } else if (isNumbered) {
            return "number";
        }

        return type.keyed ?? "id";
    }

    /** Match the object an exact address selects, in a scope if given. */
    match(scope: string | undefined, address: string): Condition {
        // match a number with any key written before it
        const type = this.#type;
        const field = this.identify(address);
        const scoped = scope === undefined ? {} : { scope };
        if (field === "number") {
            return { ...scoped, ...Numbered.match(type, address) };
        }

        // match the identifier, a text key, or a reference key's identifier
        const isKey = field === type.keyed;
        const isReference = isKey && (type.fields[field]?.reference ?? "none") !== "none";

        return {
            ...scoped,
            [field]: isReference ? { id: address } : address,
            ...(isKey ? type.lifecycle.unique : {}),
        };
    }

    /** Report whether every object has a key, which its addresses always use. */
    #isKeyRequired(): boolean {
        const { keyed, fields } = this.#type;

        return keyed !== undefined && fields[keyed]?.required === true;
    }

    /** Read the words of a title without accents, up to the length. */
    static #words(title: string): string[] {
        // separate the letters and digits of each word
        const words = title
            .normalize("NFKD")
            .replaceAll(/\p{M}/gu, "")
            .toLowerCase()
            .split(/[^\p{L}\p{N}]+/u)
            .filter((word) => word !== "");

        // cut after the last whole word within the length
        const end = words.findIndex(
            (_, index) => words.slice(0, index + 1).join(SEPARATOR).length > WORDS_LENGTH,
        );

        return end === -1 ? words : words.slice(0, end);
    }
}
