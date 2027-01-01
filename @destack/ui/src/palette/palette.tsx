import type { PaletteUse } from "@destack/view/setting";
import { Search } from "@destack/db";
import { type Action, Place } from "@destack/object";
import { SEARCH_LIMIT } from "@destack/object/client";
import { DeclarationReference } from "@destack/package/declare";
import { isSameList, present } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { transition } from "@destack/theme/motion";
import { color, radius, shadow, space, stroke, swatch, width } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type ActionRegistry,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Loading,
    onSettled,
    PageMenu,
    palette,
    place,
    placeAt,
    Show,
    submit,
    untrack,
    useContext,
    useActions,
    useEnvironment,
    useLocale,
    useObjects,
} from "@destack/view";
import type { ObjectReference } from "@destack/sync";
import { SkeletonText } from "../skeleton/index.ts";
import {
    Command,
    CommandBody,
    CommandDetail,
    CommandDialog,
    CommandEmpty,
    CommandFooter,
    CommandFooterLocation,
    CommandGroup,
    CommandHint,
    CommandInput,
    CommandItem,
    CommandItemSkeleton,
    CommandItemDescription,
    CommandItemLabel,
    CommandItemTitle,
    CommandItemMeta,
    CommandList,
    CommandShortcut,
    useCommand,
    CommandGroupLabel,
    CommandItemIcon,
    drawIcon,
} from "../command/index.ts";
import { useObjectDrag, useObjectDraggable } from "../drag/index.ts";
import { ObjectTitle } from "../avatar/index.ts";
import { Highlight, SearchContext } from "../highlight/index.ts";
import { DisclosureCaret } from "../disclosure/index.ts";
import { Accessory } from "../accessory/index.ts";
import { ObjectItemFields } from "../object-item/index.ts";
import { Excerpt } from "../excerpt/index.ts";
import { OpenContext } from "../layer/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import { Loader } from "../loader/index.ts";
import { LoadMore } from "../load-more/index.ts";
import { useListBox } from "../list-box/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import {
    type PaletteItem,
    PaletteState,
    type PalettePage,
    type PaletteResult,
    type PaletteResults,
} from "./state.ts";

/** The styles of a palette's actions panel and its entries' marks. */
const styles = style.create({
    panel: {
        // stay inside the palette however many actions there are, the list scrolling
        position: "absolute",
        display: "flex",
        maxHeight: `calc(100% - ${space[8]} - 2 * ${space[2]})`,
        insetBlockEnd: `calc(${space[8]} + ${space[2]})`,
        insetInlineEnd: space[3],
        zIndex: 1,
        width: width.popover,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        boxShadow: shadow.overlay,
        overflow: "hidden",
    },
    destructive: {
        color: swatch.destructiveText,
    },
    // leave the panel in the palette's layout
    place: {
        display: "contents",
    },
    // show one field, clear of the title and the time
    fields: {
        display: "flex",
        flexGrow: 1,
        // give way before the title does
        flexShrink: 1000,
        flexWrap: "wrap",
        justifyContent: "flex-end",
        marginInline: space[2],
        height: "1lh",
        minWidth: 0,
        overflow: "hidden",
        color: color.mutedForeground,
    },
    drill: {
        color: color.mutedForeground,
    },
    tabs: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingInline: space[3],
        paddingBlock: space[2],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    // leave the key out under a finger
    tabKey: {
        display: { default: null, [media.pointerCoarse]: "none" },
    },
    tabEnd: {
        marginInlineStart: "auto",
    },
    // scroll the tabs that do not fit
    tabList: {
        minWidth: 0,
        overflowX: "auto",
        scrollbarWidth: "none",
    },
});

/** The most tabs with a key of their own: the digits from 1 to 9. */
const TAB_KEYS = 9;

/** How many entries a palette lists. */
const RESULTS = t.context(
    "label",
)`${plural(argument("count"), { one: "# result", other: "# results" })}`;

