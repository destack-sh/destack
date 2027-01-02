import type { IconName } from "@destack/icon";
import { AsyncShow } from "../boundary/index.ts";
import { field } from "@destack/object";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    radius,
    size,
    space,
    stroke,
    text,
    width,
} from "@destack/theme/tokens.stylex";
import { transition } from "@destack/theme/motion";
import * as typography from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    For,
    type JSX,
    merge,
    omit,
    onCleanup,
    type Setter,
    Show,
    useContext,
    untrack,
    useLocale,
    usePageWindow,
} from "@destack/view";
import { createMediaQuery } from "@destack/view/primitives/media";
import { Button } from "../button/index.ts";
import { TOUCH } from "../interaction/index.ts";
import { Loader } from "../loader/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import {
    Autocomplete,
    AutocompleteState,
    type AutocompleteProperties,
    type AutocompleteValueProperties,
} from "../autocomplete/index.ts";
import { dialogs } from "../dialog/dialog.stylex.ts";
import { touch } from "../position/index.ts";
import { keyboard } from "../position/keyboard.stylex.ts";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    type DialogProperties,
    useDialog,
} from "../dialog/index.ts";
import {
    ListBox,
    ListBoxContext,
    ListBoxState,
    ListBoxEmpty,
    type ListBoxEmptyProperties,
    ListBoxItem,
    ListBoxItemDescription,
    type ListBoxItemAttributes,
    ListBoxLoading,
    ListBoxGroup,
    ListBoxGroupLabel,
    ListBoxSeparator,
    useListBox,
} from "../list-box/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import { OpenChange, OpenContext } from "../layer/index.ts";
import { mergeProperties, renderElement, type Render } from "../render/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { dialogList, iconMarker, itemMarker } from "./command.stylex.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surface } from "@destack/theme/surface";
import { safeArea } from "../shell/bands.stylex.ts";

/** The widest a command dialog grows, 720px. */
const DIALOG_WIDTH = width.palette;

/** The room beside an icon in the column the options' icons and avatars share. */
const ICON_ROOM = `(${icon.lg} - ${icon.base}) / 2`;

/** The widest a small command dialog grows, 480px. */
const DIALOG_SMALL_WIDTH = `calc(2 / 3 * ${width.palette})`;

/** The viewport height a command dialog's search, footer and offsets take. */
const DIALOG_CHROME = `(2 * ${dialogs.top} + 2 * ${size[4]})`;

/** The tallest a command dialog's options grow, and their fixed height in a body. */
const DIALOG_LIST_HEIGHT = `min(calc(10 * ${size[3]}), 100dvh - ${keyboard.height} - ${DIALOG_CHROME})`;

/** The room before a command dialog's icons, headings and footer. */
const DIALOG_INSET = `calc(${space.popupInset} + ${space.rowInset} + ${ICON_ROOM})`;

/** A command too narrow for a detail beside a list of readable rows, under 36rem. */
const NARROW_QUERY = "@container command (width < 36rem)";

