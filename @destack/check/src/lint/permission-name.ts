import type { ESTree, Rule } from "@oxlint/plugins";

/** The words that say who holds a permission instead of what it allows or which set it is. */
const ROLE_WORDS: ReadonlySet<string> = new Set(["own", "self", "recipient"]);

/** The words a standard verb covers, by the verb that covers each. */
const COVERED: ReadonlyMap<string, string> = new Map([
    ...[
        "update",
        "edit",
        "record",
        "rename",
        "enable",
        "disable",
        "give",
        "extend",
        "start",
        "finish",
        "cancel",
        "expand",
        "plan",
    ].map((word) => [word, "write"] as const),
    ...["append", "post", "send", "enroll", "install"].map((word) => [word, "create"] as const),
    ...["expire", "destroy", "leave"].map((word) => [word, "delete"] as const),
    ...["poll"].map((word) => [word, "read"] as const),
    ...["share", "trust", "suspend"].map((word) => [word, "manage"] as const),
]);

/** The standard verbs, as `STANDARD_VERBS` in `@destack/access` lists them. */
const STANDARD_VERBS: ReadonlySet<string> = new Set([
    "list",
    "read",
    "create",
    "write",
    "delete",
    "manage",
]);

/** Refuse permissions named for roles, covered by a standard verb, or repeating another. */
export const permissionName: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "name permissions with the standard verbs or a verb they earn" },
        messages: {
            role: "permission '{{name}}' is invalid: name what its holders do, since relations name who they are",
            covered: "permission '{{name}}' is invalid: '{{verb}}' covers it",
            alias: "permission '{{name}}' is invalid: it only repeats '{{repeated}}', so methods ask for '{{repeated}}'",
        },
    },
    create(context) {
        // collect the maps constants declare, and the permissions that read them
        const constants = new Map<string, ESTree.Node>();
        const found: { readonly node: ESTree.Node; readonly isScope: boolean }[] = [];

        return {
            VariableDeclarator(node) {
                // read a constant map or list by its name
                if (
                    node.id.type === "Identifier" &&
                    node.init !== null &&
                    node.init !== undefined
                ) {
                    constants.set(node.id.name, node.init);
                }
            },
            Property(node) {
                // read a permissions map or list of an object type or a policy
                if (isNamed(node, "permissions")) {
                    found.push({ node: node.value, isScope: isOfScope(node) });
                }
            },
            "Program:exit"() {
                // report each permission named for a role, covered by a standard verb, or repeating another
                for (const { node, isScope } of found) {
                    for (const { name, value, at } of permissionsOf(node, constants)) {
                        const repeated = value === undefined ? undefined : repeatedOf(value);
                        // refuse a role word
                        if (ROLE_WORDS.has(name)) {
                            context.report({ node: at, messageId: "role", data: { name } });
                        }
                        // refuse a word a standard verb covers
                        else if (COVERED.has(name)) {
                            const verb = COVERED.get(name);
                            context.report({
                                node: at,
                                messageId: "covered",
                                data: { name, verb },
                            });
                        }
                        // refuse a verb that only repeats another
                        else if (!STANDARD_VERBS.has(name) && !isScope && repeated !== undefined) {
                            context.report({
                                node: at,
                                messageId: "alias",
                                data: { name, repeated },
                            });
                        }
                    }
                }
            },
        };
    },
};

/** Report whether a property has a plain name. */
function isNamed(node: Pick<ESTree.ObjectProperty, "key">, name: string): boolean {
    return node.key.type === "Identifier" && node.key.name === name;
}

/** List the permissions of a map or a list, following constants, with where each one stands. */
function permissionsOf(
    node: ESTree.Node,
    constants: ReadonlyMap<string, ESTree.Node>,
): readonly { readonly name: string; readonly value?: ESTree.Node; readonly at: ESTree.Node }[] {
    // follow a constant to its map or list
    if (node.type === "Identifier") {
        const declared = constants.get(node.name);

        return declared === undefined ? [] : permissionsOf(declared, constants);
    }
    // read a list of names
    else if (node.type === "ArrayExpression") {
        return node.elements.flatMap((element) =>
            element?.type === "Literal" && typeof element.value === "string"
                ? [{ name: element.value, at: element }]
                : [],
        );
    }
    // read a map of names to expressions, and the constants it spreads
    else if (node.type === "ObjectExpression") {
        return node.properties.flatMap((property) =>
            property.type === "SpreadElement"
                ? permissionsOf(property.argument, constants)
                : property.key.type === "Identifier"
                  ? [{ name: property.key.name, value: property.value, at: property.key }]
                  : [],
        );
    }

    return [];
}

/** Read the permission an expression only repeats, as in `permission("manage")`. */
function repeatedOf(node: ESTree.Node): string | undefined {
    const [argument] = node.type === "CallExpression" ? node.arguments : [];
    const isPermission =
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "permission";

    return isPermission && argument?.type === "Literal" && typeof argument.value === "string"
        ? argument.value
        : undefined;
}

/** Report whether permissions belong to a scope type, which offers verbs to what it encloses. */
function isOfScope(node: { readonly parent: ESTree.Node }): boolean {
    // read the definition the permissions sit in, inside its access block or directly
    const block = node.parent;
    const access = block.parent;
    const holder = access?.type === "Property" ? access.parent : block;

    return (
        holder?.type === "ObjectExpression" &&
        holder.properties.some(
            (property) =>
                property.type === "Property" &&
                property.value.type === "Literal" &&
                (isNamed(property, "container") ||
                    (isNamed(property, "scope") && property.value.value === true)),
        )
    );
}
