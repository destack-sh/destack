import { canonicalize, JsonValue, type schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { Glyph } from "../presentation/glyph.ts";
import { TextType, TextValue } from "../sequence/rich.ts";
import type { TextBlockType, TextInlineType, TextMarkType } from "../sequence/schema.ts";
import { Embed } from "./embed.ts";
import { Mention } from "./mention.ts";

/** The characters HTML names by entities, as writers use them. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
    ["amp", "&"],
    ["lt", "<"],
    ["gt", ">"],
    ["quot", '"'],
    ["apos", "'"],
    ["nbsp", " "],
    ["copy", "©"],
    ["hellip", "…"],
    ["mdash", "—"],
    ["ndash", "–"],
]);

/** An entity, by its name or its number. */
const ENTITY = /&(?:\w+|#\d+|#x[\da-f]+);/giu;

/** An attribute with its value in quotes, or alone. */
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gu;

/** A tag from its opening to its closing bracket, with its attributes. */
const TAG =
    /^<(?<slash>\/?)(?<name>[a-z][\w-]*)(?<attributes>(?:\s+[a-z_][\w-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(?<end>\/?)>$/iu;

/** The types whose blocks Markdown writes in its own way alone. */
const CODE_TYPES: ReadonlySet<string> = new Set(["codeBlock", "mathBlock"]);

/** The types of a table, which HTML names itself. */
const TABLE_TYPES: ReadonlySet<string> = new Set(["table", "tableRow", "tableCell"]);

/** The block types by the name of their tag. */
export const BLOCK_TYPES: ReadonlyMap<string, TextBlockType> = new Map(
    Object.values(TextType)
        .filter((type) => "kind" in type && type.kind === "block")
        .filter(({ name }) => !CODE_TYPES.has(name) && !TABLE_TYPES.has(name))
        .map((type) => [type.name === "paragraph" ? "p" : type.name, type]),
);

/** The tags of HTML itself that make blocks. */
const HTML_BLOCKS = [
    ..."details summary h1 h2 h3 h4 h5 h6 img".split(" "),
    ..."table colgroup col thead tbody tfoot tr th td".split(" "),
];

/** The names of the tags that make blocks. */
const BLOCK_NAMES = [...BLOCK_TYPES.keys(), ...HTML_BLOCKS].join("|");

/** The tags that make blocks. */
export const BLOCK_TAG = new RegExp(
    `(?<!\\\\)<\\/?(?:${BLOCK_NAMES})(?:\\s(?:[^"'<>]|"[^"<>]*"|'[^'<>]*')*)?\\/?>`,
    "giu",
);

/** The start of a line with a tag that makes a block. */
export const BLOCK_START = new RegExp(`^${BLOCK_TAG.source}`, "iu");

/** The end of a line with a tag that closes a block. */
export const BLOCK_END = new RegExp(`(?<!\\\\)<\\/(?:${BLOCK_NAMES})>\\s*$`, "iu");

/** The inline types by the name of their tag. */
export const INLINE_TYPES: ReadonlyMap<string, TextInlineType> = new Map(
    Object.values(TextType)
        .filter((type) => "kind" in type && type.kind === "inline")
        .map((type) => [type.name, type]),
);

/** The styles HTML has tags for, by the name of the tag. */
const STYLES: ReadonlyMap<string, string> = new Map([
    ["u", "underline"],
    ["b", "bold"],
    ["strong", "bold"],
    ["i", "italic"],
    ["em", "italic"],
    ["s", "strike"],
    ["del", "strike"],
    ["strike", "strike"],
    ["code", "code"],
]);

/** The marks whose value is their tag's attributes, by the name of the tag. */
const MARK_TYPES: ReadonlyMap<string, TextMarkType> = new Map([
    ["a", TextType.link],
    ["suggestion", TextType.suggestion],
]);

/** The marks that are each an attribute of a `<span>` tag. */
export const SPAN_TYPES = [TextType.color, TextType.background];

/** The values that a tag leaves out, by the name of the type. */
const DEFAULTS: ReadonlyMap<string, Readonly<Record<string, JsonValue>>> = new Map(
    Object.entries({
        heading: { isToggle: false },
        list: { style: "bullet", start: 1 },
        todo: { isChecked: false },
        callout: { icon: null, color: null },
        image: { alternative: "" },
        embed: { layout: null, width: null, align: "start" },
        column: { width: null, align: "start", background: null },
        tableRow: { background: null },
        tableCell: { background: null },
    }),
);

/** The type of a table's column, whose value a `<col>` tag has. */
export const COLUMN = { name: "column", value: TextValue.table.shape.columns.element };

/** A tag of HTML, such as `<callout color="blue">`. */
export interface HtmlTag {
    /** The name in lowercase. */
    readonly name: string;
    /** The attributes by name. */
    readonly attributes: Readonly<Record<string, string>>;
    /** Whether it opens or closes an element, or is a whole one. */
    readonly kind: "open" | "close" | "empty";
}

/** The tags for the types of rich text that Markdown has no writing for. */
export const HtmlTag = {
    /** Read a tag, undefined for any other text. */
    read(written: string): HtmlTag | undefined {
        // match a whole tag
        const groups = TAG.exec(written)?.groups;
        if (groups === undefined) {
            return undefined;
        }

        // read the value of each attribute, empty for a name alone
        const attributes = Object.fromEntries(attributesOf(groups["attributes"] ?? ""));
        const kind = groups["slash"] !== "" ? "close" : groups["end"] !== "" ? "empty" : "open";

        return { name: (groups["name"] ?? "").toLowerCase(), attributes, kind };
    },

    /** Write the tag that opens an element, or a whole one. */
    write(
        name: string,
        attributes: Readonly<Record<string, string>> = {},
        kind: "open" | "empty" = "open",
    ): string {
        const written = Object.entries(attributes).map(
            ([key, value]) => ` ${key}="${escapedHtml(value).replaceAll("\n", "&#10;")}"`,
        );

        return `<${name}${written.join("")}${kind === "empty" ? " />" : ">"}`;
    },

    /** Read the marks a tag sets on the text in it, undefined for none. */
    marks({ name, attributes }: HtmlTag): Readonly<Record<string, JsonValue>> | undefined {
        // read a style
        const style = STYLES.get(name);
        if (style !== undefined) {
            return { [style]: true };
        }

        // read a mark with a value
        const type = MARK_TYPES.get(name);
        if (type !== undefined) {
            const value = HtmlTag.value(type, attributes);

            return value === undefined ? undefined : { [type.name]: value };
        }

        // read the colors of a span
        const colors = SPAN_TYPES.flatMap((color) => {
            const value = color.value.safeParse(attributes[color.name]).data;

            return value === undefined ? [] : [[color.name, value] as const];
        });

        return name === "span" && colors.length > 0 ? Object.fromEntries(colors) : undefined;
    },

    /** Write a value of a type as attributes, without its default ones. */
    attributes(type: string, value: JsonValue): Record<string, string> {
        // write the fields that differ from the defaults
        const defaults = DEFAULTS.get(type) ?? {};
        const fields = JsonValue.isObject(value) ? JsonValue.entries(value) : [];

        return Object.fromEntries(
            fields
                .filter(([name, field]) => !JsonValue.equals(field, defaults[name]))
                .map(([name, field]) => [name, wordOf(field)]),
        );
    },

    /** Read attributes as a value of a type, undefined for an invalid one. */
    value(
        type: { readonly name: string; readonly value: schema.Schema<JsonValue> },
        attributes: Readonly<Record<string, string>>,
    ): JsonValue | undefined {
        // read a type without a value
        if (type.value.safeParse(null).success) {
            return null;
        }

        // try the next meaning of each invalid attribute, without unknown ones, until it is valid
        const value = new Map<string, JsonValue>([
            ...Object.entries(DEFAULTS.get(type.name) ?? {}),
            ...Object.entries(attributes),
        ]);
        const meanings = new Map(
            Object.entries(attributes).map(([name, text]) => [name, meaningsOf(text)]),
        );
        for (;;) {
            const read = type.value.safeParse(Object.fromEntries(value));
            if (read.success) {
                return read.data;
            }

            // leave out each unknown attribute
            let isChanged = false;
            for (const issue of read.error.issues) {
                for (const name of issue.code === "unrecognized_keys" ? issue.keys : []) {
                    isChanged = value.delete(name) || isChanged;
                }
            }

            // take the next meaning of each invalid one
            const names = new Set(
                read.error.issues.flatMap(({ path }) =>
                    path[0] === undefined ? [] : [String(path[0])],
                ),
            );
            for (const name of names) {
                const next = meanings.get(name)?.shift();
                if (next === undefined) {
                    return undefined;
                }
                value.set(name, next);
                isChanged = true;
            }

            // refuse a value that no attribute makes valid
            if (!isChanged) {
                return undefined;
            }
        }
    },
};

/** Read the attributes of a tag in order, each with an empty value for a name alone. */
export function* attributesOf(source: string): Generator<readonly [name: string, value: string]> {
    for (const [, name = "", double, single, bare] of source.matchAll(ATTRIBUTE)) {
        yield [name, unescaped(double ?? single ?? bare ?? "")];
    }
}

/** Write text for HTML. */
export function escapedHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

/** Read the character an entity stands for, the entity itself where it is unknown. */
export function entityOf(written: string): string {
    // read a name, else a number
    const name = written.slice(1, -1);
    if (!name.startsWith("#")) {
        return ENTITIES.get(name) ?? written;
    }
    const isHexadecimal = /^#x/iu.test(name);
    const point = Number.parseInt(name.slice(isHexadecimal ? 2 : 1), isHexadecimal ? 16 : 10);

    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd";
}

/** Read text with entities. */
export function unescaped(text: string): string {
    return text.replace(ENTITY, entityOf);
}

/** Write a value as text: an object's address, an icon's name, or JSON. */
export function wordOf(value: JsonValue): string {
    // write text as it is
    if (typeof value === "string") {
        return value;
    }

    // write a catalog's icon by its name, an object by its address, and any other value as JSON
    const glyph = Glyph.safeParse(value).data;
    const mark = glyph === undefined ? undefined : "emoji" in glyph ? glyph.emoji : glyph.icon;
    const object = ObjectReference.safeParse(value).data;
    if (typeof mark === "string") {
        return mark;
    } else if (object !== undefined) {
        return Mention.address(object);
    } else {
        return canonicalize(value);
    }
}

/** List the values an attribute may stand for besides its text. */
function meaningsOf(text: string): JsonValue[] {
    const json = JsonValue.parse(text);
    const object = Embed.object(text);

    return [
        ...(json === undefined ? [] : [JsonValue.of(json)]),
        ...(object === undefined ? [] : [JsonValue.of(object)]),
        { emoji: text },
        { icon: text },
    ];
}
