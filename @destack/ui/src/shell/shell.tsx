import * as style from "@destack/style";
import { color, width } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The height of a shell: its host's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of a shell: its rail, its regions around its content, over its status bar. */
const styles = style.create({
    shell: {
        display: "grid",
        gridTemplateAreas:
            '"rail start content end" "rail start bottom end" "rail status status status"',
        gridTemplateColumns: "auto auto minmax(0, 1fr) auto",
        gridTemplateRows: "minmax(0, 1fr) auto auto",
        blockSize: VIEWPORT_HEIGHT,
        backgroundColor: color.sidebar,
    },
    // stand between the rail and the content, as the size container a panel in it measures
    start: {
        gridArea: "start",
        display: "flex",
        flexDirection: "column",
        inlineSize: width.sidebar,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.sidebar,
    },
    // stand after the content, as the size container a panel in it measures
    end: {
        gridArea: "end",
        display: "flex",
        flexDirection: "column",
        inlineSize: width.sidebar,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.sidebar,
    },
    // stand under the content, as tall as its panels
    bottom: {
        gridArea: "bottom",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        containerType: "inline-size",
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

/** Render an app's frame: a rail, its regions around its content, and a status bar under them. */
export function Shell(properties: ShellElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "shell", properties, styles.shell);
}

/** Render a shell's start region, between its rail and its content. */
export function ShellStart(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("aside", "shell-start", properties, styles.start);
}

/** Render a shell's end region, after its content. */
export function ShellEnd(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("aside", "shell-end", properties, styles.end);
}

/** Render a shell's bottom region, under its content. */
export function ShellBottom(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("aside", "shell-bottom", properties, styles.bottom);
}

/** Render a shell's content, between its rail and over its status bar. */
export function ShellContent(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("main", "shell-content", properties, styles.content);
}
