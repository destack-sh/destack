import { expect, test } from "vitest";
import type { Manifest } from "../check/manifest.ts";
import { checkMarkdown, fixMarkdown } from "./index.ts";

/** Codes reported for a Markdown document, a package README when given its manifest. */
function codes(text: string, manifest?: Manifest): string[] {
    return checkMarkdown("note.md", text, manifest).map((diagnostic) => {
        if (diagnostic.code === undefined) {
            throw new TypeError("a markdown finding has no code");
        }

        return diagnostic.code;
    });
}

test("split one sentence per line", () => {
    // report and fix a line with two sentences, preserving list indentation
    const text = "# Notes\n\n- Read the note. Then write it.\n";
    expect(codes(text)).toEqual(["markdown(one-sentence-per-line)"]);
    expect(fixMarkdown(text)).toBe("# Notes\n\n- Read the note.\n  Then write it.\n");

    // ignore the numbers of ordered lists, also in blockquotes
    expect(codes("# Notes\n\n1. **Read** the note.\n\n> 2. **Write** it, then keep it.\n")).toEqual(
        [],
    );

    // ignore abbreviations, code, links, tables and fenced blocks
    expect(
        codes(
            "# Notes\n\nUse e.g. `a. B` and [note](https://a.b/c. D).\n\n| A. B | C |\n\n```ts\nread(). Then();\n```\n",
        ),
    ).toEqual([]);
});

test("require heading structure", () => {
    expect(codes("# A\n\n### B\n\n# C\n\n```\nx\n```\n")).toEqual([
        "markdown(heading-increment)",
        "markdown(single-title)",
        "markdown(fenced-code-language)",
    ]);
});

test("allow front matter titles", () => {
    expect(codes('---\ntitle: "Notes"\n---\n\n# Read\n\n# Write\n')).toEqual([]);
});

test("title package READMEs", () => {
    const readme =
        "# @destack/email\n\nSend email over SMTP.\n\n## Overview\n\nMail.\n\n1. **Mail**: send it.\n\n## Reference\n\n### Mail\n";
    const mail = { name: "@destack/email", description: "Send email over SMTP." };
    expect([
        codes(readme, mail),
        codes(readme, { ...mail, description: "Send email over SMTP, SES or a printer." }),
        codes(readme, { ...mail, name: "@destack/post" }),
    ]).toEqual([[], ["markdown(readme-description)"], ["markdown(readme-title)"]]);
});

test("accept a new package's README of its title and description", () => {
    const readme = "# @destack/email\n\nSend email over SMTP.\n";

    expect(codes(readme, { name: "@destack/email", description: "Send email over SMTP." })).toEqual(
        [],
    );
});

test("refuse READMEs that leave the standard", () => {
    // refuse a missing Overview item, unled and overlong parts, and a misplaced section
    const mail = { name: "@destack/email", description: "Send email." };
    const readme = [
        "# @destack/email",
        "",
        "Send email.",
        "",
        "## Overview",
        "",
        "Mail over SMTP.",
        "",
        "1. **Mail**: `send` sends an email.",
        "",
        "## Reference",
        "",
        "### Mail",
        "",
        "Send one email.",
        "",
        "```ts",
        "send(email);",
        "",
        "```",
        "",
        "### Outbox",
        "",
        "| Field | What it is |",
        "| ----- | ---------- |",
        "",
        "An outbox holds mail.",
        "It sends in order.",
        "It retries.",
        "",
        "- `send`",
        "",
        "It never drops mail.",
        "",
        "## Comparison",
        "",
        "## Examples",
        "",
    ].join("\n");
    const messages = checkMarkdown("README.md", readme, mail).map((diagnostic) => [
        diagnostic.code,
        diagnostic.message,
        diagnostic.labels[0]?.span.line,
    ]);
    expect(messages).toEqual([
        [
            "markdown(readme-structure)",
            "list the Reference subsections in the Overview as '1. **Name**: …', in order: Mail, Outbox",
            5,
        ],
        ["markdown(readme-structure)", "lead the listing with a sentence", 24],
        ["markdown(readme-structure)", "lead the listing with one or two sentences", 29],
        ["markdown(readme-structure)", "follow the sentences with a listing", 33],
        [
            "markdown(readme-structure)",
            "order the sections as Overview, Reference, Examples, Conventions, Comparison, the last three when needed",
            35,
        ],
    ]);
});
