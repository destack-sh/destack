import { type Action, type ActionInputs, field, type ValuesOf } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import type { IconName } from "@destack/icon";
import { state } from "@destack/theme/state";
import { t } from "@destack/locale";
import { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { media } from "@destack/style/media.stylex";
import { color, icon, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { bands, bar } from "../shell/bands.stylex.ts";
import { text } from "@destack/theme/text";
import {
    createContext,
    createDeferred,
    createSignal,
    createUniqueId,
    type JSX,
    merge,
    omit,
    onFlush,
    Show,
    useAction,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { ActionButton, type ActionButtonProperties } from "../action/index.ts";
import { Button } from "../button/index.ts";
import { Checkbox } from "../checkbox/index.ts";
import { DisclosureCaret, indicator } from "../disclosure/index.ts";
import { nest } from "../disclosure/nest.stylex.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { useDragOpen } from "../drag/index.ts";
import { Icon } from "../icon/index.ts";
import { icons, weights } from "../icon/icons.stylex.ts";
import { KbdShortcut } from "../kbd/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { Input, type InputProperties } from "../input/index.ts";
import { createScrollLine, scrollLine, touch } from "../position/index.ts";
import {
    type ElementProperties,
    mergeProperties,
    type Render,
    renderElement,
} from "../render/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { checkMarker, entryMarker, subEntryMarker } from "./marker.stylex.ts";
import { surfaces } from "@destack/theme/surface.stylex";

/** The 32-bit FNV-1a offset basis, which starts each skeleton row's hash. */
const FNV_OFFSET = 2_166_136_261;

/** The 32-bit FNV-1a prime, which mixes each character into the hash. */
const FNV_PRIME = 16_777_619;

/** The share of a plate its icon fills. */
const PLATE_ICON = 0.75;

/** The styles of a panel's parts. */
const styles = style.create({
    // size the plate as a plain icon, so labels line up
    plate: {
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        inlineSize: icon.base,
        blockSize: icon.base,
        borderRadius: radius[1],
        [icons.size]: `calc(${icon.base} * ${PLATE_ICON})`,
    },
    // fill the plate with its hue
    plateFill: (background: string, foreground: string) => ({
        backgroundColor: background,
        color: foreground,
        [icons.weight]: weights.tile,
    }),
    header: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        padding: space[2],
        paddingInlineStart: `max(${space[2]}, ${bands.room})`,
    },
    footer: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        padding: space[2],
        // end on the line of a rail's last tile
        paddingBlockEnd: space[3],
    },
    content: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        minHeight: 0,
        overflow: "auto",
    },
    input: {
        width: "100%",
        backgroundColor: surfaces.ground,
        boxShadow: "none",
    },
    separator: {
        height: 0,
        marginInline: space[2],
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderTopColor: color.border,
    },
    // center a first row in the band under a bar, as a rail's first place
    group: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        padding: space[2],
        paddingBlockStart: {
            default: space[2],
            ":first-child": `calc((${bar.height} - ${size.row}) / 2)`,
        },
    },
    groupLabel: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        height: size.row,
        paddingInline: space.rowInset,
        color: color.foreground,
        fontWeight: weight.regular,
        whiteSpace: "nowrap",
    },
    // stand before the action at a heading's end
    fold: {
        insetInlineEnd: `calc(${space.rowInset} - (${size[1]} - ${icon.base}) / 2 + ${size[1]})`,
    },
    groupAction: { position: "absolute", top: space[3], right: space[3] },
    menu: {
        display: "flex",
        flexDirection: "column",
    },
    menuItem: { position: "relative" },
    // lay out a row's icon and words, the icon at the theme's size
    menuButton: {
        [icons.size]: icon.base,
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        width: "100%",
        height: size.row,
        overflow: "hidden",
        paddingInlineStart: {
            default: space.rowInset,
            [style.when.siblingBefore(":is(*)", checkMarker)]:
                `calc(${space.rowInset} + ${icon.base} + ${space.rowGap})`,
        },
        paddingInlineEnd: space.rowInset,
        borderRadius: radius[3],
        textAlign: "start",
        whiteSpace: "nowrap",
    },
    // center an entry's action in its row, its icon as far from the end as the row's icon from the start
    menuAction: {
        position: "absolute",
        insetBlockStart: `calc((${size.row} - ${size[1]}) / 2)`,
        insetInlineEnd: `calc(${space.rowInset} - (${size[1]} - ${icon.base}) / 2)`,
    },
    // show an action while the person points at its row or is in it, always without a pointer
    quiet: {
        opacity: {
            default: 1,
            [media.hover]: {
                default: 0,
                [style.when.ancestor(":hover", subEntryMarker)]: 1,
                [style.when.ancestor(":focus-within", subEntryMarker)]: 1,
            },
        },
    },
    // start a sub-entry's icon inside its nest
    menuSubButton: {
        paddingInlineStart: {
            default: `calc(${space.rowInset} + ${nest.inset})`,
            [style.when.siblingBefore(":is(*)", checkMarker)]:
                `calc(${space.rowInset} + ${icon.base} + ${space.rowGap})`,
        },
    },
    // set a checkbox where an entry's icon sits, above its button
    menuCheck: {
        position: "absolute",
        zIndex: 1,
        insetBlockStart: `calc((${size.row} - ${icon.base}) / 2)`,
        insetInlineStart: space.rowInset,
    },
    menuCheckHue: (solid: string) => ({ borderColor: solid }),
    menuCheckFill: (solid: string, label: string) => ({ backgroundColor: solid, color: label }),
    // keep the room of an entry until it is known whether the person may run it
    menuUnknown: { visibility: "hidden" },
    menuHidden: { display: "none" },
    menuBusy: { cursor: "progress" },
    // push an action's keys to the end of its entry
    menuKeys: {
        // leave out what a finger cannot press
        display: { default: null, [media.pointerCoarse]: "none" },
        marginInlineStart: "auto",
        color: color.mutedForeground,
        letterSpacing: "0.1em",
    },
    menuBadge: {
        position: "absolute",
        display: "flex",
        alignItems: "center",
        insetBlock: 0,
        insetInlineEnd: space.rowInset,
        color: {
            default: color.mutedForeground,
            [media.forcedColors]: {
                default: "CanvasText",
                [style.when.ancestor(":has([data-active])", entryMarker)]: "HighlightText",
            },
        },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        fontVariantNumeric: "tabular-nums",
        pointerEvents: "none",
    },
    skeleton: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        height: size.row,
        paddingInlineStart: `calc(${space.rowInset} + ${nest.inset})`,
        paddingInlineEnd: space.rowInset,
    },
    skeletonIcon: {
        width: icon.base,
        height: icon.base,
        borderRadius: radius[2],
    },
    skeletonText: {
        flex: 1,
    },
    skeletonWidth: (textWidth: string) => ({
        width: textWidth,
    }),
    skeletonLine: {
        width: "100%",
        height: space[4],
    },
    // start the children's icons under the parent's title, their fill as wide as the parent's
    menuNest: {
        [nest.inset]: `calc(${icon.base} + ${space.rowGap})`,
    },
});

