import * as style from "@destack/style";
import { AsyncBoundary } from "../boundary/index.ts";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { icon, space, weight } from "@destack/theme/tokens.stylex";
import { bands, bar } from "../shell/bands.stylex.ts";
import {
    children,
    createEffect,
    createSignal,
    For,
    isServer,
    type JSX,
    omit,
    onSettled,
    Show,
    usePageWindow,
    useRouteCreation,
} from "@destack/view";
import { useShell } from "@destack/view/frame";
import {
    Overflow,
    OverflowHiddenContext,
    OverflowMenu,
    type OverflowState,
    useOverflow,
} from "../overflow/index.ts";
import { labeledOf } from "../button/compact.ts";
import { createContainer, createNarrow } from "../position/index.ts";
import { touchBar } from "../position/touch.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker, iconMarker } from "./marker.stylex.ts";

/**
 * The shrink weight of a header's actions.
 *
 * The title shrinks last, by less than the 1/64 px browsers round to.
 */
const ACTIONS_SHRINK = 10_000;

/** The button of the menu of every action on what a header shows. */
const MENU = "[data-slot=action-menu-button]";

/**
 * The width below which only the main action shows its words, in rem.
 *
 * A title, four layouts, their save button and three actions with words take about 720 px.
 */
const FULL_WIDTH = 48;

/** The styles of a header and its parts. */
const styles = style.create({
    header: {
        display: "flex",
        alignItems: "center",
        // reduce the gap on touch screens
        gap: { default: space.rowGap, [media.pointerCoarse]: space[1] },
        flexShrink: 0,
        minWidth: 0,
        // start after the window's buttons
        blockSize: bar.height,
        paddingInlineStart: `max(${bands.room}, ${bar.inset})`,
        paddingInlineEnd: bar.end,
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
        fontWeight: weight.regular,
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
        justifyContent: "end",
    },
    // stand at the row's end, beside the actions where a header has them
    end: {
        display: "flex",
        flexShrink: 0,
        gap: { default: space.rowGap, [media.pointerCoarse]: space[1] },
        marginInlineStart: {
            default: "auto",
            [style.when.ancestor(":has([data-slot=header-actions])", headerMarker)]: 0,
        },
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
        text.sm,
        touchBar,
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

/** Render the actions at a header's end, as icons where room is short, then in its menu. */
export function HeaderActions(properties: HeaderElementProperties<HTMLDivElement>): JSX.Element {
    // tell the actions' own menu what hides in the overflow
    const [overflow, setOverflow] = createSignal<OverflowState | undefined>(undefined, {
        ownedWrite: true,
    });

    return (
        <OverflowHiddenContext value={() => overflow()?.hidden() ?? []}>
            {/* Actions: all at once, without holding back the view around them */}
            <AsyncBoundary fallback={null}>
                <HeaderActionList {...properties} onOverflow={setOverflow} />
            </AsyncBoundary>
        </OverflowHiddenContext>
    );
}

/** Render the controls after a header's actions, such as the button that closes a pane. */
export function HeaderEnd(properties: HeaderElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "header-end", properties, styles.end);
}

/** Render a header's actions in an overflow, after a menu unless they have their own. */
function HeaderActionList(
    properties: HeaderElementProperties<HTMLDivElement> & {
        /** Take the overflow the actions stand in. */
        readonly onOverflow: (overflow: OverflowState) => void;
    },
): JSX.Element {
    // read the actions, and whether they have a menu of their own
    const actions = children(() => properties.children);
    const shell = useShell();
    const pageWindow = usePageWindow();
    const creation = useRouteCreation();
    const shown = () => {
        // leave out the creation the shell's bar runs on a phone
        const isBarred = shell !== null && pageWindow.size() === "compact";
        const barred = isBarred ? creation()?.name : undefined;

        return actions
            .toArray()
            .filter(
                (action) =>
                    barred === undefined ||
                    isServer ||
                    !(action instanceof HTMLElement) ||
                    action.dataset["action"] !== barred,
            );
    };
    const hasMenu = () =>
        actions
            .toArray()
            .some((action) => !isServer && action instanceof HTMLElement && action.matches(MENU));
    const container = createContainer();

    return renderElement(
        "div",
        "header-actions",
        omit(properties, "children", "onOverflow"),
        styles.actions,
        {
            ref: container.attach,
            get children() {
                return (
                    <Overflow xstyle={styles.overflow}>
                        <Show when={!hasMenu()}>
                            <OverflowMenu />
                        </Show>
                        <For each={shown()}>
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
                        <HeaderOverflow
                            onOverflow={properties.onOverflow}
                            header={container.element}
                            actions={() =>
                                shown().filter((action) => action instanceof HTMLElement)
                            }
                        />
                    </Overflow>
                );
            },
        },
    );
}

/** Hand on the overflow around it, and show its actions with the words its width fits. */
function HeaderOverflow(properties: {
    /** Take the overflow. */
    readonly onOverflow: (overflow: OverflowState) => void;
    /** Read the header, none before it mounts. */
    readonly header: () => HTMLElement | undefined;
    /** List the actions' elements. */
    readonly actions: () => readonly HTMLElement[];
}): JSX.Element {
    // hand on the overflow
    const overflow = useOverflow();
    onSettled(() => {
        properties.onOverflow(overflow);
    });

    // show the words of every action, then of the last one alone, then of none
    const isNarrow = createNarrow(properties.header);
    const isShort = createNarrow(properties.header, FULL_WIDTH);
    createEffect(
        () => ({ actions: properties.actions(), isNarrow: isNarrow(), isShort: isShort() }),
        (shown) => {
            labeledOf(shown.actions).forEach((action, index, labeled) =>
                action.toggleAttribute(
                    "data-compact",
                    shown.isNarrow || (shown.isShort && index < labeled.length - 1),
                ),
            );
            overflow.measure();
        },
    );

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