/** The styles of a command and its elements. */
const styles = style.create({
    dialog: {
        // open and close at once, as a palette opened many times a day should
        transitionDuration: "0s",
        "::backdrop": { transitionDuration: "0s" },
        paddingBlock: 0,
        paddingInline: 0,
        gap: 0,
        overflowX: "hidden",
        overflowY: "hidden",
    },
    window: {
        width: `min(100% - 2 * ${space[4]}, ${DIALOG_WIDTH})`,
        [dialogList.height]: DIALOG_LIST_HEIGHT,
    },
    small: {
        width: `min(100% - 2 * ${space[4]}, ${DIALOG_SMALL_WIDTH})`,
    },
    // fill the height below the search and above the footer
    full: {
        [dialogList.height]: "100dvh",
        paddingBlockStart: safeArea.top,
    },
    // leave a home indicator its room
    room: (bottom: string) => ({
        paddingBlockEnd: `max(0px, ${bottom} - ${keyboard.height})`,
    }),
    // keep a dialog clear until its content shows, still taking the focus and the keys
    clear: {
        opacity: 0,
        "::backdrop": { opacity: 0 },
    },
    command: {
        display: "flex",
        flexDirection: "column",
        width: "100%",
        containerName: "command",
        containerType: "inline-size",
        overflow: "hidden",
        borderRadius: radius[3],
        color: color.foreground,
    },
    // set the search as the first row: the options' height and edges, past the list's inset
    search: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        flexShrink: 0,
        height: size.row,
        marginBlockStart: space.popupInset,
        paddingInline: `calc(${space.popupInset} + ${space.rowInset})`,
        color: color.mutedForeground,
    },
    // write at the options' size, at least 16px for a touch to keep its page unzoomed
    input: {
        flex: 1,
        height: "100%",
        fontSize: { default: "inherit", [media.pointerCoarse]: "max(16px, 1em)" },
        outlineStyle: "none",
        color: color.foreground,
        "::placeholder": { color: color.mutedForeground },
    },
    // end the cross on the edge the options end on
    close: {
        flexShrink: 0,
        marginInlineEnd: `calc(-1 * ${space[2]})`,
    },
    icon: {
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: icon.lg,
    },
    list: {
        flexGrow: 1,
        minWidth: 0,
        maxHeight: `calc(8 * ${size[3]})`,
        overflowX: "hidden",
        overflowY: "auto",
        padding: space.popupInset,
    },
    separator: {
        marginBlock: space[1],
    },
    // leave the keys out under a finger
    shortcut: {
        display: { default: null, [media.pointerCoarse]: "none" },
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    description: {
        // shrink before the option's name wraps
        flexShrink: 9999,
        overflow: "hidden",
        color: color.mutedForeground,
        whiteSpace: "nowrap",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
    },
    item: {
        // keep each option on one line
        whiteSpace: "nowrap",
    },
    idle: {
        backgroundColor: "transparent",
    },
    // size a loading option's row as an option
    placeholder: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        minHeight: size.row,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
    },
    placeholderIcon: {
        width: icon.base,
        height: icon.base,
    },
    placeholderTitle: {
        width: "40%",
        height: space[3],
    },
    // set the title and its description on one baseline, shrinking before the row's end
    itemLabel: {
        display: "flex",
        alignItems: "baseline",
        gap: space[2],
        minWidth: 0,
    },
    // shorten the title at the row's end
    itemTitle: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
    },
    meta: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[2],
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    footer: {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: space[4],
        paddingBlock: space[2],
        paddingInline: space[3],
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderTopColor: color.border,
        color: color.mutedForeground,
    },
    // leave the hint out under a finger, which has no keys
    hint: {
        display: { default: "flex", [media.pointerCoarse]: "none" },
        alignItems: "center",
        gap: space[2],
    },
    body: {
        display: "flex",
        flex: 1,
        minHeight: 0,
    },
    fields: {
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        columnGap: space[4],
        rowGap: space[2],
        marginBlock: space[4],
    },
    label: {
        color: color.mutedForeground,
    },
    value: {
        margin: 0,
    },
    location: {
        marginInlineEnd: "auto",
    },
    detail: {
        display: { default: null, [NARROW_QUERY]: "none" },
        flex: "0 0 40%",
        minWidth: 0,
        overflowY: "auto",
        padding: space[4],
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: stroke.border,
        borderInlineStartColor: color.border,
    },
    page: {
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[1],
        height: size[1],
        paddingInline: space[2],
        borderRadius: radius[2],
        backgroundColor: color.muted,
        color: color.foreground,
        whiteSpace: "nowrap",
    },
});

