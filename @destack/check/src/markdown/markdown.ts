import { present } from "@destack/schema";
import type { Manifest } from "../check/manifest.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";

/** The sections of a package README, in order, the first two required. */
const README_SECTIONS = ["Overview", "Reference", "Examples", "Conventions", "Comparison"];

/** Words whose trailing period does not end a sentence. */
const ABBREVIATIONS = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|incl|Mr|Ms|Dr|St|No)\.$/u;

/** A Markdown rule failure before it is placed in its file. */
interface Finding {
    /** The rule identifier. */
    readonly code: string;
    /** The user-facing explanation. */
    readonly message: string;
    /** The zero-based line index. */
    readonly line: number;
    /** The zero-based character column. */
    readonly column: number;
    /** The zero-based character offset in the file. */
    readonly offset: number;
}

/** The region of a Markdown file a line belongs to. */
export type Region = "prose" | "front matter" | "fence" | "comment";

/** A Markdown source line and the region containing it. */
export interface SourceLine {
    /** The line text. */
    readonly text: string;
    /** The character offset where the line starts. */
    readonly start: number;
    /** The region containing the line. */
    readonly region: Region;
}

/** Check Markdown against the Destack prose rules, returning diagnostics with UTF-8 spans. */
export function checkMarkdown(
    filename: string,
    text: string,
    manifest: Manifest | undefined,
): Diagnostic[] {
    // run each rule over the classified lines
    const lines = classifyLines(text);
    const findings = [
        ...checkSentences(lines),
        ...checkHeadings(lines, /^---\n(?:.*\n)*?title:/u.test(text)),
        ...checkFences(lines),
        ...(manifest === undefined ? [] : checkReadme(lines, manifest)),
        ...(manifest === undefined ? [] : checkReadmeStructure(lines)),
    ];

    // convert character positions to UTF-8 byte offsets
    return findings
        .toSorted((left, right) => left.offset - right.offset)
        .map((finding) => {
            const prefix = text.slice(0, finding.offset);

            return {
                code: `markdown(${finding.code})`,
                message: finding.message,
                severity: "error" as const,
                filename,
                labels: [
                    {
                        span: {
                            offset: Buffer.byteLength(prefix),
                            length: 1,
                            line: finding.line + 1,
                            column: finding.column + 1,
                        },
                    },
                ],
            };
        });
}

/** Split prose lines at sentence breaks, preserving indentation and list continuation. */
export function fixMarkdown(text: string): string {
    const lines = classifyLines(text);

    return lines
        .map((line) => {
            // leave verbatim content and single-sentence lines unchanged
            const breaks = line.region === "prose" ? sentenceBoundaries(line.text) : [];
            if (!breaks.length) {
                return line.text;
            }

            // continue each sentence at the indentation of the line's content
            const match = /^(\s*(?:[-*+]|\d+\.)\s+|\s*>\s*|\s*)/u.exec(line.text);
            if (match === null) {
                throw new TypeError("the line marker pattern matches every line");
            }
            const [marker] = match;
            const indent = /^\s*>/u.test(marker) ? marker : " ".repeat(marker.length);
            const sentences: string[] = [];
            let start = 0;
            for (const position of breaks) {
                sentences.push(line.text.slice(start, position).trimEnd());
                start = position;
            }
            sentences.push(line.text.slice(start));

            return sentences
                .map((sentence, index) => (index ? indent + sentence.trimStart() : sentence))
                .join("\n");
        })
        .join("\n");
}

