import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { children, For, isServer, type JSX, omit } from "@destack/view";
import { Overflow, OverflowMenu, useOverflow } from "../overflow/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { barMarker } from "../view-bar/marker.stylex.ts";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker, iconMarker } from "./marker.stylex.ts";

/** The shrink weight of a header's actions: above its title's 1, below its views' overflow. */
const ACTIONS_SHRINK = 10;

/** The styles of a header and its parts. */
const styles = style.create({
    header: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        minWidth: 0,
        // stand as high as a large control, its first icon at the pane's inset as every bar's
        blockSize: size[3],
        paddingInline: space[2],
        // end the top of a pane with a line, which a view bar under it draws instead
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
        borderBlockEndWidth: {
            default: stroke.border,
            [style.when.siblingAfter(":is(*)", barMarker)]: 0,
        },
    },
    // line the icon up with the icons of rows
    icon: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
        marginInlineStart: space[2],
    },
    // inset the text as a button insets its own, so it lines up with the glyphs of controls
    title: {
        minWidth: 0,
        margin: 0,
        paddingInlineEnd: space[2],
        paddingInlineStart: {
            default: space[2],
            [style.when.siblingBefore(":is(*)", iconMarker)]: 0,
        },
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.medium,
    },
    // stand the overflow in the header's row
    actions: {
        display: "contents",
    },
    // stand at the row's end, shrinking after the views
    overflow: {
        flexShrink: ACTIONS_SHRINK,
        marginInlineStart: "auto",
        justifyItems: "end",
    },
});

/** The properties of a header's part, its native element's attributes included. */
export type HeaderElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the bar atop a page or a pane: where the person is, then what they can do there. */
export function Header(properties: HeaderElementProperties): JSX.Element {
    return renderElement("header", "header", properties, [headerMarker, text.sm, styles.header]);
}

/** Render the icon before a header's title. */
export function HeaderIcon(properties: HeaderElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "header-icon", properties, [iconMarker, styles.icon]);
}

/** Render a header's title, cut short where it runs out of room. */
export function HeaderTitle(properties: HeaderElementProperties<HTMLHeadingElement>): JSX.Element {
    return renderElement("h2", "header-title", properties, styles.title);
}

/** Render the actions at a header's end, those that do not fit in a menu before them. */
export function HeaderActions(properties: HeaderElementProperties<HTMLDivElement>): JSX.Element {
    const actions = children(() => properties.children);

    return renderElement("div", "header-actions", omit(properties, "children"), styles.actions, {
        get children() {
            return (
                <Overflow xstyle={styles.overflow}>
                    <OverflowMenu />
                    <For each={actions.toArray()}>
                        {(action) =>
                            // take each element as an action, popovers and server markup as is
                            !isServer &&
                            action instanceof HTMLElement &&
                            !action.matches("[popover]") ? (
                                <HeaderAction action={action} />
                            ) : (
                                action
                            )
                        }
                    </For>
                </Overflow>
            );
        },
    });
}

/** Render one of a header's actions, which hides in the menu where it does not fit. */
function HeaderAction(properties: {
    /** The action's element. */
    readonly action: HTMLElement;
}): JSX.Element {
    useOverflow().add({ kind: "item", element: () => properties.action });

    return <>{properties.action}</>;
}