/** The styles a command and its elements add inside a dialog. */
const dialogStyles = style.create({
    // start the icons and the text on a panel's edges
    command: {
        [icons.size]: icon.base,
        "--destack-space-popup-inset": space[2],
        "--destack-space-row-inset": space[2],
        flexGrow: 1,
        minHeight: 0,
        borderRadius: "inherit",
    },
    // part the search from the results as the head of the dialog
    search: {
        height: size[4],
        marginBlockStart: 0,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        borderBottomColor: color.border,
    },
    // read as the text typed after it
    page: {
        fontSize: text.baseFontSize,
    },
    input: {
        fontSize: {
            default: text.baseFontSize,
            [media.pointerCoarse]: `max(16px, ${text.baseFontSize})`,
        },
    },
    list: {
        maxHeight: dialogList.height,
        padding: space[2],
    },
    group: {
        marginBlockStart: { default: space[2], ":first-child": 0 },
    },
    body: {
        flex: "1 1 auto",
        height: dialogList.height,
    },
    heading: {
        paddingBlockStart: space[1],
        paddingInline: `calc(${space.rowInset} + ${ICON_ROOM})`,
    },
    // start every title on one edge, keeping the icon's room in an option without one
    item: {
        gap: space[2],
        minHeight: `calc(${size[2]} + ${space[1]})`,
        paddingInlineStart: {
            default: `calc(${space.rowInset} + ${icon.lg} + ${space[2]})`,
            [style.when.descendant(":is(*)", iconMarker)]: space.rowInset,
        },
        paddingInlineEnd: space[3],
        borderRadius: radius[3],
    },
    separator: {
        marginBlock: `${space[2]} 0`,
        marginInline: `calc(-1 * ${space[2]})`,
    },
    footer: {
        flexShrink: 0,
        height: size[4],
        paddingBlock: 0,
        paddingInline: DIALOG_INSET,
    },
    detail: {
        paddingInline: DIALOG_INSET,
    },
});

/** The styles of a command filling a window. */
const windowStyles = style.create({
    // fill the frame around it, a page's or a mounted view's, the list above the footer
    command: {
        height: "100cqh",
        borderRadius: 0,
    },
    list: {
        maxHeight: "none",
    },
});

/** The styles of a frame a command dialog shows a command window in. */
export const commandFrame = style.create({
    // fill the dialog: its search bar, tallest list and footer bar
    window: {
        flexGrow: 1,
        minHeight: 0,
        width: "100%",
        height: `calc(2 * ${size[4]} + ${DIALOG_LIST_HEIGHT})`,
    },
});

/** Where a command sits: inline, in a command dialog, or filling a window of its own. */
type CommandPlacement = "inline" | "dialog" | "window";

/** Where the nearest command sits. */
const CommandPlacementContext = createContext<CommandPlacement>("inline");

/** Where a nested command sits. */
const CommandHostContext = createContext<CommandPlacement>("inline");

/** Close the dialog or the window around the nearest command, null for one inline. */
const CommandCloseContext = createContext<((event: Event) => void) | null>(null);

/** An icon by its name, or drawn by a function for any other. */
export type CommandIcon = IconName | (() => JSX.Element);

/** Draw an icon by its name or its function, nothing for none. */
export function drawIcon(drawn: CommandIcon | undefined): JSX.Element {
    // draw nothing for none, a name as its icon, and any other by its function
    if (drawn === undefined) {
        return undefined;
    } else if (typeof drawn === "function") {
        return drawn();
    }

    return <Icon icon={drawn} />;
}

/** A page a command shows in place of its root, such as the people an assignment picks from. */
export interface CommandPageEntry {
    /** The page's name, which its `CommandPage` shows under. */
    readonly name: string;
    /** The title its chip shows in the search. */
    readonly title: string;
    /** The icon its chip shows before the title, none for a page without one. */
    readonly icon?: CommandIcon;
}

/** The search of a command and the pages it has opened over its root, after cmdk's pages. */
export class CommandState {
    /** The search that filters the options. */
    readonly search: AutocompleteState;
    /** The pages opened over the root, the shown one last. */
    readonly pages: Accessor<readonly CommandPageEntry[]>;
    /** Whether a finger points at the options, which highlights none. */
    readonly #isTouch: Accessor<boolean>;
    /** Replace the pages. */
    readonly #setPages: Setter<readonly CommandPageEntry[]>;

    /** Create the pages of a command over its search. */
    constructor(search: AutocompleteState, isTouch: Accessor<boolean> = () => false) {
        // start on the root
        const [pages, setPages] = createSignal<readonly CommandPageEntry[]>([], {
            ownedWrite: true,
        });
        this.search = search;
        this.#isTouch = isTouch;
        this.pages = pages;
        this.#setPages = setPages;
    }

    /** Report whether no option is highlighted yet: under a finger, until a search has words. */
    isIdle(): boolean {
        return this.#isTouch() && this.search.value() === "";
    }

    /** Read the name of the page shown, none on the root. */
    page(): string | undefined {
        return this.pages().at(-1)?.name;
    }

