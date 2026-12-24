import { canonicalize, type JsonValue, schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import type { TextSpan } from "../sequence/index.ts";
import { InlineIcon } from "./icon.ts";
import { Mention, type MentionForm } from "./mention.ts";

/** The value of a link. */
const Link = schema.looseObject({ href: schema.string() });

/** The characters that open and close each mark, the outermost first. */
const ENDS: Readonly<Record<string, string>> = { bold: "**", italic: "_", strike: "~~" };

/** The marks Markdown writes, the outermost first. */
const MARKS = ["link", ...Object.keys(ENDS)];

/** A letter or digit, which a mark's characters join rather than open or close. */
const WORD = /[\p{L}\p{N}]/u;

/** A letter or digit with another character after, as a lone one may be written by its number. */
const START_OF_WORD = /^[\p{L}\p{N}]./su;

/** The characters Markdown may read as more than themselves, except an underscore in a word. */
const SPECIAL =
    /[\\`*~[\]<&#$]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|!(?=\[)|(?<=https?|ftp|mailto|xmpp):|(?<=www)\.|@(?=[\p{L}\p{N}_-])/giu;

/** The start of a line that Markdown may read as a block's. */
const START = /^(\s*)(\d{1,9}(?=[.)])|(?=[>+=|-]))/gmu;

/** A stretch of text with the same marks, the space around it apart. */
interface Run {
    /** The text. */
    readonly text: string;
    /** What it writes as: text, code, a formula, an icon or a mention's label. */
    readonly kind: "text" | "code" | "math" | "icon" | "mention";
    /** Its marks but code, by what tells them apart. */
    readonly marks: ReadonlyMap<string, { readonly type: string; readonly value: JsonValue }>;
}

/** Writes text with marks as Markdown, a mark staying open over the stretches that share it. */
export class Writer {
    /** The Markdown so far. */
    #text = "";
    /** Whether a mark closed that a letter right after would open again. */
    #isClosed = false;
    /** The marks that are open, the innermost last. */
    readonly #open: string[] = [];

    /** Write spans: a mention in its form, a formula as TeX, an icon as an image or a word. */
    static write(
        spans: readonly TextSpan[],
        label: (subject: Subject) => string = (subject) => subject.id,
        form: MentionForm = "link",
    ): string {
        // close what each stretch does not share, and open what it adds, the longest first,
        //  but none at a space
        const writer = new Writer();
        const runs = runsOf(spans, label, form);
        for (const [index, run] of runs.entries()) {
            const shared = writer.#open.findIndex((key) => !run.marks.has(key));
            writer.#close(shared === -1 ? writer.#open.length : shared, runs[index - 1]);
            const lasting = (key: string): number => {
                const end = runs.findIndex((each, at) => at > index && !each.marks.has(key));

                return end === -1 ? runs.length : end;
            };
            const added = [...run.marks.keys()]
                .filter((key) => !isSpace(run) && !writer.#open.includes(key))
                .toSorted((one, other) => lasting(other) - lasting(one));
            writer.#run(run, added);
        }
        writer.#close(0, runs.at(-1));

        return writer.#text;
    }

    /** Write a stretch within the marks it opens. */
    #run(run: Run, added: readonly string[]): void {
        // write an address that stands for itself alone
        const [key] = added;
        const only = added.length === 1 && key !== undefined ? run.marks.get(key) : undefined;
        const href = only?.type === "link" ? Link.safeParse(only.value).data?.href : undefined;
        const written =
            run.kind === "code"
                ? codeOf(run.text)
                : run.kind === "math"
                  ? `$${run.text}$`
                  : run.kind === "icon"
                    ? run.text
                    : run.kind === "mention"
                      ? `@${escaped(run.text)}`
                      : escaped(run.text);
        const isFirst = this.#open.length === 0 && run.marks.size === 1;
        if (
            isFirst &&
            run.kind === "text" &&
            href === run.text &&
            /^[a-z][a-z0-9+.-]+:[^\s<>]+$/iu.test(href)
        ) {
            this.#add(`<${href}>`);

            return;
        }

        // open its marks, a letter before them apart
        for (const [index, each] of added.entries()) {
            const type = run.marks.get(each)?.type ?? "";
            const isLast = index === added.length - 1;
            const isWord = isLast && START_OF_WORD.test(written);
            if (type === "link") {
                this.#text = this.#text.replace(/!$/u, "\\!");
                this.#add("[");
            } else {
                if (type === "italic" || !isWord) {
                    this.#text = this.#text.replace(/[\p{L}\p{N}]$/u, encoded);
                }
                this.#add(ENDS[type] ?? "");
            }
            this.#open.push(each);
        }
        this.#add(written);
    }

    /** Close the marks above a depth, those of the last stretch. */
    #close(depth: number, last: Run | undefined): void {
        while (this.#open.length > depth) {
            const mark = last?.marks.get(this.#open.pop() ?? "");
            const isWord = WORD.test(this.#text.at(-1) ?? "");
            const href = Link.safeParse(mark?.value).data?.href ?? "";
            this.#text +=
                mark?.type === "link" ? `](${addressOf(href)})` : (ENDS[mark?.type ?? ""] ?? "");
            this.#isClosed = mark?.type !== "link" && (mark?.type === "italic" || !isWord);
        }
    }

    /** Add Markdown, a letter right after a mark that closed apart from it. */
    #add(written: string): void {
        this.#text += this.#isClosed ? written.replace(/^[\p{L}\p{N}]/u, encoded) : written;
        this.#isClosed = false;
    }
}

/** Write an address, within brackets where it has any or a space. */
export function addressOf(href: string): string {
    const safe = href.replace(/[<>\n]/gu, encodeURIComponent);

    return /[\s()]/u.test(safe) || safe === "" ? `<${safe}>` : safe;
}

/** Split spans into stretches, the space between two with the marks both have. */
function runsOf(
    spans: readonly TextSpan[],
    label: (subject: Subject) => string,
    form: MentionForm,
): Run[] {
    // put what has the same marks together
    const joined: Run[] = [];
    for (const [index, span] of spans.entries()) {
        const math = "node" in span && span.node.type === "math" ? span.node.value : undefined;
        const icon = "node" in span ? InlineIcon.of(span.node) : undefined;
        const subject = "node" in span ? Mention.of(span.node) : undefined;

        // write a formula as its own stretch
        if (typeof math === "string") {
            joined.push({ text: math, kind: "math", marks: new Map() });
            continue;
        }
        // write an icon as an image, or as a word for a person to read
        else if (icon !== undefined) {
            const text = form === "text" ? InlineIcon.word(icon) : InlineIcon.markdown(icon);
            joined.push({ text, kind: "icon", marks: new Map() });
            continue;
        }
        // write a mention as its label, linked where a character beside it would join its word
        else if (subject !== undefined) {
            const isJoined =
                /[\p{L}\p{N}_@]$/u.test(textOf(spans[index - 1])) ||
                /^[\p{L}\p{N}_-]/u.test(textOf(spans[index + 1]));
            const isLinked = form === "link" || (form === "word" && isJoined);
            const value = { href: Mention.address(subject) };
            const link = [`link ${canonicalize(value)}`, { type: "link", value }] as const;
            const marks = new Map(isLinked ? [link] : []);
            joined.push({ text: label(subject), kind: "mention", marks });
            continue;
        }
        // skip any other node
        else if (!("text" in span)) {
            continue;
        }

        // put a text's marks with those before it
        const marks = new Map(
            MARKS.filter((type) => span.marks?.[type] !== undefined).map((type) => {
                const value = span.marks?.[type] ?? null;

                return [`${type} ${canonicalize(value)}`, { type, value }] as const;
            }),
        );
        const kind = span.marks?.["code"] === undefined ? "text" : "code";
        const last = joined.at(-1);
        const isSame =
            last?.kind === kind &&
            last.marks.size === marks.size &&
            [...marks.keys()].every((key) => last.marks.has(key));
        if (isSame) {
            joined[joined.length - 1] = { ...last, text: last.text + span.text };
        } else {
            joined.push({ text: span.text, kind, marks });
        }
    }

    // take the space around a text apart, but within code, formulas and icons
    const runs = joined.flatMap((run) => {
        const pieces =
            run.kind !== "text" ? [run.text] : run.text.match(/^\s+|\S(?:[\s\S]*\S)?|\s+$/gu);

        return (pieces ?? []).map((text) => ({ ...run, text }));
    });

    // mark the space as both sides of it are
    return runs.map((run, index) => {
        const sides = [
            runs.slice(0, index).findLast((each) => !isSpace(each)),
            runs.slice(index).find((each) => !isSpace(each)),
        ];
        const marks = [...run.marks].filter(([key]) =>
            sides.every((side) => side?.marks.has(key) === true),
        );

        return isSpace(run) ? { ...run, marks: new Map(marks) } : run;
    });
}

/** Read a span's text, empty for a node or none. */
function textOf(span: TextSpan | undefined): string {
    return span !== undefined && "text" in span ? span.text : "";
}

/** Report whether a stretch is space, which no mark opens or closes at. */
function isSpace({ text, kind }: Run): boolean {
    return kind === "text" && text.trim() === "";
}

/** Write code between more backticks than it has, apart from its own at its ends. */
function codeOf(text: string): string {
    // put a space beside a backtick at an end, and beside space that would be taken off
    const longest = Math.max(0, ...Array.from(text.matchAll(/`+/gu), ([run]) => run.length));
    const fence = "`".repeat(longest + 1);
    const isPadded = /^`|`$|^ [\s\S]*[^ ][\s\S]* $/u.test(text);

    return isPadded ? `${fence} ${text} ${fence}` : fence + text + fence;
}

/** Escape the characters of a text that Markdown may read as more than themselves. */
function escaped(text: string): string {
    return text
        .replace(SPECIAL, (character) => `\\${character}`)
        .replace(START, (_, space: string, number: string) => `${space}${number}\\`);
}

/** Write a character by its number, as a letter that joins no mark. */
function encoded(character: string): string {
    return `&#${String(character.codePointAt(0))};`;
}
