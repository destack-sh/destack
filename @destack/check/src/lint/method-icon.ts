import type { ESTree, Rule } from "@oxlint/plugins";
import { isPackageFile } from "./package.ts";
import { isTestFile, isTestKitFile } from "./word.ts";

/** The builders of custom methods. */
const BUILDERS: ReadonlySet<string> = new Set(["query", "mutation"]);

/** Require an icon or `isHidden` for a titled method. */
export const methodIcon: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "give a titled method an icon or hide it from menus" },
        messages: {
            icon: "method '{{name}}' is invalid: menus offer a titled method, so give it an 'icon', or 'isHidden: true' where only its own control offers it",
        },
    },
    create(context) {
        // apply to a package's own methods, leaving tests theirs
        const { filename, settings } = context;
        const isTest = isTestFile(filename) || isTestKitFile(filename);
        if (isTest || !isPackageFile(filename, settings)) {
            return {};
        }

        return {
            CallExpression(node) {
                // read a custom method's definition
                const [definition] = node.arguments;
                const isBuilder =
                    node.callee.type === "MemberExpression" &&
                    node.callee.object.type === "Identifier" &&
                    node.callee.object.name === "method" &&
                    node.callee.property.type === "Identifier" &&
                    BUILDERS.has(node.callee.property.name);
                if (!isBuilder || definition?.type !== "ObjectExpression") {
                    return;
                }

                // report an offered method without an icon
                const options = optionsOf(definition);
                const isOffered =
                    options.has("title") &&
                    options.get("target") !== "scope" &&
                    (options.get("visibility") ?? "client") === "client";
                if (isOffered && !options.has("icon") && !options.has("isHidden")) {
                    context.report({
                        node: node.callee,
                        messageId: "icon",
                        data: { name: nameOf(node.parent) },
                    });
                }
            },
        };
    },
};

/** Read the options of a definition by name, with the value of a literal one. */
function optionsOf(definition: ESTree.ObjectExpression): ReadonlyMap<string, unknown> {
    return new Map(
        definition.properties.flatMap((property) =>
            property.type === "Property" && property.key.type === "Identifier"
                ? [
                      [
                          property.key.name,
                          property.value.type === "Literal" ? property.value.value : undefined,
                      ] as const,
                  ]
                : [],
        ),
    );
}

/** Read the name a method is declared by, empty where nothing names it. */
function nameOf(parent: ESTree.Node | null): string {
    return parent?.type === "Property" && parent.key.type === "Identifier" ? parent.key.name : "";
}