/** The results of a palette that lists only the first of them. */
const MORE_RESULTS = t.context("label")`${argument("count")}+ results`;

/** The results of a palette that never opened. */
const NONE: PaletteResults = { recent: [], groups: [] };

/** The properties of a command palette. */
export interface CommandPaletteProperties {
    /** The entries' uses, which rank them, the most frecent first. */
    readonly uses: readonly PaletteUse[];
    /** Handle a use of an entry, with the uses to keep. */
    readonly onUsesChange: (uses: readonly PaletteUse[]) => void;
    /** The root page: its groups of entries. */
    readonly root: PalettePage;
    /** Whether it is open. */
    readonly open: boolean;
    /** Handle it opening or closing. */
    readonly onOpenChange: (open: boolean) => void;
    /** The typed text, which an owner that searches itself controls. */
    readonly search?: string;
    /** Handle a person typing, as an owner that searches itself does. */
    readonly onSearchChange?: (text: string) => void;
}

/** Render a command palette its caller opens: search, pages, recents, details and actions. */
export function CommandPalette(properties: CommandPaletteProperties): JSX.Element {
    return (
        <CommandDialog
            open={properties.open}
            onOpenChange={(open) => properties.onOpenChange(open)}
            shouldFilter={false}
            loop
        >
            <Palette
                uses={properties.uses}
                onUsesChange={(uses) => properties.onUsesChange(uses)}
                root={properties.root}
                close={() => properties.onOpenChange(false)}
                search={properties.search}
                onSearchChange={(text) => properties.onSearchChange?.(text)}
            >
                <PaletteField />
                <PaletteList />
                <CommandFooter>
                    <PaletteStatus />
                    <PaletteHints />
                </CommandFooter>
                <PaletteActions />
            </Palette>
        </CommandDialog>
    );
}

/** The state a palette's parts share. */
interface PaletteContent {
    /** The palette's pages, ranking and actions panel. */
    readonly state: PaletteState;
    /** The ranked entries of the shown page. */
    readonly results: Accessor<PaletteResults>;
    /** Every listed entry, the recent first. */
    readonly entries: Accessor<readonly PaletteItem[]>;
    /** The entry the person highlighted, none before. */
    readonly highlighted: Accessor<PaletteItem | undefined>;
    /** The typed text, which an owner that searches itself controls. */
    readonly search: Accessor<string | undefined>;
    /** Handle a person typing. */
    readonly onSearchChange: (text: string) => void;
    /** Handle a key in the search field. */
    readonly keys: (event: KeyboardEvent) => void;
    /** Keep the search field. */
    readonly field: (element: HTMLInputElement) => void;
    /** Return the focus to the search field. */
    readonly focus: () => void;
}

/** The palette its parts render, null outside one. */
const PaletteContext = createContext<PaletteContent | null>(null);

/** Read the palette the part renders in, failing outside one. */
function usePaletteContent(): PaletteContent {
    return present(useContext(PaletteContext), "the palette around the part");
}

/** The properties of a palette. */
export interface PaletteProperties {
    /** The entries' uses. */
    readonly uses: readonly PaletteUse[];
    /** Handle a use of an entry. */
    readonly onUsesChange: (uses: readonly PaletteUse[]) => void;
    /** The root page, the chosen one of several. */
    readonly root: PalettePage;
    /** The root pages a person switches between, the root alone by default. */
    readonly tabs?: readonly PalettePage[];
    /** Handle a person switching to another root page. */
    readonly onTabChange?: (id: string) => void;
    /** Handle a page opening over the root, or the root showing again, without an id. */
    readonly onPageChange?: (id: string | undefined) => void;
    /** Close the palette. */
    readonly close: () => void;
    /** The typed text, which an owner that searches itself controls. */
    readonly search?: string | undefined;
    /** Handle a person typing. */
    readonly onSearchChange?: (text: string) => void;
    /** The palette's parts, laid out by the caller. */
    readonly children: JSX.Element;
}

