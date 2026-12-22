import { CatalogIconName } from "@destack/icon/name";
import type { TextNode } from "../sequence/index.ts";

/** The scheme of an icon's address, which a Markdown image of an icon carries. */
const ICON_SCHEME = "icon:";

/** An icon node of rich text, and its Markdown form: an image of the icon's address. */
export const InlineIcon = {
    /** Make the node of an icon. */
    node(icon: CatalogIconName): TextNode {
        return { type: "icon", value: icon };
    },

    /** Write an icon as a Markdown image of its address, with its name as the words. */
    markdown(icon: CatalogIconName): string {
        return `![${icon}](${InlineIcon.address(icon)})`;
    },

    /** Write an icon as the word people type, such as `:calendar:`. */
    word(icon: CatalogIconName): string {
        return `:${icon}:`;
    },

    /** Write the address of an icon. */
    address(icon: CatalogIconName): string {
        return `${ICON_SCHEME}${icon}`;
    },

    /** Read the icon of an address, none for an address of anything else. */
    icon(source: string): CatalogIconName | undefined {
        return source.startsWith(ICON_SCHEME)
            ? CatalogIconName.safeParse(source.slice(ICON_SCHEME.length)).data
            : undefined;
    },

    /** Read the icon of a node, none for another node. */
    of(node: TextNode): CatalogIconName | undefined {
        return node.type === "icon" ? CatalogIconName.parse(node.value) : undefined;
    },
};