    /** Open a page over the shown one, with an empty search. */
    push(page: CommandPageEntry): void {
        this.#setPages((pages) => [...pages, page]);
        this.search.type("");
    }

    /** Go back to the page under the shown one, with an empty search. */
    pop(): void {
        this.#setPages((pages) => pages.slice(0, -1));
        this.search.type("");
    }

    /** Start over on the root, with an empty search. */
    restart(): void {
        // leave the pages where there are any, so the root's readers stay
        if (untrack(this.pages).length > 0) {
            this.#setPages([]);
        }
        this.search.type("");
    }

    /** Go back on Backspace in an empty search, reporting whether it went back. */
    back(event: KeyboardEvent): boolean {
        const isBack =
            this.pages().length > 0 && event.key === "Backspace" && this.search.value() === "";
        if (isBack) {
            event.preventDefault();
            this.pop();
        }

        return isBack;
    }
}

/** The command around an element, null outside one. */
const CommandContext = createContext<CommandState | null>(null);

/** The properties of a command: its search, filtering and highlight. */
export interface CommandProperties
    extends
        Omit<JSX.HTMLAttributes<HTMLDivElement>, "class">,
        Omit<AutocompleteProperties, "filter" | keyof AutocompleteValueProperties> {
    /** Whether the command filters its options by the search, or its owner does, as cmdk's. */
    readonly shouldFilter?: boolean;
    /** Report whether an option's value or keywords match the search, as cmdk's. */
    readonly filter?: (value: string, search: string, keywords: readonly string[]) => boolean;
    /** The highlighted option's value, which makes the highlight controlled. */
    readonly value?: string;
    /** The highlighted option's value at first while uncontrolled, the first option by default. */
    readonly defaultValue?: string;
    /** Handle another option being highlighted. */
    readonly onValueChange?: (value: string) => void;
    /** Whether the arrow keys wrap from the last option to the first and back, false by default. */
    readonly loop?: boolean;
    /** The StyleX styles applied after the command's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of an element of a command, the native element's attributes included. */
export type CommandElementProperties<Attributes> = Omit<Attributes, "class"> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** The properties people change in a command dialog's controls and inspector. */
const COMMAND_DIALOG_PROPERTIES = {
    size: field
        .enum({
            default: {
                title: t.context("option")`Default`,
                description: t`A palette's width, for commands with details.`,
            },
            sm: {
                title: t.context("option")`Small`,
                description: t`A plain list's width.`,
            },
        })
        .labeled(t.context("label")`size`)
        .described(t`How wide the dialog grows.`)
        .default("default"),
};

/** The properties of a command dialog besides its declared ones: its dialog and its list. */
export interface CommandDialogAttributes
    extends Omit<DialogProperties, "children">, Omit<CommandProperties, "title"> {
    /** The title assistive technology announces, a generic one by default. */
    readonly title?: string;
    /** The description assistive technology announces, a generic one by default. */
    readonly description?: string;
}

/** The properties of a command group, the native element's attributes included. */
export interface CommandGroupProperties extends CommandElementProperties<
    JSX.HTMLAttributes<HTMLDivElement>
> {
    /** Whether the group shows whatever the search. */
    readonly forceMount?: boolean;
}

/** Read the nearest command, refusing elements outside one. */
export function useCommand(): CommandState {
    const command = useContext(CommandContext);
    if (command === null) {
        throw new TypeError("command parts need a command around them");
    }

    return command;
}

/** Render a searchable list of commands. */
export function Command(properties: CommandProperties): JSX.Element {
    // steer one list box of options from the search, with the pages over it
    const autocomplete = new AutocompleteState({
        get filter() {
            return properties.shouldFilter === false ? null : properties.filter;
        },
    });
    const command = new CommandState(autocomplete, createMediaQuery(TOUCH));
    const isOpen = useContext(OpenContext);
    createEffect(isOpen, (isShown, wasShown) => {
        // start over each time the overlay around opens again
        if (isShown && wasShown === false) {
            untrack(() => command.restart());
        }
    });
    const placement = useContext(CommandHostContext);
    const isDialog = placement !== "inline";
    const pageWindow = usePageWindow();
    const list = new ListBoxState({
        autocomplete,
        get activeValue() {
            return properties.value;
        },
        get defaultActiveValue() {
            return properties.defaultValue;
        },
        onActiveChange: (value) => properties.onValueChange?.(value),
        get isLooping() {
            return properties.loop === true;
        },
    });
    const rest = omit(
        properties,
        "shouldFilter",
        "filter",
        "value",
        "defaultValue",
        "onValueChange",
        "loop",
    );

    return (
        <CommandContext value={command}>
            <Autocomplete state={autocomplete}>
                <ListBoxContext value={list}>
                    {/* Inline placement for nested commands */}
                    <CommandPlacementContext value={placement}>
                        <CommandHostContext value="inline">
                            {renderElement("div", "command", rest, () => [
                                typography.text.sm,
                                [surface.popover, styles.command],
                                isDialog && dialogStyles.command,
                                isDialog && pageWindow.size() === "compact" && touch,
                                placement === "window" && windowStyles.command,
                            ])}
                        </CommandHostContext>
                    </CommandPlacementContext>
                </ListBoxContext>
            </Autocomplete>
        </CommandContext>
    );
}

/** Render the search of a command. */
export function CommandInput(
    properties: CommandElementProperties<
        Omit<
            JSX.InputHTMLAttributes<HTMLInputElement>,
            "value" | "defaultValue" | "onInput" | "onKeyDown"
        >
    > &
        AutocompleteValueProperties & {
            /** Handle a key before the command goes back or steers. */
            readonly onKeyDown?: (event: KeyboardEvent) => void;
            /** What stands at the field's end, such as a filter's button. */
            readonly children?: JSX.Element;
        },
): JSX.Element {
    // take the search field's attributes from the command's search, going back before steering
    const command = useCommand();
    const isDialog = useContext(CommandPlacementContext) !== "inline";
    const locale = useLocale();
    command.search.follow(properties);
    const search = command.search.input(() => locale().direction);
    const back = {
        onKeyDown: (event: KeyboardEvent) => {
            properties.onKeyDown?.(event);
            if (!event.defaultPrevented && !command.back(event)) {
                search.onKeyDown(event);
            }
        },
    };

    return (
        <div
            data-slot="command-input-wrapper"
            {...style.attrs(styles.search, isDialog && dialogStyles.search)}
        >
            {/* Icon, else the open pages in its place */}
            <Show when={command.pages().length === 0}>
                <span {...style.attrs(styles.icon)}>
                    <Icon icon="search" />
                </span>
            </Show>
            <For each={command.pages()}>
                {(page) => (
                    <span
                        data-slot="command-page-chip"
                        {...style.attrs(styles.page, isDialog && dialogStyles.page)}
                    >
                        {drawIcon(page.icon)}
                        {page.title}
                    </span>
                )}
            </For>

            {/* Text */}
            {renderElement(
                "input",
                "command-input",
                omit(properties, "onKeyDown", "value", "defaultValue", "onValueChange", "children"),
                [state.typed, styles.input, isDialog && dialogStyles.input],
                merge(
                    {
                        "aria-label":
                            untrack(() => properties.placeholder) ??
                            locale().render(t.context("label")`Search`),
                    },
                    mergeProperties(omit(search, "onKeyDown"), back),
                ),
            )}

            {/* End */}
            {properties.children}
            <Show when={isDialog}>
                <CommandClose />
            </Show>
        </div>
    );
}

/** Render a button that closes a command which fills a compact window. */
function CommandClose(): JSX.Element {
    // read what the nearest dialog or window closes with
    const close = useContext(CommandCloseContext);
    const pageWindow = usePageWindow();
    const locale = useLocale();

    return (
        <Show when={close !== null && pageWindow.size() === "compact"}>
            <Button
                isIconOnly
                variant="ghost"
                aria-label={locale().render(t.context("action")`Close`)}
                onClick={(event) => close?.(event)}
                xstyle={styles.close}
            >
                <Icon icon="x" />
            </Button>
        </Show>
    );
}

/** Render the list box of a command's options. */
export function CommandList(
    properties: CommandElementProperties<
        Omit<JSX.HTMLAttributes<HTMLDivElement>, "onKeyDown" | "onFocusOut">
    >,
): JSX.Element {
    const placement = useContext(CommandPlacementContext);

    return (
        <ListBox
            state={useListBox()}
            data-slot="command-list"
            {...properties}
            xstyle={[
                styles.list,
                placement !== "inline" && dialogStyles.list,
                placement === "window" && windowStyles.list,
                properties.xstyle,
            ]}
        />
    );
}

/** Render a message while the search matches no option. */
export function CommandEmpty(properties: ListBoxEmptyProperties): JSX.Element {
    return <ListBoxEmpty data-slot="command-empty" {...properties} />;
}

/** Render the state of options the owner loads, announced as it changes. */
export function CommandLoading(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return <ListBoxLoading data-slot="command-loading" {...properties} />;
}

/** Render a group of options under a heading, hidden while the search matches none of them. */
export function CommandGroup(properties: CommandGroupProperties): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return (
        <ListBoxGroup
            data-slot="command-group"
            {...properties}
            xstyle={[isDialog && dialogStyles.group, properties.xstyle]}
        />
    );
}

