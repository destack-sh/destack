import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, omit } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { type ElementPartProperties, mergeProperties, renderPart } from "../part/index.ts";

/** The height of the app: its host's size container, as a sidebar beside the rail takes. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of a rail: a narrow column of places beside a sidebar, its top and its foot. */
const styles = style.create({
    rail: {
        position: "sticky",
        top: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        height: VIEWPORT_HEIGHT,
        paddingBlock: space[2],
        paddingInline: space[2],
        backgroundColor: color.sidebar,
        borderInlineEndWidth: stroke.border,
        borderInlineEndStyle: "solid",
        borderInlineEndColor: color.border,
    },
    content: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: space[1],
        flexGrow: 1,
        minBlockSize: 0,
        overflowY: "auto",
        scrollbarWidth: "none",
    },
});

/** The properties of a rail's element, the native element's attributes included. */
export type RailElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementPartProperties;

/** Render a narrow column of places, such as a space's apps, beside a sidebar. */
export function Rail(properties: RailElementProperties<HTMLElement>): JSX.Element {
    return renderPart("nav", "rail", properties, styles.rail);
}

/** Render the places of a rail between its top and its foot, scrolling when they overflow. */
export function RailContent(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderPart("div", "rail-content", properties, styles.content);
}

/** The properties of a rail's place: a button named by its label, marked while it is shown. */
export type RailItemProperties = Omit<ButtonProperties, "isIconOnly" | "variant" | "size"> & {
    /** The place's name, which its hint shows. */
    readonly "aria-label": string;
    /** Whether the place is shown. */
    readonly active?: boolean | undefined;
};

/** Render a place of a rail as its mark, named in a hint beside the rail and marked while shown. */
export function RailItem(properties: RailItemProperties): JSX.Element {
    const rest = omit(properties, "active", "xstyle");

    return (
        <Tooltip>
            {/* Mark */}
            <TooltipTrigger
                render={(attributes) => (
                    <Button
                        isIconOnly
                        variant="ghost"
                        size="lg"
                        aria-current={properties.active === true ? "page" : undefined}
                        {...mergeProperties(attributes, rest)}
                        data-slot="rail-item"
                        xstyle={[
                            text.lg,
                            properties.active === true && state.current,
                            properties.xstyle,
                        ]}
                    />
                )}
            />

            {/* Name, beside the rail */}
            <TooltipContent side="right">{properties["aria-label"]}</TooltipContent>
        </Tooltip>
    );
}
