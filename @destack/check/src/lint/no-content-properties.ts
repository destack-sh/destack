import type { ESTree, Rule } from "@oxlint/plugins";

/** The package whose components take content as children. */
const UI_PACKAGE = /[\\/]@destack[\\/]ui[\\/]/u;

/** The properties that take content by design: the children, and what shows without items. */
const CONTENT_PROPERTIES: ReadonlySet<string> = new Set(["children", "fallback"]);

/** Keep content out of a component's properties, which its children take as parts. */
export const noContentProperties: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "take content in children as parts, not in properties" },
        messages: {
            content: "take '{{name}}' in children as a part, not in a property",
        },
    },
    create(context) {
        // leave other packages to shape their components as they like
        if (!UI_PACKAGE.test(context.filename)) {
            return {};
        }

        return {
            TSPropertySignature(node) {
                // find an exported component's property typed as content, leaving render functions
                const { key, typeAnnotation } = node;
                if (key.type !== "Identifier" && key.type !== "Literal") {
                    return;
                }
                const name = key.type === "Identifier" ? key.name : String(key.value);
                if (CONTENT_PROPERTIES.has(name) || typeAnnotation === null) {
                    return;
                }
                if (isContent(typeAnnotation.typeAnnotation) && isComponentProperty(node)) {
                    context.report({ node, messageId: "content", data: { name } });
                }
            },
        };
    },
};

/** Report whether a type is content: JSX.Element, alone or in a union. */
function isContent(type: ESTree.TSType): boolean {
    return type.type === "TSUnionType"
        ? type.types.some((each) => isContent(each))
        : isElement(type);
}

/** Report whether a type is JSX.Element. */
function isElement(type: ESTree.TSType): boolean {
    return (
        type.type === "TSTypeReference" &&
        type.typeName.type === "TSQualifiedName" &&
        type.typeName.left.type === "Identifier" &&
        type.typeName.left.name === "JSX" &&
        type.typeName.right.name === "Element"
    );
}

/** Report whether a property belongs to an exported component's properties. */
function isComponentProperty(node: ESTree.Node): boolean {
    // walk out to the exported type or component the property sits in
    for (let parent = node.parent; parent !== null; parent = parent.parent) {
        if (parent.type === "TSInterfaceDeclaration" || parent.type === "TSTypeAliasDeclaration") {
            return (
                parent.parent?.type === "ExportNamedDeclaration" &&
                /(?:Properties|Attributes)$/u.test(parent.id.name)
            );
        }
        if (parent.type === "FunctionDeclaration") {
            return (
                parent.parent?.type === "ExportNamedDeclaration" &&
                /^[A-Z]/u.test(parent.id?.name ?? "")
            );
        }
    }

    return false;
}
