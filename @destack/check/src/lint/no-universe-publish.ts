import type { ESTree, Rule } from "@oxlint/plugins";
import { LintSettings, packageOf } from "./package.ts";

/** Refuse publishing to the universe outside builtin packages, as the runtime knows no roles. */
export const noUniversePublish: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "publish to the universe from builtin packages only" },
        messages: {
            universe: "'{{name}}' is invalid: only builtin packages publish to the universe",
        },
    },
    create(context) {
        // apply only to listed packages other than builtins
        const name = packageOf(context.filename, context.settings)?.name;
        const role =
            name === undefined ? undefined : LintSettings.read(context.settings).roles[name];
        if (name === undefined || role === undefined || role === "builtin") {
            return {};
        }

        return {
            CallExpression(node) {
                // report a published trait whose target is the universe
                const isPublished =
                    node.callee.type === "Identifier" && node.callee.name === "published";
                const [options] = node.arguments;
                if (isPublished && options !== undefined && isUniverse(options)) {
                    context.report({ node, messageId: "universe", data: { name } });
                }
            },
        };
    },
};

/** Report whether a trait's options publish to the universe. */
function isUniverse(node: ESTree.Node): boolean {
    return (
        node.type === "ObjectExpression" &&
        node.properties.some(
            (property) =>
                property.type === "Property" &&
                property.key.type === "Identifier" &&
                property.key.name === "to" &&
                property.value.type === "Literal" &&
                property.value.value === "universe",
        )
    );
}