/** Mark front matter, fenced code and HTML comment lines as verbatim. */
export function classifyLines(text: string): SourceLine[] {
    // start outside any region, or inside front matter when the file opens with it
    const lines: SourceLine[] = [];
    let fence: string | undefined;
    let isFrontMatter = text.startsWith("---\n");
    let isComment = false;
    let start = 0;
    for (const [index, line] of text.split("\n").entries()) {
        // track the region each line belongs to
        const trimmed = line.trim();
        const opensFence = /^(```|~~~)/u.exec(trimmed)?.[1];
        let region: Region = "prose";
        if (isFrontMatter) {
            region = "front matter";
        } else if (isComment) {
            region = "comment";
        } else if (fence !== undefined || opensFence !== undefined) {
            region = "fence";
        } else if (trimmed.startsWith("<!--")) {
            region = "comment";
        }
        lines.push({ text: line, start, region });
        start += line.length + 1;

        // leave the region at its closing line
        if (isFrontMatter && index > 0 && trimmed === "---") {
            isFrontMatter = false;
        } else if (fence !== undefined && trimmed.startsWith(fence)) {
            fence = undefined;
        } else if (
            fence === undefined &&
            opensFence !== undefined &&
            !isFrontMatter &&
            !isComment
        ) {
            fence = opensFence;
        }
        if (trimmed.startsWith("<!--") && !trimmed.includes("-->")) {
            isComment = true;
        } else if (isComment && trimmed.includes("-->")) {
            isComment = false;
        }
    }

    return lines;
}

/** Report prose lines that have more than one sentence. */
function checkSentences(lines: readonly SourceLine[]): Finding[] {
    return lines.flatMap((line, index) =>
        line.region === "prose"
            ? sentenceBoundaries(line.text)
                  .slice(0, 1)
                  .map((column) => ({
                      code: "one-sentence-per-line",
                      message: "start each sentence on its own line",
                      line: index,
                      column,
                      offset: line.start + column,
                  }))
            : [],
    );
}

/** Find where sentences after the first start on a prose line. */
function sentenceBoundaries(line: string): number[] {
    // skip headings, tables and link definitions
    if (/^\s*(?:#|\||\[[^\]]+\]:)/u.test(line)) {
        return [];
    }

    // blank inline code and link targets so their punctuation is ignored
    const masked = line
        .replace(/`[^`]*`/gu, (code) => "x".repeat(code.length))
        .replace(/\]\([^)]*\)/gu, (target) => "x".repeat(target.length));

    // start a sentence after terminal punctuation followed by a capital or code
    const breaks: number[] = [];
    for (const match of masked.matchAll(/[.?!]["')\]*_]*\s+(?=[*_"([]*[A-Z`])/gu)) {
        const end = match.index + match[0].length;
        const before = masked.slice(0, match.index + 1);
        const isListMarker = /^\s*(?:>\s*)*\d+\.$/u.test(before);
        if (!isListMarker && !ABBREVIATIONS.test(before) && !/(?:^|\s)[A-Z]\.$/u.test(before)) {
            breaks.push(end);
        }
    }

    return breaks;
}

/** Report skipped heading levels, and more than one title when front matter has none. */
function checkHeadings(lines: readonly SourceLine[], hasTitle: boolean): Finding[] {
    // track the previous level and the number of titles
    const findings: Finding[] = [];
    let previous = 0;
    let titles = 0;
    for (const [index, line] of lines.entries()) {
        // read ATX heading levels outside verbatim regions
        const heading = line.region === "prose" ? /^#{1,6}(?=\s)/u.exec(line.text) : undefined;
        if (!heading) {
            continue;
        }
        const level = heading[0].length;

        // allow one title and one level deeper at a time
        titles += level === 1 ? 1 : 0;
        if (level === 1 && titles > 1 && !hasTitle) {
            findings.push({
                code: "single-title",
                message: "use one top-level heading per file",
                line: index,
                column: 0,
                offset: line.start,
            });
        } else if (previous && level > previous + 1) {
            findings.push({
                code: "heading-increment",
                message: `use heading level ${previous + 1} here`,
                line: index,
                column: 0,
                offset: line.start,
            });
        }
        previous = level;
    }

    return findings;
}

/** Report a package README whose title or first line differs from its package. */
function checkReadme(lines: readonly SourceLine[], manifest: Manifest): Finding[] {
    // read the name and description the package's checks require
    const name = present(manifest.name, "the package's name");
    const description = present(manifest.description, "the package's description");

    // find the title and the first prose line after it
    const title = lines.findIndex((line) => line.region === "prose" && line.text.startsWith("# "));
    const index = lines.findIndex(
        (line, at) => at > title && line.region === "prose" && line.text.trim() !== "",
    );
    const titled = lines[title];
    const line = lines[index];
    const findings: Finding[] = [];

    // require the package's name as the title
    if (titled !== undefined && titled.text !== `# ${name}`) {
        findings.push({
            code: "readme-title",
            message: `title the README with the package's name: '# ${name}'`,
            line: title,
            column: 0,
            offset: titled.start,
        });
    }

    // require the package's description as the first line
    if (line !== undefined && line.text !== description) {
        findings.push({
            code: "readme-description",
            message: `start the README with the package's description: '${description}'`,
            line: index,
            column: 0,
            offset: line.start,
        });
    }

    return findings;
}

/** Report a README that leaves the standard: its sections, its Overview list and its parts. */
function checkReadmeStructure(lines: readonly SourceLine[]): Finding[] {
    // read the sections, the Reference subsections and the Overview list
    const findings: Finding[] = [];
    const sections: { readonly title: string; readonly line: number }[] = [];
    const subsections: string[] = [];
    const listed: { readonly title: string; readonly line: number }[] = [];
    for (const [index, line] of lines.entries()) {
        // skip code, front matter and comments
        if (line.region !== "prose") {
            continue;
        }

        // collect headings and the bold names of the Overview's numbered list
        const section = /^## (.+)$/u.exec(line.text)?.[1];
        const subsection = /^### (.+)$/u.exec(line.text)?.[1];
        const item = /^\d+\. \*\*(.+?)\*\*: /u.exec(line.text)?.[1];
        const current = sections.at(-1)?.title;
        if (section !== undefined) {
            sections.push({ title: section, line: index });
        } else if (subsection !== undefined && current === "Reference") {
            subsections.push(subsection);
        } else if (item !== undefined && current === "Overview") {
            listed.push({ title: item, line: index });
        }
    }

    // leave a new package's README alone until it has its first section
    if (sections.length === 0) {
        return findings;
    }

    // require the sections in the standard's order, Overview and Reference first
    const titles = sections.map((section) => section.title);
    const expected = README_SECTIONS.filter((title, index) => index < 2 || titles.includes(title));
    const misplaced = sections.find((section, index) => section.title !== expected[index]);
    if (misplaced !== undefined || titles.length !== expected.length) {
        const line = misplaced?.line ?? 0;
        findings.push({
            code: "readme-structure",
            message: `order the sections as ${README_SECTIONS.join(", ")}, the last three when needed`,
            line,
            column: 0,
            offset: lines[line]?.start ?? 0,
        });
    }

    // require the Overview to list the Reference subsections in order
    const names = listed.map((item) => item.title);
    if (names.join("\n") !== subsections.join("\n")) {
        const overview = sections.find((section) => section.title === "Overview")?.line ?? 0;
        findings.push({
            code: "readme-structure",
            message: `list the Reference subsections in the Overview as '1. **Name**: …', in order: ${subsections.join(", ")}`,
            line: overview,
            column: 0,
            offset: lines[overview]?.start ?? 0,
        });
    }

    // require each part to be one or two sentences, then a listing
    let previous: Block = "heading";
    let sentences: number[] = [];
    let isSectioned = false;
    for (const [index, line] of lines.entries()) {
        // take the kind of block the line starts or continues
        const block = blockOf(line, lines[index - 1]);
        if (block === undefined) {
            continue;
        }

        // report a listing that follows a heading, another listing, or more than two sentences
        if (block.isStart && block.kind === "listing" && previous !== "prose") {
            findings.push(partFinding("lead the listing with a sentence", index, lines));
        } else if (block.isStart && block.kind === "listing" && sentences.length > 2) {
            const third = sentences[2] ?? index;
            findings.push(partFinding("lead the listing with one or two sentences", third, lines));
        }

        // report sentences that a heading ends before any listing
        if (block.kind === "heading" && isSectioned && sentences.length > 0) {
            const first = sentences[0] ?? index;
            findings.push(partFinding("follow the sentences with a listing", first, lines));
        }

        // count the sentences of the part, from the first section on
        if (block.kind === "prose") {
            sentences.push(index);
        } else {
            sentences = [];
        }
        isSectioned ||= line.text.startsWith("## ");
        previous = block.kind;
    }

    // report sentences that end the file before any listing
    const last = sentences[0];
    if (last !== undefined && isSectioned) {
        findings.push(partFinding("follow the sentences with a listing", last, lines));
    }

    return findings;
}

/** Report a part of a README at a line. */
function partFinding(message: string, line: number, lines: readonly SourceLine[]): Finding {
    return { code: "readme-structure", message, line, column: 0, offset: lines[line]?.start ?? 0 };
}

/** The kinds of block a README part is made of. */
type Block = "heading" | "prose" | "listing";

/** Read the kind of block a line belongs to and whether it starts it, none for a blank line. */
function blockOf(
    line: SourceLine,
    before: SourceLine | undefined,
): { readonly kind: Block; readonly isStart: boolean } | undefined {
    // continue a code block to its closing fence, blank lines included
    if (line.region === "fence") {
        return { kind: "listing", isStart: before?.region !== "fence" };
    }

    // skip blank lines and comments
    const trimmed = line.text.trim();
    if (trimmed === "" || line.region === "comment" || line.region === "front matter") {
        return undefined;
    }

    // a table or a list is a listing, started where the line before is not one
    const isListing = trimmed.startsWith("|") || /^([-*+]|\d+\.)\s/u.test(trimmed);
    if (isListing) {
        const isContinued =
            before !== undefined &&
            before.text.trim() !== "" &&
            (before.text.trim().startsWith("|") ||
                /^([-*+]|\d+\.)\s/u.test(before.text.trim()) ||
                /^\s/u.test(line.text));

        return { kind: "listing", isStart: !isContinued };
    }

    return { kind: trimmed.startsWith("#") ? "heading" : "prose", isStart: true };
}

/** Report fenced code blocks without a language. */
function checkFences(lines: readonly SourceLine[]): Finding[] {
    // track whether the next fence opens or closes a block
    const findings: Finding[] = [];
    let isOpen = false;
    for (const [index, line] of lines.entries()) {
        // alternate between opening and closing fences
        const trimmed = line.text.trim();
        if (!/^(```|~~~)/u.test(trimmed)) {
            continue;
        }
        if (!isOpen && /^(```|~~~)\s*$/u.test(trimmed)) {
            findings.push({
                code: "fenced-code-language",
                message: "name the language of the code block",
                line: index,
                column: 0,
                offset: line.start,
            });
        }
        isOpen = !isOpen;
    }

    return findings;
}
