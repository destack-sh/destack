import * as style from "@destack/style";
import { color, size, space, weight } from "@destack/theme/tokens.stylex";
import { createContext, createUniqueId, type JSX, merge, useContext } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { contentMarker } from "../card/marker.stylex.ts";

/** The styles of a section and its parts. */
const styles = style.create({
    // stack the heading right over the content, as its height leaves the room under its title
    section: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
    },
    // align the title, count and actions at control height, and put the description below
    header: {
        display: "flex",
        flexWrap: "wrap",
        flexShrink: 0,
        alignItems: "center",
        columnGap: space[2],
        rowGap: space[1],
        minHeight: size[2],
    },
    title: {
        margin: 0,
        fontSize: "inherit",
        fontWeight: weight.semibold,
    },
    // set the description below the title, as quiet as an item description
    description: {
        order: 1,
        flexBasis: "100%",
        marginBlock: `0 ${space[2]}`,
        marginInline: 0,
        color: color.mutedForeground,
        textWrap: "pretty",
    },
    count: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // put the actions at the heading's end
    actions: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInlineStart: "auto",
    },
});

/** The properties of a section's part, its native element's attributes included. */
export type SectionElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The identifier of the title the section around is labelled by, none outside a section. */
const SectionTitleContext = createContext<string | undefined>(undefined);

/** Render a section of a page, labelled by its title: a heading, then its content. */
export function Section(properties: SectionElementProperties): JSX.Element {
    const title = createUniqueId();

    return (
        <SectionTitleContext value={title}>
            {renderElement("section", "section", { "aria-labelledby": title, ...properties }, [
                contentMarker,
                styles.section,
            ])}
        </SectionTitleContext>
    );
}

/** Render a section heading: its title, count and actions, with the description below. */
export function SectionHeader(properties: SectionElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "section-header", properties, styles.header);
}

/** Render a section's title. */
export function SectionTitle(
    properties: SectionElementProperties<HTMLHeadingElement>,
): JSX.Element {
    const id = useContext(SectionTitleContext);

    return renderElement("h2", "section-title", merge({ id }, properties), styles.title);
}

/** Render a section's description below its title. */
export function SectionDescription(
    properties: SectionElementProperties<HTMLParagraphElement>,
): JSX.Element {
    return renderElement("p", "section-description", properties, styles.description);
}

/** Render how many things a section has, such as `3` or `1/4`. */
export function SectionCount(properties: SectionElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "section-count", properties, styles.count);
}

/** Render the actions at a section heading's end, such as a picker and an add button. */
export function SectionActions(properties: SectionElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "section-actions", properties, styles.actions);
}
