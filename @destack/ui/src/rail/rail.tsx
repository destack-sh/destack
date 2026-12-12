import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import {
    color,
    icon,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { icons } from "../icon/icons.stylex.ts";
import { railMarker } from "./rail.stylex.ts";
import { media } from "@destack/style/media.stylex";
import { createUniqueId, type JSX, merge, omit, Boundary, Show, untrack } from "@destack/view";
import { BoundaryFailure } from "../boundary/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import {
    type ElementProperties,
    mergeProperties,
    type RenderAttributes,
    renderElement,
} from "../render/index.ts";

/** The width of the bar marking the shown place. */
const MARK_WIDTH = "3px";

/** The height of the app: its host's size container, as a sidebar beside the rail takes. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of a rail and its places. */
const styles = style.create({
    rail: {
        position: "sticky",
        top: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        flexShrink: 0,
        height: VIEWPORT_HEIGHT,
        backgroundColor: color.sidebar,
        // take the shell's rail column, its whole height
        gridArea: "rail",
    },
    // stand as high as a pane's header, its content level with the header's, ruled off as it is
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        alignSelf: "stretch",
        flexShrink: 0,
        boxSizing: "border-box",
        blockSize: size[3],
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: stroke.border,
        borderBlockEndColor: color.border,
    },
    // draw the rail's edge beside its places alone, so the header's and footer's rows end at it
    content: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        alignSelf: "stretch",
        borderInlineEndStyle: "solid",
        borderInlineEndColor: color.border,
        // sit flush on the chrome before a sidebar that insets the main content
        borderInlineEndWidth: {
            default: stroke.border,
            [style.when.ancestor(
                ':has(+ [data-slot="sidebar"][data-variant="inset"])',
                railMarker,
            )]: 0,
        },
        gap: space[1],
        flexGrow: 1,
        minBlockSize: 0,
        padding: space[2],
        overflowY: "auto",
        scrollbarWidth: "none",
    },
    // stand as high as the status bar, its content level with the bar's, ruled off as it is
    footer: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        alignSelf: "stretch",
        flexShrink: 0,
        boxSizing: "border-box",
        blockSize: size[3],
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: stroke.border,
        borderBlockStartColor: color.border,
    },
    // size a place's mark a step over the rows' icons, so app icons read at a glance
    item: {
        position: "relative",
        [icons.size]: icon.lg,
    },
    // sit on the mark's corner, small enough to leave the mark readable
    count: {
        position: "absolute",
        insetBlockStart: 0,
        insetInlineEnd: 0,
        boxSizing: "border-box",
        minInlineSize: space[4],
        blockSize: space[4],
        paddingInline: space[1],
        borderRadius: radius.full,
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
        lineHeight: space[4],
        fontWeight: weight.semibold,
        fontVariantNumeric: "tabular-nums",
        textAlign: "center",
    },
    shown: {
        "::before": {
            content: "''",
            position: "absolute",
            insetInlineStart: `calc(-1 * ${space[2]})`,
            insetBlock: "25%",
            inlineSize: MARK_WIDTH,
            borderStartEndRadius: radius.full,
            borderEndEndRadius: radius.full,
            backgroundColor: { default: color.foreground, [media.forcedColors]: "Highlight" },
        },
    },
});

/** The properties of a rail's element, the native element's attributes included. */
export type RailElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a narrow column of places, such as a space's apps, beside a sidebar. */
export function Rail(properties: RailElementProperties<HTMLElement>): JSX.Element {
    return renderElement("nav", "rail", properties, [railMarker, styles.rail]);
}

/** Render the top of a rail, as high as a pane's header, such as a space's mark. */
export function RailHeader(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-header",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.header,
    );
}

/** Render a rail's places, scrolling when they overflow. */
export function RailContent(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-content",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.content,
    );
}

/** Render the foot of a rail, as high as the status bar, such as the person's account. */
export function RailFooter(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-footer",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.footer,
    );
}

/** The properties of a rail's place: a link or button named by its label, marked while shown. */
export type RailItemProperties = Omit<ButtonProperties, "isIconOnly" | "variant" | "size"> & {
    /** The place's name, which its hint shows. */
    readonly "aria-label": string;
    /** The place's address, which renders the place as a link. */
    readonly href?: string | undefined;
    /** Whether the place is shown. */
    readonly active?: boolean | undefined;
    /** How many things wait for the person there, such as unread notifications, none for none. */
    readonly count?: number | undefined;
};

/** Render a place of a rail as its mark, named in a hint beside the rail and marked while shown. */
export function RailItem(properties: RailItemProperties): JSX.Element {
    // render a link for an address, else a button
    const rest = omit(properties, "active", "xstyle", "href", "count", "children");
    const countId = createUniqueId();
    const isCounted = () => (properties.count ?? 0) > 0;
    const link =
        untrack(() => properties.href) === undefined
            ? {}
            : {
                  render: (attributes: RenderAttributes) => (
                      <a {...attributes} href={properties.href} />
                  ),
              };

    return (
        <Tooltip>
            {/* Mark */}
            <TooltipTrigger
                render={(attributes) => (
                    <Button
                        {...link}
                        isIconOnly
                        variant="ghost"
                        size="lg"
                        aria-current={properties.active === true ? "page" : undefined}
                        {...mergeProperties(attributes, rest)}
                        aria-describedby={isCounted() ? countId : undefined}
                        data-slot="rail-item"
                        xstyle={[
                            styles.item,
                            properties.active === true && [state.current, styles.shown],
                            properties.xstyle,
                        ]}
                    >
                        {properties.children}

                        {/* Count */}
                        <Show when={isCounted()}>
                            <span
                                id={countId}
                                data-slot="rail-count"
                                {...style.attrs(text.xs, styles.count)}
                            >
                                {properties.count}
                            </span>
                        </Show>
                    </Button>
                )}
            />

            {/* Name, beside the rail */}
            <TooltipContent side="right">{properties["aria-label"]}</TooltipContent>
        </Tooltip>
    );
}
