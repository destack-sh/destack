import type { Rule } from "@oxlint/plugins";
import { isTestFile } from "./word.ts";

/** Declare each format as an exported constant named after it, such as `MANIFEST_FORMAT`. */
export const formatDeclaration: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "declare each format as an exported constant named after it" },
        messages: {
            declaration: "declare format '{{name}}' as 'export const {{constant}}'",
        },
    },
    create(context) {
        // leave tests free to declare formats as samples
        if (isTestFile(context.filename)) {
            return {};
        }

        return {
            NewExpression(node) {
                // read the name of a format declaration, which follows its package
                const [, second] = node.arguments;
                if (node.callee.type !== "Identifier" || node.callee.name !== "Format") {
                    return;
                }
                if (second?.type !== "Literal" || typeof second.value !== "string") {
                    return;
                }

                // expect the exported constant the name gives
                const name = second.value;
                const constant = `${name.toUpperCase().replaceAll("-", "_")}_FORMAT`;
                const declarator = node.parent;
                const declaration = declarator.parent;
                const isNamed =
                    declarator.type === "VariableDeclarator" &&
                    declarator.id.type === "Identifier" &&
                    declarator.id.name === constant;
                const isExported =
                    declaration?.type === "VariableDeclaration" &&
                    declaration.kind === "const" &&
                    declaration.parent?.type === "ExportNamedDeclaration";
                if (!isNamed || !isExported) {
                    context.report({ node, messageId: "declaration", data: { name, constant } });
                }
            },
        };
    },
};
