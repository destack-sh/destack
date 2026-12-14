import type { PanelRegion } from "@destack/package/manifest";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, omit } from "@destack/view";
import {
    type ElementProperties,
    mergeProperties,
    type RenderAttributes,
    renderElement,
} from "../render/index.ts";
import { Hint } from "../tooltip/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { type ShellElementProperties, useShell } from "./shell.tsx";

/** The width of a map to its height, landscape like a window. */
const ASPECT_RATIO = "5 / 2";

/** The styles of a shell's map: its regions around its content, as the shell lays them out. */
const styles = style.create({
    map: {
        display: "grid",
        gridTemplateAreas: '"start content end" "start bottom end"',
        gridTemplateColumns: "1fr 2fr 1fr",
        gridTemplateRows: "3fr 2fr",
        gap: space[1],
        aspectRatio: ASPECT_RATIO,
    },
    // run the bottom region across under the side regions
    justify: {
        gridTemplateAreas: '"start content end" "bottom bottom bottom"',
    },
    // draw each region and the content as an outlined tile
    tile: {
        minInlineSize: 0,
        minBlockSize: 0,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[2],
    },
    content: {
        gridArea: "content",
    },
    // show a region as a button, on while shown, dashed while folded
    region: {
        padding: 0,
        backgroundColor: { default: "transparent", ":is(:hover)": color.muted },
        cursor: "pointer",
        outlineOffset: stroke.ring,
    },
    folded: {
        borderStyle: "dashed",
    },
});

/** The grid area of each region on the map. */
const areas = style.create({
    start: { gridArea: "start" },
    end: { gridArea: "end" },
    bottom: { gridArea: "bottom" },
});

/** Render a picture of the shell's regions around its content, each region a button. */
export function ShellMap(properties: ShellElementProperties<HTMLDivElement>): JSX.Element {
    // lay the regions out as the shell does, its content a tile among them
    const shell = useShell();

    return renderElement(
        "div",
        "shell-map",
        omit(properties, "children"),
        () => [styles.map, shell.layout().alignment === "justify" && styles.justify],
        {
            role: "group",
            get children() {
                return (
                    <>
                        <div
                            data-slot="shell-map-content"
                            {...style.attrs(styles.tile, styles.content)}
                        />
                        {properties.children}
                    </>
                );
            },
        },
    );
}

/** Render a region on a shell's map: a button that steps it on, pressed while shown. */
export function ShellMapRegion(
    properties: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class"> &
        ElementProperties & {
            /** The region. */
            readonly region: PanelRegion;
        },
): JSX.Element {
    // read whether the region shows
    const shell = useShell();
    const isFolded = () => ShellLayout.isFolded(shell.layout(), properties.region);
    const rest = omit(properties, "region");

    // render the region, with its label in a hint
    const region = (attributes: RenderAttributes): JSX.Element =>
        renderElement(
            "button",
            "shell-map-region",
            mergeProperties(attributes, rest),
            () => [
                styles.tile,
                styles.region,
                state.disabled,
                areas[properties.region],
                isFolded() ? styles.folded : state.on,
            ],
            {
                type: "button" as const,
                get "aria-pressed"() {
                    return isFolded() ? "false" : "true";
                },
                onClick: () => shell.cycle(properties.region),
            },
        );

    return <Hint text={properties["aria-label"]}>{region}</Hint>;
}
