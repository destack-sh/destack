import type { Comment, Rule } from "@oxlint/plugins";

/** Keywords that mark notes and their required tags. */
const KEYWORD = /^(?:NOTE|TODO|FUGU)\b/u;
/** A keyword followed by one of the documented tags. */
const TAGGED =
    /^(?:NOTE|TODO|FUGU) #(?:Performance|Robustness|Broken|Cleanup|Incomplete|Suspicious|Security|Architecture)\b/u;

/** A line comment that is all equals signs, framing a separator's title. */
const FRAME = /^\s*=+\s*$/u;

/** Require short lowercase line comments in the Destack style. */
export const commentStyle: Rule = {
    meta: {
        type: "suggestion",
        fixable: "code",
        schema: [],
        docs: { description: "write short lowercase line comments without final periods" },
        messages: {
            space: "start the comment with a space",
            lowercase: "start the comment with a lowercase letter",
            period: "remove the final period",
            tag: "tag the keyword comment, like 'TODO #Cleanup: ...'",
            dash: "use a colon or comma instead of a dash",
            continuation: "indent the continued comment line by one extra space",
        },
    },
    create(context) {
        return {
            Program() {
                let previousLine = -1;
                const comments = context.sourceCode.getAllComments();
                for (const [index, comment] of comments.entries()) {
                    // leave a separator's frame and its framed title, as a separator starts no continuation
                    const value = comment.value;
                    if (isSeparatorTitle(comments, index)) {
                        previousLine = -1;
                        continue;
                    }

                    // select ordinary line comments
                    const isContinued = comment.loc.start.line === previousLine + 1;
                    previousLine = comment.type === "Line" ? comment.loc.end.line : -1;
                    if (
                        comment.type !== "Line" ||
                        /^(?:\/|#|!|\s*@ts-|\s*=+|\s*(?:oxlint|eslint|region|endregion)\b)/u.test(
                            value,
                        )
                    ) {
                        continue;
                    }
                    const loc = comment.loc;
                    const range = comment.range;

                    // require a leading space and an extra one on continued lines
                    if (!value.startsWith(" ")) {
                        context.report({ loc, messageId: "space" });
                        continue;
                    }
                    if (isContinued && !value.startsWith("  ") && !KEYWORD.test(value.trim())) {
                        context.report({ loc, messageId: "continuation" });
                        continue;
                    }
                    const text = value.trim();
                    if (isContinued || !text) {
                        continue;
                    }

                    // require tagged keywords, lowercase prose and no final period
                    const firstWord = text.replace(/\s.*$/su, "");
                    if (KEYWORD.test(text)) {
                        if (!TAGGED.test(text)) {
                            context.report({ loc, messageId: "tag" });
                        }
                    } else if (/^[A-Z]/u.test(text) && !isIdentifier(firstWord)) {
                        context.report({
                            loc,
                            messageId: "lowercase",
                            fix: (fixer) =>
                                fixer.replaceTextRange(
                                    range,
                                    `// ${text.charAt(0).toLowerCase()}${text.slice(1)}`,
                                ),
                        });
                    }
                    if (text.endsWith(".") && !text.endsWith("..")) {
                        context.report({
                            loc,
                            messageId: "period",
                            fix: (fixer) =>
                                fixer.replaceTextRange(range, `//${value.trimEnd().slice(0, -1)}`),
                        });
                    }

                    // prefer colons and commas over dashes between clauses
                    if (/\s[-–—]\s/u.test(text)) {
                        context.report({ loc, messageId: "dash" });
                    }
                }
            },
        };
    },
};

/** Report whether a word is code, like SpaceService, HTTP or Server.start. */
function isIdentifier(word: string): boolean {
    return (
        /^[A-Z][a-z0-9]*[A-Z]/u.test(word) || /^[A-Z0-9]{2,}\b/u.test(word) || /[._(`<]/u.test(word)
    );
}

/** Report whether a comment is a separator's frame, or the title between two frames. */
function isSeparatorTitle(comments: readonly Comment[], index: number): boolean {
    // frame lines themselves
    const comment = comments[index];
    if (comment === undefined || comment.type !== "Line") {
        return false;
    }
    if (FRAME.test(comment.value)) {
        return true;
    }

    // a title with a frame on the line before and the line after
    const before = comments[index - 1];
    const after = comments[index + 1];

    return (
        before !== undefined &&
        after !== undefined &&
        FRAME.test(before.value) &&
        FRAME.test(after.value) &&
        before.loc.end.line === comment.loc.start.line - 1 &&
        after.loc.start.line === comment.loc.end.line + 1
    );
}
