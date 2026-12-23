import * as style from "@destack/style";
import { AsyncBoundary } from "../boundary/index.ts";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { icon, space, weight } from "@destack/theme/tokens.stylex";
import { bands, bar } from "../shell/bands.stylex.ts";
import {
    children,
    createSignal,
    For,
    isServer,
    type JSX,
    omit,
    onSettled,
    Show,
    untrack,
} from "@destack/view";
import {
    Overflow,
    OverflowHiddenContext,
    OverflowMenu,
    type OverflowState,
    useOverflow,
} from "../overflow/index.ts";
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

/** The icon in an action. */
const ICON = "[data-slot=icon]";

/** The pixels by which browsers round a length. */
const ROUNDING = 1;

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

/** Render a header's actions in an overflow, after a menu unless they have their own. */
function HeaderActionList(
    properties: HeaderElementProperties<HTMLDivElement> & {
        /** Take the overflow the actions stand in. */
        readonly onOverflow: (overflow: OverflowState) => void;
    },
): JSX.Element {
    // read the actions, and whether they have a menu of their own
    const actions = children(() => properties.children);
    const hasMenu = () =>
        actions
            .toArray()
            .some((action) => !isServer && action instanceof HTMLElement && action.matches(MENU));
    let element: HTMLElement | undefined;

    return renderElement(
        "div",
        "header-actions",
        omit(properties, "children", "onOverflow"),
        styles.actions,
        {
            ref: (created: HTMLElement) => {
                element = created;
            },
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
                        <HeaderOverflow
                            onOverflow={properties.onOverflow}
                            header={() => element?.parentElement ?? undefined}
                            actions={() =>
                                actions.toArray().filter((action) => action instanceof HTMLElement)
                            }
                        />
                    </Overflow>
                );
            },
        },
    );
}

/** Hand on the overflow around it, and shorten its actions to icons where room is short. */
function HeaderOverflow(properties: {
    /** Take the overflow. */
    readonly onOverflow: (overflow: OverflowState) => void;
    /** Read the header, none before it mounts. */
    readonly header: () => HTMLElement | undefined;
    /** List the actions' elements. */
    readonly actions: () => readonly HTMLElement[];
}): JSX.Element {
    const overflow = useOverflow();
    onSettled(() => {
        // hand on the overflow
        properties.onOverflow(overflow);
        const header = properties.header();
        if (header === undefined) {
            return undefined;
        }

        // measure the header again as what stands in it changes, and fit it as its room does
        let whole = 0;
        const fit = () => shortenActions(untrack(properties.actions), overflow, header, whole);
        const measure = () => {
            whole = measureWhole(header, untrack(properties.actions), overflow);
            fit();
            changes.takeRecords();
        };
        const changes = new MutationObserver((records) => {
            if (records.some((record, index) => isChanging(record, records.slice(0, index)))) {
                measure();
            }
        });
        changes.observe(header, {
            subtree: true,
            childList: true,
            characterData: true,
            attributeFilter: ["style"],
            attributeOldValue: true,
        });
        const resizes = new ResizeObserver(fit);
        resizes.observe(header);
        measure();

        return () => {
            changes.disconnect();
            resizes.disconnect();
        };
    });

    return null;
}

/** List the actions with an icon and words, which show the icon alone where room is short. */
function labeledOf(actions: readonly HTMLElement[]): readonly HTMLElement[] {
    return actions.filter(
        (action) => action.querySelector(ICON) !== null && action.textContent.trim() !== "",
    );
}

/** Measure how wide a header is with all its layouts, its whole title and its actions' words. */
function measureWhole(
    header: HTMLElement,
    actions: readonly HTMLElement[],
    overflow: OverflowState,
): number {
    // show every word
    labeledOf(actions).forEach((action) => action.removeAttribute("data-compact"));
    overflow.measure();

    // let the header take the width it asks for
    const { inlineSize } = header.style;
    header.style.inlineSize = "max-content";
    const whole = header.offsetWidth;
    header.style.inlineSize = inlineSize;

    return whole;
}

/** Show a header's actions as icons where its whole width does not fit. */
function shortenActions(
    actions: readonly HTMLElement[],
    overflow: OverflowState,
    header: HTMLElement,
    whole: number,
): void {
    // leave actions that already show as they should
    const isCompact = whole > header.offsetWidth + ROUNDING;
    const changed = labeledOf(actions).filter(
        (action) => action.hasAttribute("data-compact") !== isCompact,
    );
    if (changed.length === 0) {
        return;
    }

    // change the others before the browser draws them
    changed.forEach((action) => action.toggleAttribute("data-compact", isCompact));
    overflow.measure();
}

/** Report whether a mutation changes a header's width, given those before it. */
function isChanging(record: MutationRecord, earlier: readonly MutationRecord[]): boolean {
    // leave out popovers, which take no room in a header
    const { target } = record;
    const element = target instanceof Element ? target : target.parentElement;
    if (element === null || element.closest("[popover]") !== null) {
        return false;
    }
    // compare a style with the one before the first change, as measuring sets and restores it
    else if (record.type === "attributes") {
        const isFirst = !earlier.some(
            (each) => each.type === "attributes" && each.target === target,
        );

        return isFirst && (record.oldValue ?? "") !== (element.getAttribute("style") ?? "");
    }
    // take any other change
    else {
        return true;
    }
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