/** The group that a group label labels. */
interface PanelGroupState {
    /** The id of its label. */
    readonly label: string;
    /** Its rendered labels. */
    readonly labels: CollectionBuilder<string>;
}

/** The group around a group label, or null outside a group. */
const PanelGroupContext = createContext<PanelGroupState | null>(null);

/** The properties people change in a panel entry's controls and inspector. */
const PANEL_MENU_BUTTON_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
};

/** The properties people change in a nested panel entry's controls and inspector. */
const PANEL_MENU_SUB_BUTTON_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
};

/** The properties of an element of a panel, the native element's attributes included. */
export type PanelElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties of a panel entry besides its declared ones: its link. */
export type PanelMenuButtonAttributes = PanelElementProperties<
    JSX.ButtonHTMLAttributes<HTMLButtonElement> & JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** The link target, which renders the button as a link. */
    readonly href?: string | undefined;
    /** Render another element with the button's attributes, such as a router's link. */
    readonly render?: Render | undefined;
};

/** The properties of a nested panel entry besides its declared ones: its link's. */
export type PanelMenuSubButtonAttributes = PanelElementProperties<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** Render another element with the link's attributes, such as a router's link. */
    readonly render?: Render;
};

/** Render the top of a panel. */
export function PanelHeader(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-header", bounded(properties), styles.header);
}

