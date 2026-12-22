/** The most bytes of a line before it folds, by RFC 5545 3.1 and RFC 6350 3.2. */
const LINE_BYTES = 75;

/** The first bytes of a UTF-8 character after its first one, as a mask and its value. */
const CONTINUATION = { mask: 0xc0, value: 0x80 } as const;

/** The name of a line or a parameter. */
const NAME = "[A-Za-z0-9-]+";

/** The start of a line: its group, its name, then a parameter or the value. */
const START = new RegExp(`^(?:(${NAME})\\.)?(${NAME})(?=[;:])`, "u");

/** A parameter: its name, absent before vCard 3, and its values, quoted or bare. */
const PARAMETER = new RegExp(
    `^;(?:(${NAME})=)?((?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)`,
    "u",
);

/** A value of a parameter, quoted or bare. */
const PARAMETER_VALUE = /"([^"]*)"|([^",]+)/gu;

/** The characters a parameter value escapes, by RFC 6868. */
const CARETS: Readonly<Record<string, string>> = { "^n": "\n", "^'": '"', "^^": "^" };

/** A line of vCard 2.1 in quoted-printable, with the lines it goes on in after each `=`. */
const QUOTED_LINE = /^[^:\r\n]*QUOTED-PRINTABLE[^:\r\n]*:(?:[^\r\n]*=\r?\n)*[^\r\n]*/gimu;

/** The character sets files are written in, by their labels in the WHATWG Encoding Standard. */
const CHARSETS = [
    "utf-8",
    "us-ascii",
    "iso-8859-1",
    "iso-8859-2",
    "iso-8859-15",
    "windows-1250",
    "windows-1251",
    "windows-1252",
    "koi8-r",
    "shift_jis",
    "euc-jp",
    "euc-kr",
    "gb2312",
    "gbk",
    "gb18030",
    "big5",
] as const;

/** The parameters of a line, each with its values, by name in upper case. */
export type FileParameters = Readonly<Record<string, readonly string[]>>;

/** A line of a calendar or contact file, by RFC 5545 and RFC 6350. */
export interface FileLine {
    /** The group tying it to other lines of a contact. */
    readonly group?: string;
    /** The name in upper case, such as DTSTART. */
    readonly name: string;
    /** The parameters. */
    readonly parameters: FileParameters;
    /** The value as the file has it, a text value escaped. */
    readonly value: string;
}

/** The text values of lines. */
export const FileText = {
    /** Escape a text as one value. */
    escape(text: string): string {
        return text
            .replaceAll(/[\\;,]/gu, String.raw`\$&`)
            .replaceAll(/\r\n|\r|\n/gu, String.raw`\n`);
    },

    /** Read one text value. */
    unescape(value: string): string {
        return value.replaceAll(/\\(.)/gu, (_match, letter: string) =>
            letter === "n" || letter === "N" ? "\n" : letter,
        );
    },

    /** Split a value at each separator that is not escaped, each part read as text. */
    split(value: string, separator: "," | ";"): string[] {
        // step over each escaped character with the one before it
        const parts = [""];
        for (const [token] of value.matchAll(/\\.|[^\\]/gu)) {
            if (token === separator) {
                parts.push("");
            } else {
                parts.push(`${parts.pop() ?? ""}${token}`);
            }
        }

        return parts.map((part) => FileText.unescape(part));
    },
};

/** A component of a calendar or contact file: its lines, and the components in it. */
export class FileComponent {
    /** The name in upper case, such as VEVENT. */
    readonly name: string;
    /** The lines. */
    readonly lines: readonly FileLine[];
    /** The components in it. */
    readonly components: readonly FileComponent[];

    /** Read the components of a file, refusing text that is no such file. */
    static parse(text: string): FileComponent[] {
        // unfold the lines, numbered as components read them
        const rows = text
            .replace(/^\uFEFF/u, "")
            .replaceAll(/\r?\n[ \t]/gu, "")
            .replaceAll(QUOTED_LINE, (line) => line.replaceAll(/=\r?\n/gu, ""))
            .split(/\r?\n|\r/u)
            .filter((row) => row.trim() !== "");

        // open a component at each BEGIN, and close it at its END
        const found: FileComponent[] = [];
        const open: { name: string; lines: FileLine[]; components: FileComponent[] }[] = [];
        for (const row of rows) {
            const line = parseLine(row);
            const current = open.at(-1);
            if (line.name === "BEGIN") {
                open.push({ name: line.value.trim().toUpperCase(), lines: [], components: [] });
            } else if (current === undefined) {
                throw new TypeError(`line '${row}' is invalid: outside a component`);
            } else if (line.name !== "END") {
                current.lines.push(line);
            } else if (line.value.trim().toUpperCase() !== current.name) {
                throw new TypeError(`line '${row}' is invalid: it ends '${current.name}'`);
            } else {
                open.pop();
                const { name, lines, components } = current;
                const parents = open.at(-1)?.components ?? found;
                parents.push(new FileComponent(name, lines, components));
            }
        }

        // refuse a file that stops midway
        const left = open.at(-1);
        if (left !== undefined) {
            throw new TypeError(`component '${left.name}' is invalid: it has no end`);
        }

        return found;
    }

