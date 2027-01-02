import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import type { Action } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, size, space, weight, width } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    createUniqueId,
    For,
    type JSX,
    Show,
    useContext,
    untrack,
    useLocale,
} from "@destack/view";
import { ActionButton, type ActionButtonProperties, MenuAction } from "../action/index.ts";
import { Button } from "../button/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverContext, PopoverTrigger } from "../popover/index.ts";
import { order } from "./order.stylex.ts";

/** The styles of a panel's section. */
const styles = style.create({
    section: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        // stand apart below the rows and the button that adds to them
        order: order.section,
        marginBlockStart: { default: space[4], ":first-child": 0 },
    },
    header: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        minHeight: size.row,
    },
    title: {
        flexGrow: 1,
        minWidth: 0,
        margin: 0,
        fontWeight: weight.regular,
    },
    // stand after the rows as the last of them, the icon under their labels
    row: {
        order: order.add,
        gridColumn: "1 / -1",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[1],
        minHeight: size.row,
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    // leave the row out where a person may add nothing
    add: {
        display: { default: "none", ":has([popover] button:not([hidden]))": "flex" },
    },
    // center the icon below a card's icons, and start the text with their values
    rowBelowIcons: {
        marginInlineStart: `calc((${size[3]} - ${icon.base}) / 2 - ${space[2]})`,
    },
    buttonBelowIcons: {
        columnGap: `calc((${size[3]} - ${icon.base}) / 2 + ${space[3]})`,
    },
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    list: {
        display: "flex",
        flexDirection: "column",
        minWidth: width.label,
    },
});

/** The styles of a button in the list of what a panel can still take. */
export const panelAdd = style.create({
    item: {
        width: "100%",
        justifyContent: "flex-start",
        color: color.foreground,
        fontWeight: weight.regular,
    },
});

/** The panel whose empty sections share one list. */
interface PanelList {
    /** What the panel shows, whose change places every section anew. */
    readonly key: Accessor<string>;
    /** What the list offers, each drawn there. */
    readonly items: CollectionBuilder<() => JSX.Element>;
    /** What ends the list, each drawn there. */
    readonly last: CollectionBuilder<() => JSX.Element>;
    /** Whether it is in a popover, which shows only what has a value, labelled by icons. */
    readonly isBrief: boolean;
}

/** The panel with a list around a section, none where each section has its heading. */
const PanelListContext = createContext<PanelList | null>(null);

/** Report whether the panel around is in a popover: only what has a value, labelled by icons. */
export function useIsBrief(): boolean {
    return useContext(PanelListContext)?.isBrief === true;
}

/** Where a section stands: in its place, in the list, or opened below that row. */
type SectionPosition = "section" | "list" | "both";

/** The properties of a section of a panel. */
export interface PanelSectionProperties {
    /** The heading. */
    readonly label: Message;
    /** The icon beside the label in the list. */
    readonly icon: IconName;
    /** The action that adds to it, several to pick from, or null where a person only reads it. */
    readonly add: Action | readonly Action[] | null;
    /** The action that takes its value away, for a value that can be none. */
    readonly remove?: Action;
    /** Whether it has content, as it has by default. */
    readonly when?: boolean;
    /** The content. */
    readonly children: JSX.Element;
}

/** Render a section of a panel: its heading, how a person adds to it, and its content. */
export function PanelSection(properties: PanelSectionProperties): JSX.Element {
    // place the section once for what the panel shows
    const locale = useLocale();
    const id = createUniqueId();
    const sections = useContext(PanelListContext);
    const isFull = () => properties.when !== false;
    const placed = createMemo<{ readonly key: string; readonly placement: SectionPosition }>(
        (last) => {
            // give a section its heading in a panel without a list
            const key = sections?.key() ?? "";
            if (sections === null) {
                return { key, placement: "section" };
            }
            // place it anew for other objects
            else if (last?.key !== key) {
                return { key, placement: isFull() ? "section" : "list" };
            }
            // open it below the list once it has content
            else {
                return last.placement === "list" && isFull() ? { key, placement: "both" } : last;
            }
        },
        { equals: (one, other) => one.key === other.key && one.placement === other.placement },
    );
    const placement = () => placed().placement;
    const label = () => locale().capitalize(locale().render(properties.label));

    // take the value away where there is one, else add
    const removal = () => (isFull() ? properties.remove : undefined);

    return (
        <>
            {/* Button in the list, which stays while the section is open below */}
            <Show when={placement() !== "section" && properties.add} keyed>
                {(add) => (
                    <PanelAdd>
                        <PanelAddButton add={add} icon={properties.icon} xstyle={panelAdd.item}>
                            {label()}
                        </PanelAddButton>
                    </PanelAdd>
                )}
            </Show>

            {/* Heading and content */}
            <Show when={placement() !== "list"}>
                <section
                    data-slot="panel-section"
                    aria-labelledby={id}
                    {...style.attrs(styles.section)}
                >
                    <div data-edge="end" {...style.attrs(styles.header)}>
                        <h3 id={id} {...style.attrs(text.sm, styles.title)}>
                            {label()}
                        </h3>
                        <Show
                            when={removal()}
                            keyed
                            fallback={
                                <Show when={properties.add} keyed>
                                    {(add) => <PanelAddButton add={add} icon="plus" />}
                                </Show>
                            }
                        >
                            {(remove) => (
                                <ActionButton
                                    action={remove}
                                    icon="minus"
                                    variant="ghost"
                                    size="sm"
                                    isIconOnly
                                />
                            )}
                        </Show>
                    </div>
                    <Show when={isFull()}>{properties.children}</Show>
                </section>
            </Show>
        </>
    );
}