/** Render the bottom of a panel. */
export function PanelFooter(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-footer", bounded(properties), styles.footer);
}

/** Render the scrolling middle of a panel with its groups. */
export function PanelContent(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement(
        "div",
        "panel-content",
        bounded(properties),
        [styles.content, scrollLine.ends],
        { ref: createScrollLine() },
    );
}

/** Render a search or filter field of a panel, an input sized to it. */
export function PanelInput(properties: InputProperties): JSX.Element {
    return (
        <Input data-slot="panel-input" {...properties} xstyle={[styles.input, properties.xstyle]} />
    );
}

/** Render a line between parts of a panel. */
export function PanelSeparator(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-separator", properties, styles.separator, {
        role: "separator",
    });
}

/** Render a group of a panel's menus. */
export function PanelGroup(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // label the group by its rendered label
    const group: PanelGroupState = {
        label: createUniqueId(),
        labels: new CollectionBuilder<string>(),
    };

    return (
        <PanelGroupContext value={group}>
            {renderElement("div", "panel-group", properties, [touch, styles.group], {
                role: "group",
                get "aria-labelledby"() {
                    return group.labels.size() > 0 ? group.label : undefined;
                },
            })}
        </PanelGroupContext>
    );
}

/** Render the label of a group. */
export function PanelGroupLabel(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // label the group around it while it renders
    const group = useContext(PanelGroupContext);
    group?.labels.add(group.label);

    return renderElement("div", "panel-group-label", properties, [text.sm, styles.groupLabel], {
        id: group?.label,
    });
}

/** Render an action's button in the corner of a group, such as one that adds an entry. */
export function PanelGroupAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton
            isIconOnly
            variant="ghost"
            size="sm"
            data-slot="panel-group-action"
            {...properties}
            xstyle={[styles.groupAction, properties.xstyle]}
        />
    );
}

/** Render the body of a group. */
export function PanelGroupContent(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-group-content", properties, null);
}

/** Render a list of menu entries. */
export function PanelMenu(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLUListElement>>,
): JSX.Element {
    return renderElement("ul", "panel-menu", properties, styles.menu);
}

/** Render one entry of a menu. */
export function PanelMenuItem(
    properties: PanelElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    return renderElement("li", "panel-menu-item", properties, [entryMarker, styles.menuItem]);
}

/** The properties of an entry's icon plate: its element's, and the hue it fills with. */
export type PanelMenuIconProperties = PanelElementProperties<
    JSX.HTMLAttributes<HTMLSpanElement>
> & {
    /** The hue the plate fills with. */
    readonly color: Hue;
};

/** Render an entry's icon on a small plate in its hue. */
export function PanelMenuIcon(properties: PanelMenuIconProperties): JSX.Element {
    return renderElement("span", "panel-menu-icon", omit(properties, "color"), () => [
        styles.plate,
        styles.plateFill(swatches[properties.color].solid, swatches[properties.color].label),
    ]);
}

/** Render an entry's button, or its link with `href`. */
export const PanelMenuButton = defineComponent({
    name: "panelMenuButton",
    properties: PANEL_MENU_BUTTON_PROPERTIES,
    render(
        properties: RenderProperties<
            PanelMenuButtonAttributes,
            typeof PANEL_MENU_BUTTON_PROPERTIES
        >,
    ): JSX.Element {
        // render a link for an address, which a waiting drag opens too, else a button
        const opening = useDragOpen();
        const rest = mergeProperties(
            () => (properties.href === undefined ? {} : opening),
            omit(properties, "active"),
        );

        return renderElement(
            () => (properties.href === undefined ? "button" : "a"),
            "panel-menu-button",
            rest,
            () => [
                text.sm,
                state.focus,
                state.hover,
                state.hoverText,
                styles.menuButton,
                properties.active && state.current,
            ],
            {
                get type() {
                    return properties.href === undefined ? "button" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
            },
        );
    },
});

/** The properties of a panel entry, its native attributes included. */
export type PanelMenuButtonProperties = ComponentProperties<typeof PanelMenuButton>;

/** Render a placeholder row of a menu while its entries load: a square for its icon, and a line. */
export function PanelMenuSkeleton(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // vary the text's width between rows
    const rest = omit(properties, "children");
    const textWidth = `${50 + (hashOf(createUniqueId()) % 40)}%`;

    return renderElement("div", "panel-menu-skeleton", rest, styles.skeleton, {
        get children() {
            return (
                <>
                    <Skeleton xstyle={styles.skeletonIcon} />
                    <div {...style.attrs(styles.skeletonText, styles.skeletonWidth(textWidth))}>
                        <Skeleton xstyle={styles.skeletonLine} />
                    </div>
                </>
            );
        },
    });
}

/** The place of a button at the end of an entry. */
export const menuActionStyle = styles.menuAction;

/** Render an action's button at the end of an entry, such as one that adds a sub-entry. */
export function PanelMenuAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton
            isIconOnly
            variant="ghost"
            size="sm"
            data-slot="panel-menu-action"
            {...properties}
            xstyle={[styles.menuAction, properties.xstyle]}
        />
    );
}

