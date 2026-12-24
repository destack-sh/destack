import type { Rule } from "@oxlint/plugins";
import { isPackageFile } from "./package.ts";
import { isTestFile, isTestKitFile } from "./word.ts";

/** A sentence that starts with a pronoun, which leaves its subject to a guess. */
const PRONOUN = /(?:^|[.!?]\s+)(?<pronoun>Its?|They|Their|Them)\b/u;

/** Require each sentence of a message to start with its subject. */
export const messageStyle: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "start each sentence of a message with its subject" },
        messages: {
            pronoun: "write what '{{pronoun}}' refers to in '{{source}}'",
        },
    },
    create(context) {
        // apply to a package's own messages, leaving tests their texts
        const { filename, settings } = context;
        const isTest = isTestFile(filename) || isTestKitFile(filename);
        if (isTest || !isPackageFile(filename, settings)) {
            return {};
        }

        return {
            TaggedTemplateExpression(node) {
                // take a message of `t`, with a context or without
                const { tag, quasi } = node;
                const called = tag.type === "CallExpression" ? tag.callee : tag;
                const root = called.type === "MemberExpression" ? called.object : called;
                if (root.type !== "Identifier" || root.name !== "t") {
                    return;
                }

                // refuse a sentence that starts with a pronoun
                const source = quasi.quasis.map(({ value }) => value.cooked ?? value.raw).join("…");
                const pronoun = PRONOUN.exec(source)?.groups?.["pronoun"];
                if (pronoun !== undefined) {
                    context.report({ node, messageId: "pronoun", data: { pronoun, source } });
                }
            },
        };
    },
};