/** Render the heading that labels the nearest command group. */
export function CommandGroupLabel(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return (
        <ListBoxGroupLabel
            data-slot="command-group-label"
            {...properties}
            xstyle={[isDialog && dialogStyles.heading, properties.xstyle]}
        />
    );
}

/** Render an option that the search filters and a click or Enter chooses. */
export const CommandItem = defineComponent({
    name: "commandItem",
    properties: ListBoxItem.properties,
    render(
        properties: RenderProperties<ListBoxItemAttributes, typeof ListBoxItem.properties>,
    ): JSX.Element {
        // read the command around the option
        const isDialog = useContext(CommandPlacementContext) !== "inline";
        const command = useCommand();

        return (
            <ListBoxItem
                data-slot="command-item"
                {...properties}
                xstyle={[
                    itemMarker,
                    styles.item,
                    isDialog && dialogStyles.item,
                    command.isIdle() && styles.idle,
                    properties.xstyle,
                ]}
            />
        );
    },
});

/** Render an option's title and description on one baseline. */
export function CommandItemLabel(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "command-item-label", properties, styles.itemLabel);
}

/** Render a row in place of an option the owner still loads, which no key reaches. */
export function CommandItemSkeleton(): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return (
        <div
            data-slot="command-item-skeleton"
            aria-hidden="true"
            {...style.attrs(styles.placeholder, isDialog && dialogStyles.item)}
        >
            <CommandItemIcon>
                <Skeleton xstyle={styles.placeholderIcon} />
            </CommandItemIcon>
            <Skeleton xstyle={styles.placeholderTitle} />
        </div>
    );
}