/** Render a palette's parts with their shared state. */
export function Palette(properties: PaletteProperties): JSX.Element {
    // fill the command's search and pages with the palette's entries
    useObjectDrag();
    const actions = useActions();
    const command = useCommand();
    const list = useListBox();
    let field: HTMLInputElement | undefined;
    const state = new PaletteState({
        command,
        root: () => properties.root,
        tabs: () => properties.tabs ?? [properties.root],
        onTabChange: (id) => properties.onTabChange?.(id),
        uses: () => properties.uses,
        onUsesChange: (uses) => properties.onUsesChange(uses),
        close: properties.close,
    });

    // read which page opened or closed
    createEffect(
        () => command.page(),
        (id) => properties.onPageChange?.(id),
    );

    // rank the entries once there are any
    const isOpen = useContext(OpenContext);
    const results = createMemo<PaletteResults>((last) =>
        isOpen() && !state.isOpening() ? state.results() : (last ?? NONE),
    );
    const entries = createMemo(
        () => [...results().recent, ...results().groups.flatMap((result) => result.items)],
        { equals: isSameList },
    );
    const highlighted = createMemo((): PaletteItem | undefined => {
        const value = list.activeValue();

        return entries().find((item) => item.id === value);
    });

    // switch tabs on Tab, on their digits, and back to the first on Backspace in an empty search
    const switchTab = (event: KeyboardEvent): boolean => {
        // find the tab the keys ask for
        const keyboard = actions.keyboard();
        const tabs = state.tabs();
        const first = tabs[0];
        const digit = tabs
            .slice(0, TAB_KEYS)
            .find((_page, index) => keyboard.matches(tabKeys(index), event));
        if (!state.isSwitching()) {
            return false;
        } else if (event.key === "Tab") {
            state.step(event.shiftKey ? -1 : 1);
        } else if (digit !== undefined) {
            state.select(digit.id);
        } else if (
            event.key === "Backspace" &&
            command.search.value() === "" &&
            first !== undefined &&
            first.id !== state.tab()
        ) {
            state.select(first.id);
        } else {
            return false;
        }

        // end the key here
        event.preventDefault();

        return true;
    };

    // handle the palette's keys
    const keys = (event: KeyboardEvent) => {
        // read the highlighted entry, its second action and the action whose keys were pressed
        const item = highlighted();
        const keyboard = actions.keyboard();
        const second = item?.actions[1];
        const shortcut = item?.actions.find(
            (action) => action.shortcut !== undefined && keyboard.matches(action.shortcut, event),
        );

        // close the actions, or clear the search
        if (state.acting() !== undefined && event.key === "Escape") {
            event.preventDefault();
            state.act(undefined);
        } else if (event.key === "Escape" && properties.search !== "") {
            event.preventDefault();
            properties.onSearchChange?.("");
        }
        // switch tabs
        else if (switchTab(event) || item === undefined) {
            return;
        }
        // open or run the entry's actions
        else if (isPressed(actions, palette, event)) {
            event.preventDefault();
            state.act(state.acting() === undefined && hasPanel(item) ? item : undefined);
        } else if (second !== undefined && isPressed(actions, submit, event)) {
            event.preventDefault();
            state.run(item, second).catch(reportError);
        } else if (shortcut !== undefined) {
            event.preventDefault();
            state.run(item, shortcut).catch(reportError);
        }
    };

    return (
        <PaletteContext
            value={{
                state,
                results,
                entries,
                highlighted,
                search: () => properties.search,
                onSearchChange: (text) => properties.onSearchChange?.(text),
                keys,
                field: (element) => void (field = element),
                focus: () => field?.focus(),
            }}
        >
            {properties.children}
        </PaletteContext>
    );
}

