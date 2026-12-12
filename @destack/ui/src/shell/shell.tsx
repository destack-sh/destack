import * as style from "@destack/style";
import { color, width } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The height of a shell: its host's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of a shell: its rail and sidebar, its content beside, over its status bar. */
const styles = style.create({
    shell: {
        display: "grid",
        gridTemplateAreas: '"rail sidebar content" "rail status status"',
        gridTemplateColumns: "auto auto minmax(0, 1fr)",
        gridTemplateRows: "minmax(0, 1fr) auto",
        blockSize: VIEWPORT_HEIGHT,
        backgroundColor: color.sidebar,
    },
    // stand between the rail and the content, as the size container a sidebar in it measures
    sidebar: {
        gridArea: "sidebar",
        display: "flex",
        flexDirection: "column",
        inlineSize: width.sidebar,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.sidebar,
    },
    // fill the room beside the rail, as the size container its frames measure
    content: {
        gridArea: "content",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.background,
    },
});

/** The properties of a shell's element, the native element's attributes included. */
export type ShellElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render an app's frame: a rail, its content beside, and a status bar under the content. */
export function Shell(properties: ShellElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "shell", properties, styles.shell);
}

/** Render a shell's sidebar, between its rail and its content. */
export function ShellSidebar(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("nav", "shell-sidebar", properties, styles.sidebar);
}

/** Render a shell's content, between its rail and over its status bar. */
export function ShellContent(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("main", "shell-content", properties, styles.content);
}