/** Render the heading of a listing: the link to it, then its buttons. */
export function PanelMenuHeading(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-menu-heading", properties, [
        subEntryMarker,
        styles.menuItem,
    ]);
}

/** Render the caret that folds what stands below a heading, before the action at its end. */
export function PanelMenuFold(properties: {
    /** The title of the heading. */
    readonly label: string;
    /** Whether what stands below is open. */
    readonly isOpen: boolean;
    /** Fold it or open it. */
    readonly onOpenChange: (isOpen: boolean) => void;
}): JSX.Element {
    return (
        <Button
            isIconOnly
            variant="ghost"
            size="sm"
            data-slot="panel-menu-fold"
            aria-label={properties.label}
            aria-expanded={properties.isOpen ? "true" : "false"}
            onClick={() => properties.onOpenChange(!properties.isOpen)}
            xstyle={[styles.menuAction, styles.fold, properties.isOpen && styles.quiet]}
        >
            <span {...style.attrs(indicator.base, properties.isOpen && indicator.open)}>
                <DisclosureCaret />
            </span>
        </Button>
    );
}

/** The properties of an entry that runs an action. */
export interface PanelMenuActionButtonProperties<Inputs extends ActionInputs = ActionInputs> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** The values the entry gives, the rest from where the person is. */
    readonly given?: Partial<ValuesOf<Inputs>>;
    /** The icon before the title, the action's own by default. */
    readonly icon?: IconName;
    /** The title, the action's own by default. */
    readonly children?: JSX.Element;
}

/** Render an entry that runs an action, such as searching or creating, its keys at its end. */
export function PanelMenuActionButton<Inputs extends ActionInputs>(
    properties: PanelMenuActionButtonProperties<Inputs>,
): JSX.Element {
    // run it where the entry stands
    const actions = useActions();
    const locale = useLocale();
    const [entry, setEntry] = createSignal<Element | undefined>(undefined, { ownedWrite: true });
    const own = useAction(() => {
        const element = entry();

        return element === undefined
            ? undefined
            : {
                  action: properties.action,
                  element: actions.placeOf(
                      properties.action,
                      element,
                      JsonValue.object(properties.given ?? {}),
                  ),
                  trigger: element,
                  given: properties.given,
                  isFollowed: false,
              };
    });

    // keep the last decision while the next one comes
    const isPermitted = createDeferred(own.isPermitted, { loadingValue: undefined });

    // read its title and the keys that run it
    const title = () => actions.title(properties.action, locale(), properties.given);
    const keys = () => actions.shortcut(properties.action, properties.given);

    return (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => (
                    <PanelMenuButton
                        {...mergeProperties(attributes, {
                            ref: (element: HTMLElement) => onFlush(() => void setEntry(element)),
                        })}
                        data-action={properties.action.name}
                        aria-keyshortcuts={
                            keys() === undefined ? undefined : actions.keyboard().aria(keys() ?? "")
                        }
                        aria-disabled={own.isEnabled() ? undefined : "true"}
                        aria-busy={own.isRunning() ? "true" : undefined}
                        xstyle={[
                            isPermitted() === undefined && styles.menuUnknown,
                            isPermitted() === false && styles.menuHidden,
                            own.isRunning() && styles.menuBusy,
                        ]}
                        onClick={() => own.isEnabled() && own.start()}
                    >
                        <Show when={properties.icon ?? properties.action.icon}>
                            {(shown) => <Icon icon={shown()} />}
                        </Show>
                        {properties.children ?? title()}
                        <Show when={keys()}>
                            {(shortcut) => (
                                <span aria-hidden="true" {...style.attrs(text.xs, styles.menuKeys)}>
                                    {actions.keyboard().format(shortcut())}
                                </span>
                            )}
                        </Show>
                    </PanelMenuButton>
                )}
            />
            <TooltipContent side="right">
                {title()}
                <Show when={keys()}>{(shortcut) => <KbdShortcut keys={shortcut()} />}</Show>
            </TooltipContent>
        </Tooltip>
    );
}