/** Render the button that adds to a section, a menu where there are several ways. */
export function PanelAddButton(properties: {
    /** The action, or several to pick from. */
    readonly add: Action | readonly Action[];
    /** The icon. */
    readonly icon: IconName;
    /** The label beside the icon, the action's title in a tooltip by default. */
    readonly children?: JSX.Element;
    /** The styles, the button's own by default. */
    readonly xstyle?: ActionButtonProperties["xstyle"];
}): JSX.Element {
    // tell one action from several, read once as a section keeps them
    const locale = useLocale();
    const add = untrack(() => properties.add);
    const isAlone = () => properties.children === undefined;
    if (!isSeveral(add)) {
        return (
            <ActionButton
                action={add}
                icon={properties.icon}
                variant="ghost"
                size="sm"
                isIconOnly={isAlone()}
                xstyle={properties.xstyle}
            >
                {properties.children}
            </ActionButton>
        );
    }

    // title the menu after its first action
    const title = () => {
        const [first] = add;

        return first === undefined || !isAlone() ? undefined : locale().render(first.title);
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(trigger) => (
                    <Button
                        {...trigger}
                        variant="ghost"
                        size="sm"
                        isIconOnly={isAlone()}
                        aria-label={title()}
                        xstyle={properties.xstyle}
                    />
                )}
            >
                <Icon icon={properties.icon} />
                {properties.children}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <For each={add}>{(action) => <MenuAction action={action} />}</For>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Report whether a section is added to in several ways. */
function isSeveral(add: Action | readonly Action[]): add is readonly Action[] {
    return Array.isArray(add);
}

/** Render what a panel can still take, in the one list of its panel. */
export function PanelAdd(properties: {
    /** The buttons, each its icon and label. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open a list here outside a panel
    const sections = useContext(PanelListContext);
    if (sections === null) {
        return <PanelAddList>{properties.children}</PanelAddList>;
    }
    sections.items.add(() => properties.children);

    return null;
}

/** Render what ends the list of a panel, such as the button for a new property. */
export function PanelAddEnd(properties: {
    /** The buttons, each its icon and label. */
    readonly children: JSX.Element;
}): JSX.Element {
    useContext(PanelListContext)?.last.add(() => properties.children);

    return null;
}

/** Render what stands outside the panel around, such as the content of a popover. */
export function PanelOutside(properties: { readonly children: JSX.Element }): JSX.Element {
    return <PanelListContext value={null}>{properties.children}</PanelListContext>;
}

/** Whether the list of what a person can add is open around, false outside one. */
const PanelAddContext = createContext<Accessor<boolean>>(() => false);

/** Read whether the list of what a person can add is open around. */
export function useIsAdding(): Accessor<boolean> {
    return useContext(PanelAddContext);
}

/** Render the quiet button that opens the list of what a person can add. */
function PanelAddList(properties: {
    /** The buttons of the list. */
    readonly children: JSX.Element;
}): JSX.Element {
    // close once a button has run or what it opened closes
    const isBrief = useIsBrief();
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);
    const closeAfter = (event: Event): void => {
        // leave the list's own opening and closing
        const { target, currentTarget } = event;
        if (!(target instanceof Element) || target === currentTarget) {
            return;
        }

        // read whether the button ran, or a menu, popover or dialog of a button closed
        const button = target.closest("button");
        const hasRun = event.type === "click" && button?.ariaHasPopup === null;
        const hasClosed =
            event instanceof ToggleEvent &&
            event.newState === "closed" &&
            target.matches("[popover=auto], dialog");
        if (hasRun || hasClosed) {
            setOpen(false);
        }
    };

    return (
        <div
            data-slot="panel-add"
            {...style.attrs(text.sm, styles.row, styles.add, isBrief && styles.rowBelowIcons)}
        >
            <Popover open={isOpen()} onOpenChange={setOpen}>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            size="sm"
                            xstyle={[styles.quiet, isBrief && styles.buttonBelowIcons]}
                        />
                    )}
                >
                    <Icon icon="plus" />
                    {locale().render(t.context("action")`Add`)}
                </PopoverTrigger>
                <PopoverContent mounted="always" align="start" width="fit">
                    <div
                        ref={(element) => {
                            element.addEventListener("click", closeAfter);
                            element.addEventListener("toggle", closeAfter, { capture: true });
                        }}
                        {...style.attrs(styles.list)}
                    >
                        <PanelAddContext value={isOpen}>
                            <PanelOutside>{properties.children}</PanelOutside>
                        </PanelAddContext>
                    </div>
                </PopoverContent>
            </Popover>
        </div>
    );
}

/** Render a list of buttons, such as the actions of a connection. */
export function PanelActions(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="panel-actions" {...style.attrs(text.sm, styles.row)}>
            {properties.children}
        </div>
    );
}

/** Render the panel around sections, its empty ones in one list. */
export function PanelSectionList(properties: {
    /** What the panel shows, whose change places every section anew. */
    readonly of: string;
    /** The sections. */
    readonly children: JSX.Element;
}): JSX.Element {
    // collect what a person can add
    const items = new CollectionBuilder<() => JSX.Element>();
    const last = new CollectionBuilder<() => JSX.Element>();

    // show only what has a value in a popover
    const isBrief = useContext(PopoverContext) !== null;

    return (
        <PanelListContext value={{ key: () => properties.of, items, last, isBrief }}>
            {properties.children}

            {/* What a person can add */}
            <PanelAddList>
                <For each={items.items()}>{(content) => content()}</For>
                <For each={last.items()}>{(content) => content()}</For>
            </PanelAddList>
        </PanelListContext>
    );
}