    /** Set the name, the lines and the components in it. */
    constructor(
        name: string,
        lines: readonly FileLine[],
        components: readonly FileComponent[] = [],
    ) {
        this.name = name;
        this.lines = lines;
        this.components = components;
    }

    /** Find the first line of a name. */
    line(name: string): FileLine | undefined {
        return this.lines.find((line) => line.name === name);
    }

    /** Read the first line of a name as text. */
    text(name: string): string | undefined {
        const line = this.line(name);

        return line === undefined ? undefined : FileText.unescape(line.value);
    }

    /** Write it as a file has it, its long lines folded. */
    toString(): string {
        const lines = [{ name: "BEGIN", parameters: {}, value: this.name }, ...this.lines].map(
            (line) => `${fold(writeLine(line))}\r\n`,
        );
        const end = `END:${this.name}\r\n`;

        return [...lines, ...this.components.map(String), end].join("");
    }
}

/** Read an unfolded line. */
function parseLine(row: string): FileLine {
    // read the group and the name
    const start = START.exec(row);
    const [matched, group, name] = start ?? [];
    if (matched === undefined || name === undefined) {
        throw new TypeError(`line '${row}' is invalid: it has no name`);
    }

    // read each parameter, one without a name as a type
    let rest = row.slice(matched.length);
    const parameters: Record<string, readonly string[]> = {};
    for (let match = PARAMETER.exec(rest); match !== null; match = PARAMETER.exec(rest)) {
        const key = (match[1] ?? "TYPE").toUpperCase();
        const values = [...(match[2] ?? "").matchAll(PARAMETER_VALUE)].map(([, quoted, bare]) =>
            (quoted ?? bare ?? "").replaceAll(/\^[n'^]/gu, (escape) => CARETS[escape] ?? escape),
        );
        parameters[key] = [...(parameters[key] ?? []), ...values];
        rest = rest.slice(match[0].length);
    }
    if (!rest.startsWith(":")) {
        throw new TypeError(`line '${row}' is invalid: it has no value`);
    }

    // read a quoted-printable value, which vCard 2.1 also writes without the parameter's name
    const encodings = [...(parameters["ENCODING"] ?? []), ...(parameters["TYPE"] ?? [])];
    const isQuoted = encodings.some((each) => each.toUpperCase() === "QUOTED-PRINTABLE");
    const value = rest.slice(1);

    return {
        ...(group === undefined ? {} : { group }),
        name: name.toUpperCase(),
        parameters,
        value: isQuoted ? unquote(value, parameters["CHARSET"]?.[0] ?? "utf-8") : value,
    };
}

/** Read a quoted-printable value, its line breaks escaped as later versions write them. */
function unquote(value: string, charset: string): string {
    // find the character set
    const known = CHARSETS.find((each) => each === charset.toLowerCase());
    if (known === undefined) {
        throw new TypeError(`character set '${charset}' is unknown`);
    }

    // read each run of bytes in it
    const decoder = new TextDecoder(known);
    const text = value.replaceAll(/(?:=[0-9A-F]{2})+/giu, (run) =>
        decoder.decode(Uint8Array.fromHex(run.replaceAll("=", ""))),
    );

    return text.replaceAll(/\r\n|\r|\n/gu, String.raw`\n`);
}

/** Write a line before it folds. */
function writeLine({ group, name, parameters, value }: FileLine): string {
    // quote each parameter value that has a separator
    const written = Object.entries(parameters).map(([key, values]) => {
        const escaped = values.map((each) => {
            const text = each.replaceAll("^", "^^").replaceAll("\n", "^n").replaceAll('"', "^'");

            return /[;:,]/u.test(text) ? `"${text}"` : text;
        });

        return `;${key}=${escaped.join(",")}`;
    });

    return `${group === undefined ? "" : `${group}.`}${name}${written.join("")}:${value}`;
}

/** Fold a line after at most 75 bytes, between characters. */
function fold(line: string): string {
    // cut the bytes, stepping back to the start of a character
    const bytes = new TextEncoder().encode(line);
    const decoder = new TextDecoder();
    const rows: string[] = [];
    let start = 0;
    while (start < bytes.length) {
        // leave a byte for the space a further row starts with
        let end = Math.min(bytes.length, start + LINE_BYTES - (start === 0 ? 0 : 1));
        while (
            end < bytes.length &&
            ((bytes[end] ?? 0) & CONTINUATION.mask) === CONTINUATION.value
        ) {
            end -= 1;
        }
        rows.push(decoder.decode(bytes.subarray(start, end)));
        start = end;
    }

    return rows.join("\r\n ");
}