/** Render a count or status at the end of an entry. */
export function PanelMenuBadge(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-menu-badge", properties, [text.xs, styles.menuBadge]);
}

/** Render what nests below an entry, indented on a line under the entry's icon. */
export function PanelMenuNest(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "panel-menu-nest", properties, styles.menuNest);
}

/** Render a list of an entry's sub-entries, to nest below it. */
export function PanelMenuSub(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLUListElement>>,
): JSX.Element {
    return renderElement("ul", "panel-menu-sub", properties, styles.menu);
}

/** Render one sub-entry. */
export function PanelMenuSubItem(
    properties: PanelElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    return renderElement("li", "panel-menu-sub-item", properties, [
        subEntryMarker,
        styles.menuItem,
    ]);
}

/** Render an action's button at the end of a sub-entry, quiet until the person is at its row. */
export function PanelMenuSubAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs> & {
        /** Whether it shows at any time, as for a state the person set, false by default. */
        readonly isShown?: boolean;
    },
): JSX.Element {
    const button = omit(properties, "isShown");

    return (
        <PanelMenuAction
            {...button}
            xstyle={[properties.isShown === true ? null : styles.quiet, properties.xstyle]}
        />
    );
}

/** Render a checkbox in place of an entry's icon, before its button, in the entry's color. */
export function PanelMenuCheck(properties: {
    /** What it shows, as the entry's title. */
    readonly "aria-label": string;
    /** The entry's color, the accent by default. */
    readonly color?: Hue | undefined;
    /** Whether the entry's things show. */
    readonly checked: boolean;
    /** Show or hide the entry's things. */
    readonly onCheckedChange: (checked: boolean) => void;
}): JSX.Element {
    const colors = () => swatches[properties.color ?? "accent"];

    return (
        <Checkbox
            aria-label={properties["aria-label"]}
            checked={properties.checked}
            onCheckedChange={(checked) => properties.onCheckedChange(checked)}
            xstyle={[
                checkMarker,
                styles.menuCheck,
                styles.menuCheckHue(colors().solid),
                properties.checked && styles.menuCheckFill(colors().solid, colors().label),
            ]}
        />
    );
}

/** Render a sub-entry's link, marked as the current page when active. */
export const PanelMenuSubButton = defineComponent({
    name: "panelMenuSubButton",
    properties: PANEL_MENU_SUB_BUTTON_PROPERTIES,
    render(
        properties: RenderProperties<
            PanelMenuSubButtonAttributes,
            typeof PANEL_MENU_SUB_BUTTON_PROPERTIES
        >,
    ): JSX.Element {
        const rest = omit(properties, "active");

        return renderElement(
            "a",
            "panel-menu-sub-button",
            rest,
            () => [
                text.sm,
                state.focus,
                state.hover,
                state.hoverText,
                styles.menuButton,
                styles.menuSubButton,
                properties.active && state.current,
            ],
            {
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
            },
        );
    },
});

/** The properties of a nested panel entry, the native link's attributes included. */
export type PanelMenuSubButtonProperties = ComponentProperties<typeof PanelMenuSubButton>;

/** Load a part's children, and catch their failure, inside the part. */
function bounded(
    properties: PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): PanelElementProperties<JSX.HTMLAttributes<HTMLDivElement>> {
    return merge(properties, {
        get children() {
            return <AsyncBoundary>{properties.children}</AsyncBoundary>;
        },
    });
}

/** Hash an identifier to a whole number, alike on the server and in the hydrating page. */
function hashOf(id: string): number {
    // mix each character into the hash
    let hash = FNV_OFFSET;
    for (const character of id) {
        hash = Math.imul(hash ^ character.charCodeAt(0), FNV_PRIME) >>> 0;
    }

    return hash;
}
