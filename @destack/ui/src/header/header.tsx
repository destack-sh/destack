import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { icon, space, weight } from "@destack/theme/tokens.stylex";
import { bar } from "../shell/bands.stylex.ts";
import {
    children,
    createSignal,
    For,
    isServer,
    type JSX,
    Loading,
    omit,
    onSettled,
    Show,
} from "@destack/view";
import {
    Overflow,
    OverflowHiddenContext,
    OverflowMenu,
    type OverflowState,
    useOverflow,
} from "../overflow/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker, iconMarker } from "./marker.stylex.ts";

/** The shrink weight of a header's actions: above its title's 1, below its views' overflow. */
const ACTIONS_SHRINK = 10;

/** The button of the menu of every action on what a header shows. */
const MENU = "[data-slot=action-menu-button]";

/** The styles of a header and its parts. */
const styles = style.create({
    header: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        flexShrink: 0,
        minWidth: 0,
        // set its first glyph at the pane's inset as every bar's
        blockSize: bar.height,
        paddingInlineStart: `calc(${space[2]} + ${space.rowInset})`,
        paddingInlineEnd: space[2],
    },
    icon: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexShrink: 0,
    },
    // fill the row, and line the text up with the rows' text
    title: {
        flexGrow: 1,
        minWidth: 0,
        margin: 0,
        paddingInlineEnd: space[2],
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
    return renderElement("header", "header", properties, [
        headerMarker,
        text.chrome,
        styles.header,
    ]);
}

/** Render the icon before a header's title. */
export function HeaderIcon(properties: HeaderElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "header-icon", properties, [iconMarker, styles.icon]);
}

/** Render a header's title, cut short where it runs out of room. */
export function HeaderTitle(properties: HeaderElementProperties<HTMLHeadingElement>): JSX.Element {
    return renderElement("h2", "header-title", properties, styles.title);
}

/** Render the actions at a header's end, those that do not fit in its menu. */
export function HeaderActions(properties: HeaderElementProperties<HTMLDivElement>): JSX.Element {
    // tell the actions' own menu what hides in the overflow
    const [overflow, setOverflow] = createSignal<OverflowState | undefined>(undefined, {
        ownedWrite: true,
    });

    return (
        <OverflowHiddenContext value={() => overflow()?.hidden() ?? []}>
            {/* Actions: all at once, without holding back the view around them */}
            <Loading fallback={null}>
                <HeaderActionList {...properties} onOverflow={setOverflow} />
            </Loading>
        </OverflowHiddenContext>
    );
}

/** Render a header's actions in an overflow, after a menu unless they have their own. */
function HeaderActionList(
    properties: HeaderElementProperties<HTMLDivElement> & {
        /** Take the overflow the actions stand in. */
        readonly onOverflow: (overflow: OverflowState) => void;
    },
): JSX.Element {
    const actions = children(() => properties.children);
    const hasMenu = () =>
        actions
            .toArray()
            .some((action) => !isServer && action instanceof HTMLElement && action.matches(MENU));

    return renderElement(
        "div",
        "header-actions",
        omit(properties, "children", "onOverflow"),
        styles.actions,
        {
            get children() {
                return (
                    <Overflow xstyle={styles.overflow}>
                        <Show when={!hasMenu()}>
                            <OverflowMenu />
                        </Show>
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
                        <HeaderOverflow onOverflow={properties.onOverflow} />
                    </Overflow>
                );
            },
        },
    );
}

/** Hand on the overflow around it. */
function HeaderOverflow(properties: {
    /** Take the overflow. */
    readonly onOverflow: (overflow: OverflowState) => void;
}): JSX.Element {
    const overflow = useOverflow();
    onSettled(() => {
        properties.onOverflow(overflow);
    });

    return null;
}

/** Render one of a header's actions, which hides in the menu where it does not fit. */
function HeaderAction(properties: {
    /** The action's element. */
    readonly action: HTMLElement;
}): JSX.Element {
    // hide what only shows something first, and never the menu
    const priority = () => {
        if (properties.action.matches(MENU)) {
            return Infinity;
        }

        return entry.target() === undefined ? -1 : 0;
    };
    const entry = useOverflow().add({
        kind: "item",
        element: () => properties.action,
        priority,
    });

    return <>{properties.action}</>;
}