/** Render a palette's search field with its open pages as chips. */
export function PaletteField(properties: {
    /** What stands at the field's end, such as a filter's button. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const content = usePaletteContent();
    const locale = useLocale();

    return (
        <CommandInput
            ref={content.field}
            placeholder={
                content.state.page().placeholder ?? locale().render(t`Search or run a command`)
            }
            value={content.search()}
            onValueChange={content.onSearchChange}
            onKeyDown={content.keys}
        >
            {properties.children}
        </CommandInput>
    );
}

/** Open a palette on a page, such as an app's own search. */
export function PaletteScope(properties: {
    /** The page. */
    readonly page: PalettePage;
}): JSX.Element {
    const content = usePaletteContent();
    onSettled(() => content.state.open(untrack(() => properties.page)));

    return undefined;
}

/** Render the root pages a person switches between, with what stands at the row's end. */
export function PaletteTabs(properties: {
    /** What stands at the row's end, such as a filter's button. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const content = usePaletteContent();
    const actions = useActions();

    return (
        <Show when={content.state.isSwitching()}>
            <div data-slot="palette-tabs" {...style.attrs(styles.tabs)}>
                <ToggleGroup
                    size="sm"
                    disallowEmptySelection
                    xstyle={styles.tabList}
                    value={content.state.tab()}
                    onValueChange={(id: string) => {
                        content.state.select(id);
                        content.focus();
                    }}
                >
                    <For each={content.state.tabs()} keyed={(page) => page.id}>
                        {(page, index) => (
                            <ToggleGroupItem
                                value={untrack(() => page().id)}
                                aria-keyshortcuts={
                                    index() < TAB_KEYS
                                        ? actions.keyboard().aria(tabKeys(index()))
                                        : undefined
                                }
                            >
                                {drawIcon(page().icon)}
                                {page().title}
                            </ToggleGroupItem>
                        )}
                    </For>
                </ToggleGroup>
                <KbdShortcut keys="tab" xstyle={styles.tabKey} />
                <div {...style.attrs(styles.tabEnd)}>{properties.children}</div>
            </div>
        </Show>
    );
}

/** Render a palette's recent entries and groups, and the highlighted entry's detail. */
export function PaletteList(): JSX.Element {
    // read the entries and the typed search
    const content = usePaletteContent();
    const locale = useLocale();
    const around = present(useContext(SearchContext), "the search of the palette");

    return (
        <CommandBody>
            <CommandList xstyle={transition.arrival}>
                <Show
                    when={!content.state.isOpening()}
                    fallback={
                        <Show when={content.entries().length === 0}>
                            <Loader />
                        </Show>
                    }
                >
                    <CommandEmpty status={content.state.status()}>
                        {locale().render(t.context("title")`No results`)}
                    </CommandEmpty>
                </Show>
                <Show when={content.results().recent.length > 0}>
                    <CommandGroup>
                        <CommandGroupLabel>
                            {locale().render(t.context("title")`Recent`)}
                        </CommandGroupLabel>
                        <For each={content.results().recent} keyed={(item) => item.id}>
                            {(item) => <PaletteEntry item={item()} state={content.state} />}
                        </For>
                    </CommandGroup>
                </Show>
                <For each={content.results().groups} keyed={({ group }) => group.id}>
                    {(result) => {
                        // read the group's own search, else the typed one
                        const search = createMemo(() => searchOf(result()) ?? around());

                        return (
                            <CommandGroup forceMount>
                                <CommandGroupLabel>{result().group.title}</CommandGroupLabel>
                                <SearchContext value={search}>
                                    <For each={result().items} keyed={(item) => item.id}>
                                        {(item) => (
                                            <PaletteEntry item={item()} state={content.state} />
                                        )}
                                    </For>
                                </SearchContext>

                                {/* Entries on their way */}
                                <Show when={result().items.length === 0}>
                                    <CommandItemSkeleton />
                                </Show>

                                {/* More entries */}
                                <Show when={result().group.more}>
                                    {(more) => <LoadMore query={more()} />}
                                </Show>
                            </CommandGroup>
                        );
                    }}
                </For>
            </CommandList>
            <Show when={content.entries().some((item) => item.detail !== undefined)}>
                <CommandDetail xstyle={transition.arrival}>
                    {(value) =>
                        content
                            .entries()
                            .find((item) => item.id === value)
                            ?.detail?.()
                    }
                </CommandDetail>
            </Show>
        </CommandBody>
    );
}

/** Render how many results a palette lists, or what its caller says instead. */
export function PaletteStatus(properties: {
    /** What to say instead of the count. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // count what the groups of a search found
    const content = usePaletteContent();
    const locale = useLocale();
    const found = () => content.results().groups.filter(({ group }) => group.text !== undefined);
    const count = () =>
        found().reduce((sum, { group, items }) => sum + (group.count?.() ?? items.length), 0);

    // add a plus where a group has more
    const message = () =>
        count() >= SEARCH_LIMIT || found().some(({ group }) => group.more?.hasNext() === true)
            ? MORE_RESULTS
            : RESULTS;

    return (
        <CommandFooterLocation>
            {properties.children ?? (
                <Show when={count() > 0}>{locale().render(message(), { count: count() })}</Show>
            )}
        </CommandFooterLocation>
    );
}

/** Render the highlighted entry's keys and the close key. */
export function PaletteHints(): JSX.Element {
    const content = usePaletteContent();
    const locale = useLocale();

    return (
        <>
            <Show when={content.highlighted()}>
                {(item) => (
                    <>
                        <Show when={item().actions[0]}>
                            {(action) => <CommandHint keys="enter">{action().title}</CommandHint>}
                        </Show>
                        <Show when={item().actions[1]}>
                            {(action) => (
                                <PaletteHint action={submit}>{action().title}</PaletteHint>
                            )}
                        </Show>
                        <Show when={item().actions.length === 0 && item().page !== undefined}>
                            <CommandHint keys="enter">
                                {locale().render(t.context("action")`Show`)}
                            </CommandHint>
                        </Show>
                        <Show when={hasPanel(item())}>
                            <PaletteHint action={palette}>
                                {locale().render(t.context("title")`Actions`)}
                            </PaletteHint>
                        </Show>
                    </>
                )}
            </Show>
            <CommandHint keys="escape">{locale().render(t.context("action")`Close`)}</CommandHint>
        </>
    );
}

/** Render what an action's keys do in the palette, as the person set them. */
function PaletteHint(properties: {
    /** The action whose keys it shows. */
    readonly action: Action;
    /** What the keys do. */
    readonly children: JSX.Element;
}): JSX.Element {
    const actions = useActions();

    return (
        <Show when={actions.shortcut(properties.action)}>
            {(keys) => <CommandHint keys={keys()}>{properties.children}</CommandHint>}
        </Show>
    );
}

/** Report whether a key press is an action's, as the person set it. */
function isPressed(actions: ActionRegistry, action: Action, event: KeyboardEvent): boolean {
    const keys = actions.shortcut(action);

    return keys !== undefined && actions.keyboard().matches(keys, event);
}

/** Render the open entry's actions panel. */
export function PaletteActions(): JSX.Element {
    // act on the highlighted object from a place that outlives the panel, as actions ask in dialogs
    const content = usePaletteContent();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const placed = place(() => {
        const object = content.highlighted()?.object;

        return object === undefined ? new Place() : Place.current(object);
    });

    return (
        <div ref={[placed, setElement]} {...style.attrs(styles.place)}>
            <Show when={content.state.acting()}>
                {(item) => (
                    <ActionsPanel
                        item={item()}
                        state={content.state}
                        element={element() ?? null}
                        onClose={() => {
                            content.state.act(undefined);
                            content.focus();
                        }}
                    />
                )}
            </Show>
        </div>
    );
}

/** Render an entry: its icon, title, subtitle, accessory and whether it opens a page. */
function PaletteEntry(properties: {
    /** The entry. */
    readonly item: PaletteItem;
    /** The palette, which runs it. */
    readonly state: PaletteState;
}): JSX.Element {
    // let a mouse drag the entry's object
    const value = untrack(() => properties.item.id);
    const draggable = useObjectDraggable();
    const { clock } = useEnvironment();

    return (
        <CommandItem
            value={value}
            ref={placeAt(() =>
                properties.item.object === undefined
                    ? new Place()
                    : Place.current(properties.item.object),
            )}
            draggable={properties.item.object === undefined ? undefined : draggable.draggable}
            onDragStart={() => {
                // uncover the page once the browser drags the entry
                clock.setTimeout(() => properties.state.close(), 0);
            }}
            onSelect={() => {
                // open the entry's page when it has no action, else run its first action
                const { item } = properties;
                if (item.actions.length === 0) {
                    properties.state.drill(item);
                } else {
                    properties.state.run(item).catch(reportError);
                }
            }}
        >
            <CommandItemIcon>{drawIcon(properties.item.icon)}</CommandItemIcon>
            <CommandItemLabel>
                <CommandItemTitle>
                    <Highlight text={properties.item.title} />
                </CommandItemTitle>
                <Show when={properties.item.subtitle}>
                    {(subtitle) => (
                        <CommandItemDescription>
                            <Highlight text={subtitle()} />
                        </CommandItemDescription>
                    )}
                </Show>

                {/* Excerpt, else parent */}
                <Show
                    when={properties.item.excerpt}
                    fallback={
                        <Show when={properties.item.parent}>
                            {(parent) => (
                                <CommandItemDescription>
                                    <ObjectTitle reference={parent()} />
                                </CommandItemDescription>
                            )}
                        </Show>
                    }
                >
                    {(excerpt) => (
                        <CommandItemDescription>
                            <Excerpt spans={excerpt()} />
                        </CommandItemDescription>
                    )}
                </Show>
            </CommandItemLabel>
            <Show when={properties.item.object !== undefined}>
                <PaletteFields item={properties.item} />
            </Show>
            <CommandItemMeta>
                <For each={properties.item.accessories ?? []} keyed={false}>
                    {(accessory) => <Accessory accessory={accessory()} />}
                </For>
                <Show when={properties.item.shortcut}>
                    {(keys) => <CommandShortcut keys={keys()} />}
                </Show>
                <Show when={properties.item.page !== undefined}>
                    <DisclosureCaret xstyle={styles.drill} />
                </Show>
            </CommandItemMeta>
        </CommandItem>
    );
}

/** Render the first fields of an entry's object. */
function PaletteFields(properties: { readonly item: PaletteItem }): JSX.Element {
    const references = (): readonly ObjectReference[] =>
        properties.item.object === undefined ? [] : [properties.item.object];
    const found = useObjects(references);

    return (
        <span {...style.attrs(styles.fields)}>
            <Loading fallback={null}>
                <Show when={found()[0]}>
                    {(object) => (
                        <ObjectItemFields object={object().type} row={object().row} limit={1} />
                    )}
                </Show>
            </Loading>
        </span>
    );
}

/** Render an entry's actions in a panel over the palette's corner. */
function ActionsPanel(properties: {
    /** The entry whose actions the panel lists. */
    readonly item: PaletteItem;
    /** The palette, which runs them. */
    readonly state: PaletteState;
    /** The element placed on the entry's object. */
    readonly element: Element | null;
    /** Close the panel and return to the palette's search. */
    readonly onClose: () => void;
}): JSX.Element {
    // take the focus into the panel's search once it shows
    const locale = useLocale();
    const actions = useActions();
    let search: HTMLInputElement | undefined;
    onSettled(() => search?.focus());

    return (
        <div data-slot="palette-actions" {...style.attrs(styles.panel)}>
            <Command aria-label={locale().render(t.context("title")`Actions`)} loop>
                <CommandInput
                    ref={(element) => (search = element)}
                    placeholder={locale().render(t.context("label")`Search actions`)}
                    onKeyDown={(event) => {
                        // close the panel on Escape or the palette's keys, leaving the palette open
                        const isClosing = isPressed(actions, palette, event);
                        if (event.key === "Escape" || isClosing) {
                            event.preventDefault();
                            properties.onClose();
                        }
                    }}
                />
                <CommandList>
                    <CommandEmpty status="complete">
                        {locale().render(t.context("title")`No results`)}
                    </CommandEmpty>
                    <CommandGroup>
                        <CommandGroupLabel>{properties.item.title}</CommandGroupLabel>
                        <For each={properties.item.actions}>
                            {(action) => (
                                <CommandItem
                                    value={action.id}
                                    keywords={[action.title]}
                                    xstyle={action.isDestructive === true && styles.destructive}
                                    onSelect={() =>
                                        void properties.state.run(properties.item, action)
                                    }
                                >
                                    <CommandItemIcon>{drawIcon(action.icon)}</CommandItemIcon>
                                    {action.title}
                                    <Show when={action.shortcut}>
                                        {(keys) => <CommandShortcut keys={keys()} />}
                                    </Show>
                                </CommandItem>
                            )}
                        </For>
                    </CommandGroup>

                    {/* The object's own */}
                    <Show when={properties.item.object}>
                        <Loading fallback={<SkeletonText lines={2} />}>
                            <ObjectActions
                                item={properties.item}
                                state={properties.state}
                                element={properties.element}
                            />
                        </Loading>
                    </Show>
                </CommandList>
            </Command>
        </div>
    );
}

/** Render the actions on an entry's object as its rows allow, as its menu lists them. */
function ObjectActions(properties: {
    /** The entry. */
    readonly item: PaletteItem;
    /** The palette, which runs them. */
    readonly state: PaletteState;
    /** The element placed on the object. */
    readonly element: Element | null;
}): JSX.Element {
    // read what the object's row allows, described as its menu does
    const actions = useActions();
    const listed = createMemo(async () => await actions.on(properties.element));
    const source = new PageMenu(actions, () => properties.element, listed);
    const entries = createMemo(() => source.entries().filter(({ isEnabled }) => isEnabled));

    return (
        <CommandGroup>
            <For each={entries()} keyed={(entry) => DeclarationReference.key(entry.action)}>
                {(entry) => {
                    const key = untrack(() => DeclarationReference.key(entry().action));

                    return (
                        <CommandItem
                            value={key}
                            keywords={[entry().title]}
                            xstyle={entry().isDestructive && styles.destructive}
                            onSelect={() =>
                                void properties.state.run(properties.item, {
                                    id: key,
                                    title: entry().title,
                                    isStayingOpen: true,
                                    run: () => source.run(entry(), undefined),
                                })
                            }
                        >
                            <CommandItemIcon>{drawIcon(entry().icon ?? undefined)}</CommandItemIcon>
                            {entry().title}
                            <Show when={entry().shortcut}>
                                {(keys) => <CommandShortcut keys={keys()} />}
                            </Show>
                        </CommandItem>
                    );
                }}
            </For>
        </CommandGroup>
    );
}

/** Read the search that a group's entries answer, the typed one when absent. */
function searchOf({ group }: PaletteResult): Search | undefined {
    const text = group.text?.();

    return text === undefined ? undefined : Search.of(text);
}

/** Read the keys that switch to a tab by its place. */
function tabKeys(index: number): string {
    return `mod+${String(index + 1)}`;
}

/** Report whether an entry's panel offers more than its first action. */
function hasPanel(item: PaletteItem): boolean {
    return item.actions.length > 1 || item.object !== undefined;
}
