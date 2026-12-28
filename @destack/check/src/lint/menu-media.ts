import type { ESTree, Rule } from "@oxlint/plugins";

/** The rows of a menu, with the kind of menu before the row. */
const ROW = /^(ContextMenu|DropdownMenu|Menubar|Menu)(Item|CheckboxItem|RadioItem|SubTrigger)$/u;

/** The components that render their children in place. */
const FLOW: ReadonlySet<string> = new Set(["For", "Match", "Show", "Switch"]);

/** Require the media part around the icon of a menu's row. */
export const menuMedia: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "put the icon of a menu's row into its media part" },
        messages: {
            media: "icon of '{{row}}' is invalid: put it into '{{media}}', which aligns the rows of a menu",
        },
    },
    create(context) {
        return {
            JSXOpeningElement(node) {
                // find the row directly around an icon
                const row = nameOf(node) === "Icon" ? rowAround(node.parent) : undefined;
                const [, menu] = row === undefined ? [] : (ROW.exec(row) ?? []);
                if (row !== undefined && menu !== undefined) {
                    context.report({
                        node,
                        messageId: "media",
                        data: { row, media: `${menu}Media` },
                    });
                }
            },
        };
    },
};

/** Find the menu row that an element is directly in. */
function rowAround(element: ESTree.Node): string | undefined {
    // walk up to the next element that renders something of its own
    let node = element.parent;
    while (node !== null) {
        const name = node.type === "JSXElement" ? nameOf(node.openingElement) : undefined;
        if (node.type === "JSXElement" && (name === undefined || !FLOW.has(name))) {
            return name !== undefined && ROW.test(name) ? name : undefined;
        }
        node = node.parent;
    }

    return undefined;
}

/** Read the name of an element, absent for a member such as `menu.Item`. */
function nameOf({ name }: ESTree.JSXOpeningElement): string | undefined {
    return name.type === "JSXIdentifier" ? name.name : undefined;
}