/** Render an option's title on one line, shortened where its row ends. */
export function CommandItemTitle(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "command-item-title", properties, styles.itemTitle);
}

/** Render an option's icon below the search's. */
export function CommandItemIcon(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "command-item-icon", properties, [iconMarker, styles.icon], {
        "aria-hidden": "true" as const,
    });
}

/** The properties of a command, the list box option's included. */
export type CommandItemProperties = ComponentProperties<typeof CommandItem>;

/** Render a line between groups of options while the search is empty. */
export function CommandSeparator(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return (
        <ListBoxSeparator
            data-slot="command-separator"
            {...properties}
            xstyle={[styles.separator, isDialog && dialogStyles.separator, properties.xstyle]}
        />
    );
}

/** Render the options of one page while it is shown, the root's without a name. */
export function CommandPage(properties: {
    /** The page's name, which `CommandControl.push` opens, the root when absent. */
    readonly name?: string;
    /** The page's options and groups. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const command = useCommand();

    return <Show when={command.page() === properties.name}>{properties.children}</Show>;
}

/** The properties of an option's keyboard shortcut. */
export type CommandShortcutProperties = CommandElementProperties<
    JSX.HTMLAttributes<HTMLSpanElement>
> & {
    /** The key combination in the keybinding syntax, such as `mod+k`, printed for the platform. */
    readonly keys?: string;
};

/** Render the keyboard shortcut of an option at its end, from its keys or its text. */
export function CommandShortcut(properties: CommandShortcutProperties): JSX.Element {
    // draw the keys as the footer's hints do, else the caller's own text
    const rest = omit(properties, "keys", "children");

    return renderElement("span", "command-shortcut", rest, [typography.text.xs, styles.shortcut], {
        get children() {
            return (
                <Show when={properties.keys} fallback={properties.children}>
                    {(keys) => <KbdShortcut keys={keys()} />}
                </Show>
            );
        },
    });
}

/** Render a command in a modal dialog near the viewport's top, titled for assistive technology. */
export const CommandDialog = defineComponent({
    name: "commandDialog",
    properties: COMMAND_DIALOG_PROPERTIES,
    render(
        properties: RenderProperties<CommandDialogAttributes, typeof COMMAND_DIALOG_PROPERTIES>,
    ): JSX.Element {
        const command = omit(
            properties,
            "open",
            "defaultOpen",
            "onOpenChange",
            "modal",
            "size",
            "title",
            "description",
        );

        return (
            <Dialog {...properties}>
                <CommandDialogContent
                    size={properties.size}
                    title={properties.title}
                    description={properties.description}
                >
                    <CommandHostContext value="dialog">
                        <Command {...command} />
                    </CommandHostContext>
                </CommandDialogContent>
            </Dialog>
        );
    },
});

/** Render a command dialog's popup near the viewport's top, titled for assistive technology. */
export function CommandDialogContent(properties: {
    /** How wide it grows. */
    readonly size?: "default" | "sm" | undefined;
    /** The title assistive technology announces, a generic one by default. */
    readonly title?: string | undefined;
    /** The description assistive technology announces, a generic one by default. */
    readonly description?: string | undefined;
    /** Whether its content still loads, which keeps it clear, by default not. */
    readonly isLoading?: boolean | undefined;
    /** Whether the content stays rendered while the dialog is closed, for opening it at once. */
    readonly keepMounted?: boolean;
    /** The command, or a frame showing one. */
    readonly children: JSX.Element;
}): JSX.Element {
    // fill a compact window, but for a dialog the page opened before it loaded
    const locale = useLocale();
    const dialog = useDialog();
    const pageWindow = usePageWindow();
    const isFull = () => pageWindow.size() === "compact" && !dialog.state.isAdopted();

    return (
        <DialogContent
            placement="full"
            keepMounted={properties.keepMounted === true}
            data-slot="command-dialog"
            showCloseButton={false}
            xstyle={[
                styles.dialog,
                transition.fade,
                isFull()
                    ? [styles.full, styles.room(`${String(pageWindow.bottom())}px`)]
                    : [styles.window, properties.size === "sm" && styles.small],
                properties.isLoading === true && styles.clear,
            ]}
        >
            <DialogTitle xstyle={visuallyHiddenStyle()}>
                {properties.title ?? locale().render(t.context("title")`Command palette`)}
            </DialogTitle>
            <DialogDescription xstyle={visuallyHiddenStyle()}>
                {properties.description ?? locale().render(t`Search for a command to run`)}
            </DialogDescription>
            <CommandCloseContext
                value={(event) => dialog.close(new OpenChange("close-press", event))}
            >
                {properties.children}
            </CommandCloseContext>
        </DialogContent>
    );
}

/** Render a command filling a window of its own, as a palette's frame shows it. */
export function CommandWindow(
    properties: CommandProperties & {
        /** Close the window on an unhandled Escape. */
        readonly onClose: () => void;
    },
): JSX.Element {
    // close on an Escape that neither the command nor a layer open in it takes
    const rest = omit(properties, "onClose");
    const close = (event: KeyboardEvent & { readonly currentTarget: Element }) => {
        const layer = event.target instanceof Element ? event.target.closest("[popover]") : null;
        const isInLayer = layer !== null && !layer.contains(event.currentTarget);
        if (event.key === "Escape" && !event.defaultPrevented && !isInLayer) {
            event.preventDefault();
            properties.onClose();
        }
    };

    // focus its own search
    let element: HTMLElement | undefined;
    const focusSearch = () =>
        element?.querySelector<HTMLElement>('[data-slot="command-input"]')?.focus();

    // take the window's focus whenever nothing has it
    const returned = () => {
        const active = document.activeElement;
        if (active === null || active === document.body) {
            focusSearch();
        }
    };
    window.addEventListener("focus", returned);
    onCleanup(() => window.removeEventListener("focus", returned));

    return (
        <CommandHostContext value="window">
            <CommandCloseContext value={() => properties.onClose()}>
                <Command
                    {...rest}
                    ref={(created: HTMLElement) => void (element = created)}
                    onKeyDown={close}
                />
            </CommandCloseContext>
        </CommandHostContext>
    );
}

/** The properties of a command dialog, its dialog's and its list's included. */
export type CommandDialogProperties = ComponentProperties<typeof CommandDialog>;

/** Render a line after an option's title, such as where it lives, which describes the option. */
export function CommandItemDescription(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return (
        <ListBoxItemDescription
            data-slot="command-item-description"
            {...properties}
            xstyle={[typography.text.sm, styles.description, properties.xstyle]}
        />
    );
}

/** Render the details at an option's end, such as its space and its shortcut. */
export function CommandItemMeta(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return (
        <ListBoxItemDescription
            data-slot="command-item-meta"
            {...properties}
            xstyle={[typography.text.sm, styles.meta, properties.xstyle]}
        />
    );
}

/** Render the bar under a command's options that lists the keys of what they do. */
export function CommandFooter(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return renderElement("div", "command-footer", properties, [
        typography.text.xs,
        styles.footer,
        isDialog && dialogStyles.footer,
    ]);
}

/** The properties of a key hint: what the keys do and the keys. */
export type CommandHintProperties = CommandElementProperties<
    JSX.HTMLAttributes<HTMLSpanElement>
> & {
    /** The key combination in the keybinding syntax, such as `mod+enter`. */
    readonly keys: string;
};

/** Render what a key combination does to the highlighted option, such as Open with Enter. */
export function CommandHint(properties: CommandHintProperties): JSX.Element {
    const rest = omit(properties, "keys", "children");

    return renderElement("span", "command-hint", rest, styles.hint, {
        get children() {
            return (
                <>
                    {properties.children}
                    <KbdShortcut keys={properties.keys} />
                </>
            );
        },
    });
}

/** Render a command's options beside the detail of the highlighted one. */
export function CommandBody(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return renderElement("div", "command-body", properties, [
        styles.body,
        isDialog && dialogStyles.body,
    ]);
}

/** The properties of the detail of a command's highlighted option. */
export interface CommandDetailProperties {
    /** Render the detail of the highlighted option's value, none while no option is highlighted. */
    readonly children: (value: string | undefined) => JSX.Element;
    /** The StyleX styles applied after the detail's styles. */
    readonly xstyle?: style.Styles;
}

/** Render the detail of the highlighted option beside the options. */
export function CommandDetail(properties: CommandDetailProperties): JSX.Element {
    const list = useListBox();
    const isDialog = useContext(CommandPlacementContext) !== "inline";

    return (
        <div
            data-slot="command-detail"
            {...style.attrs(styles.detail, isDialog && dialogStyles.detail, properties.xstyle)}
        >
            <AsyncShow when={list.activeValue()} fallback={<Loader />}>
                {(value) => properties.children(value)}
            </AsyncShow>
        </div>
    );
}

/** Render the fields of a detail, label beside value. */
export function CommandDetailMetadata(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLDListElement>>,
): JSX.Element {
    return renderElement("dl", "command-detail-metadata", properties, [
        typography.text.sm,
        styles.fields,
    ]);
}

/** The properties of one field of a detail: its label and its value. */
export type CommandDetailFieldProperties = CommandElementProperties<
    JSX.HTMLAttributes<HTMLElement>
> & {
    /** The field's name. */
    readonly label: string;
};

/** Render one field of a detail: its label, then its value. */
export function CommandDetailField(properties: CommandDetailFieldProperties): JSX.Element {
    const rest = omit(properties, "label");

    return (
        <>
            <dt data-slot="command-detail-label" {...style.attrs(styles.label)}>
                {properties.label}
            </dt>
            {renderElement("dd", "command-detail-value", rest, styles.value)}
        </>
    );
}

/** Render where a command stands at the start of its footer, such as the page shown. */
export function CommandFooterLocation(
    properties: CommandElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "command-footer-location", properties, styles.location);
}
