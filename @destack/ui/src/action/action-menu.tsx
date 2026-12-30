import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import type { IconName } from "@destack/icon";
import {
    type Action,
    ActionInput,
    type ActionInputs,
    toggleFavorite,
    type ValuesOf,
} from "@destack/object";
import {
    type Accessor,
    type ActionRegistry,
    back,
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    For,
    forward,
    getOwner,
    isTextField,
    type JSX,
    Match,
    type MenuEntry,
    type MenuInput,
    type MenuSource,
    NotReadyError,
    onCleanup,
    onSettled,
    PageMenu,
    palette,
    reload,
    runWithOwner,
    Show,
    Switch,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    omit,
} from "@destack/view";
import { copyLink, type Shell, useShell } from "@destack/view/frame";
import { openItem, openMenu, openTab, renameItem } from "./action.ts";
import { Autocomplete, AutocompleteContext, AutocompleteState } from "../autocomplete/index.ts";
import { type CommandCopy, useCommandCopy } from "../copy-button/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { focusableAround } from "../focus/index.ts";
import { Icon } from "../icon/index.ts";
import { LongPress, requestMenu } from "../interaction/index.ts";
import { Loader } from "../loader/index.ts";
import { OpenChange } from "../layer/index.ts";
import { type OverflowEntry, OverflowHiddenContext, OverflowMenuItem } from "../overflow/index.ts";
import type { Point } from "../position/index.ts";
import {
    Menu,
    MenuCheckboxItem,
    MenuEntryKeys,
    MenuChoiceCreate,
    MenuPick,
    MenuContent,
    MenuEmpty,
    type MenuFocus,
    MenuItem,
    MenuMedia,
    MenuSearch,
    MenuSeparator,
    MenuShortcut,
    MenuState,
    MenuSubTrigger,
    useMenu,
} from "../menu/index.ts";
import type { JsonValue } from "@destack/schema";
import { isCalendarType, ValueCalendar, ValueField, ValueInput } from "../value-field/index.ts";

/** The properties of the list of actions on what a menu opened on. */
export interface MenuActionListProperties {
    /** The actions listed beside those of the objects, such as a canvas's on its selection. */
    readonly actions?: readonly Action[] | undefined;
    /** Tell which actions to list, every one by default. */
    readonly filter?: (action: Action) => boolean;
    /** What stands between the search and the actions. */
    readonly children?: JSX.Element;
}

/** Render a search and the actions on what the menu opened on, by group, or why there are none. */
export function MenuActionList(properties: MenuActionListProperties): JSX.Element {
    // read those the rows of the objects allow, a failure where the list renders
    const actions = useActions();
    const hidden = useMenuHidden();
    const state = useMenu();
    const [read, setRead] = createSignal<
        { readonly element: Element | null; readonly actions: () => readonly Action[] } | undefined
    >(undefined, { ownedWrite: true });
    const load = (element: Element | null): void => {
        actions.on(element).then(
            (found) => {
                // list those beside the one that opens this menu, or close it without any
                const above = new Set(untrack(hidden).flatMap((entry) => entry.action() ?? []));
                const others = listedOf([...(properties.actions ?? []), ...found], above).filter(
                    (action) => action !== openMenu && properties.filter?.(action) !== false,
                );
                if (others.length > 0) {
                    setRead({ element, actions: () => others });
                } else if (state.root().isOpen() && state.origin() === element) {
                    state.root().close(true);
                }
            },
            (error: unknown) => {
                const fail = () => {
                    throw error;
                };
                setRead({ element, actions: fail });
            },
        );
    };

    // read them each time the menu opens
    createEffect(
        () => ({ isOpen: state.root().isOpen(), element: state.origin() }),
        ({ isOpen, element }) => {
            if (isOpen) {
                untrack(() => load(element));
            } else {
                setRead(undefined);
            }
        },
    );

    // show the menu once it has them, and the last ones while it leaves
    const listed = createMemo<(() => readonly Action[]) | undefined>((last) => {
        const found = read();
        const isOpen = state.root().isOpen();

        return isOpen ? (found?.element === state.origin() ? found.actions : undefined) : last;
    });
    state.root().state.wait(() => listed() !== undefined);

    // describe them where the menu opened
    const source = new PageMenu(
        actions,
        () => state.origin(),
        () => listed()?.() ?? [],
    );

    return (
        <Show when={listed()} keyed fallback={<Loader />}>
            {/* Mount the list anew for each read, so a retry shows what it finds */}
            <AsyncBoundary
                failure={(caught) => (
                    <BoundaryFailure
                        failure={caught.failure}
                        retry={() => load(untrack(() => state.origin()))}
                    />
                )}
            >
                <MenuEntryList source={source} main={properties.actions}>
                    {properties.children}
                </MenuEntryList>
            </AsyncBoundary>
        </Show>
    );
}

/** The most entries a menu lists whole and without a search, few enough to read at a glance. */
export const SHORT_MENU = 7;

/** Render a search and a source's entries in groups, those of a long menu without keys folded. */
export function MenuEntryList(properties: {
    /** Where the entries list and run. */
    readonly source: MenuSource;
    /** The entries to list whole, the source's by default. */
    readonly entries?: readonly MenuEntry[];
    /** The actions never folded, such as an app's on its own objects. */
    readonly main?: readonly Action[] | undefined;
    /** What stands between the search and the entries. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the menu around the list, and its entries' source once
    const state = useMenu();
    const locale = useLocale();
    const source = untrack(() => properties.source);

    // fold the entries without keys of a menu with a search, unless the person searches them
    const listed = createMemo(() => {
        // list those of the menu itself, with keys, and those that open, set or remove
        const entries = properties.entries ?? source.entries();
        const own = new Set(
            properties.main?.map(({ reference }) => DeclarationReference.key(reference)),
        );
        const isListed = (entry: MenuEntry) =>
            own.has(DeclarationReference.key(entry.action)) || isMain(entry);
        const main = entries.filter((entry) => isListed(entry));
        const isWhole =
            properties.entries !== undefined ||
            state.isSearching() ||
            entries.length <= SHORT_MENU ||
            main.every((entry) => entry.isRemoval);

        return isWhole
            ? { shown: entries, folded: [] }
            : { shown: main, folded: entries.filter((entry) => !isListed(entry)) };
    });

    // group them, each group in its order
    const groups = createMemo(() => {
        const byGroup = Map.groupBy(listed().shown, (entry) => groupOf(entry));

        return MENU_GROUPS.flatMap((name) => {
            // sort those with an order of their own
            const compare = MENU_ORDERS[name];
            const found = byGroup.get(name);
            const entries = compare === undefined ? found : found?.toSorted(compare);

            return entries === undefined ? [] : [{ name, entries }];
        });
    });
    const grouped = (names: readonly MenuGroup[]) => (
        <For each={groups().filter(({ name }) => names.includes(name))} keyed={({ name }) => name}>
            {(group) => (
                <>
                    <Show when={group().name !== groups()[0]?.name}>
                        <MenuSeparator />
                    </Show>
                    <For
                        each={group().entries}
                        keyed={(entry) => DeclarationReference.key(entry.action)}
                    >
                        {(entry) => <MenuEntryItem entry={entry()} source={source} />}
                    </For>
                </>
            )}
        </For>
    );

    return (
        <>
            {/* Search */}
            <Show when={state.search}>
                <MenuSearch
                    aria-label={locale().render(t.context("label")`Search actions`)}
                    placeholder={locale().render(t.context("label")`Search actions`)}
                />
                <MenuSeparator />
            </Show>

            {/* What stands above the actions */}
            {properties.children}

            {/* Actions by group */}
            {grouped(["open", "app", "engine"])}

            {/* The folded ones */}
            <Show when={listed().folded.length > 0}>
                <Autocomplete>
                    <Menu>
                        <MenuSubTrigger>
                            <MenuMedia>
                                <Icon icon="ellipsis" />
                            </MenuMedia>
                            {locale().render(t.context("title")`More`)}
                        </MenuSubTrigger>
                        <MenuContent side="right" align="start">
                            <MenuEntryList source={source} entries={listed().folded} />
                        </MenuContent>
                    </Menu>
                </Autocomplete>
            </Show>

            {/* Properties, then what restores or removes */}
            {grouped(["property", "restore", "remove"])}
            <MenuEmpty />
        </>
    );
}

/** Show the listed actions on an element in a menu the framing shell draws, until it closes. */
function show(
    shell: Shell,
    actions: ActionRegistry,
    listed: readonly Action[],
    element: HTMLElement,
    point: Point,
): void {
    createRoot((dispose) => {
        // describe them at the element
        const source = new PageMenu(
            actions,
            () => element,
            () => listed,
        );

        // mark the target while the menu shows, then focus it again
        element.toggleAttribute("data-menu-open", true);
        const anchor = { x: point.x, y: point.y, width: 0, height: 0 };
        void shell
            .menu(anchor, source)
            .finally(() => {
                element.removeAttribute("data-menu-open");
                if (element.ownerDocument.activeElement === element.ownerDocument.body) {
                    element.focus();
                }
                dispose();
            })
            .catch(reportError);
    });
}

/** Run an entry with a value, or copy its command while Option is held. */
function select(
    actions: ActionRegistry,
    copy: CommandCopy,
    source: MenuSource,
    entry: MenuEntry,
    value: JsonValue | undefined,
): void {
    // copy the command while Option is held
    if (actions.isAlternate()) {
        copy(source.command(entry, value));
    }
    // else run it
    else {
        source.run(entry, value);
    }
}

/** The groups of a menu's entries, in order. */
const MENU_GROUPS = ["open", "app", "engine", "property", "restore", "remove"] as const;

/** A group of a menu's entries. */
type MenuGroup = (typeof MENU_GROUPS)[number];

/** The actions of the first group in a menu, which open an object or star it. */
const OPENING: ReadonlySet<string> = new Set(
    [openItem, openTab, toggleFavorite].map(({ reference }) => DeclarationReference.key(reference)),
);

/** Report whether a long menu lists an entry itself: with keys, or outside the rest. */
function isMain(entry: MenuEntry): boolean {
    return entry.shortcut !== null || groupOf(entry) !== "engine";
}

/** Read the place of the property an entry sets, the first for any other entry. */
function placeOf({ origin }: MenuEntry): number {
    return origin.kind === "property" ? origin.index : 0;
}

/** Compare two entries by the place of the properties they set. */
function comparePlace(one: MenuEntry, other: MenuEntry): number {
    return placeOf(one) - placeOf(other);
}

/** Compare two entries, those that run at once before those that take a choice. */
function compareChoice(one: MenuEntry, other: MenuEntry): number {
    return Number(one.state.kind === "pick") - Number(other.state.kind === "pick");
}

/** How the entries of a group are ordered, as they are listed without one. */
const MENU_ORDERS: Readonly<
    Partial<Record<MenuGroup, (one: MenuEntry, other: MenuEntry) => number>>
> = { property: comparePlace, app: compareChoice };

/** Read the group of an entry in a menu. */
function groupOf(entry: MenuEntry): MenuGroup {
    // open and star first
    if (OPENING.has(DeclarationReference.key(entry.action))) {
        return "open";
    }
    // remove last
    else if (entry.isRemoval) {
        return "remove";
    }
    // bring back before that
    else if (entry.isRestoration) {
        return "restore";
    }
    // sort the others by where they come from
    else {
        return entry.origin.kind;
    }
}

/** The most properties a bar sets itself. */
const BAR_SETTERS = 3;

/** The most actions a bar lists before the removals, as many as fit a phone's width. */
const BAR_ACTIONS = 5;

/** Pick the actions a bar lists, in order: the app's with keys, properties, others, removals. */
export function mainActions(
    entries: readonly MenuEntry[],
    listed: readonly Action[],
): readonly Action[] {
    // take those acting on several objects, in the order of the menu
    const byKey = new Map(
        listed
            .filter(({ inputs }) => inputs.some(({ objects }) => objects?.source === "selected"))
            .map((action) => [DeclarationReference.key(action.reference), action]),
    );
    const bulk = entries.flatMap((entry) => {
        const action = byKey.get(DeclarationReference.key(entry.action));

        return action === undefined ? [] : [{ entry, action }];
    });

    // choose the first main properties in the order of the type, leaving a tag's removal to the menu
    const picks = bulk
        .filter(
            ({ entry, action }) =>
                !entry.isRemoval && entry.state.kind === "pick" && action.child === undefined,
        )
        .map(({ action }) => action);
    const setters = picks
        .flatMap((action) => {
            const place = propertyOf(action);

            return place === undefined ? [] : [{ action, place }];
        })
        .toSorted((one, other) => one.place - other.place)
        .slice(0, BAR_SETTERS)
        .map(({ action }) => action);

    // start with what the app gave keys, unless a property beside it sets the same
    const offered = new Set(setters.map(({ call }) => call?.field));
    const keyed = bulk
        .filter(({ entry }) => !entry.isRemoval && entry.origin.kind === "app" && hasKeys(entry))
        .map(({ action }) => action)
        .filter((action) => !setsOnly(action, offered));

    // add other choices, those with keys first
    const others = bulk
        .filter(({ entry, action }) => {
            const isEntered = entry.state.kind === "enter" && hasKeys(entry);
            const isSetter = action.call?.object.setters().includes(action) === true;

            return (picks.includes(action) || isEntered) && !entry.isRemoval && !isSetter;
        })
        .filter(({ action }) => !keyed.includes(action))
        .toSorted((one, other) => Number(hasKeys(other.entry)) - Number(hasKeys(one.entry)))
        .map(({ action }) => action);

    // bring the objects back
    const restorations = bulk
        .filter(({ entry }) => entry.isRestoration)
        .map(({ action }) => action);

    // remove the objects themselves, deleting last
    const removals = bulk
        .filter(({ entry, action }) => entry.isRemoval && action.call?.target !== undefined)
        .map(({ action }) => action)
        .toSorted(
            (one, other) =>
                Number(one.call?.isDeletion ?? false) - Number(other.call?.isDeletion ?? false),
        );

    // leave room for one other choice
    const main = [...keyed, ...setters].slice(0, BAR_ACTIONS - 1);

    return [...[...main, ...others].slice(0, BAR_ACTIONS), ...restorations, ...removals];
}

/** Report whether an action only sets some fields, such as a task's assignee to oneself. */
function setsOnly({ call }: Action, fields: ReadonlySet<string | undefined>): boolean {
    // read what it writes, whichever values it gives
    const isUpdate = call?.object.method(call.method).kind === "update";
    const written = call?.template.fields ?? [];

    return isUpdate && written.length > 0 && written.every((field) => fields.has(field));
}

/** Report whether an entry has a key combination. */
function hasKeys({ shortcut }: MenuEntry): boolean {
    return shortcut !== null;
}

/** Report whether an action renames an object. */
function isRename(action: Action): boolean {
    const rename = action.call?.object.rename;

    return (
        rename !== undefined &&
        DeclarationReference.key(rename.reference) === DeclarationReference.key(action.reference)
    );
}

/** Find the place of the main property an action sets, absent for none and for personal data. */
function propertyOf(action: Action): number | undefined {
    const type = action.call?.object;
    const place = type?.properties.findIndex(
        (name) =>
            type.isSettable(name) &&
            type.setter(name) === action &&
            type.fields[name]?.isPersonal !== true,
    );

    return place === -1 ? undefined : place;
}

/** List the actions of a menu, without those shown above it and the setters of other fields. */
function listedOf(actions: readonly Action[], above: ReadonlySet<string>): readonly Action[] {
    // find whether the rows write their titles in place
    const isInRow = actions.includes(renameItem);

    // keep the setters of properties and of the title, as every other field has a control of its own
    return actions.filter((action) => {
        // list the setter of the title unless its row writes it
        const { call } = action;
        const isProperty = call?.field === undefined || call.object.properties.includes(call.field);
        const isListed = isRename(action) ? !isInRow : isProperty;

        return !above.has(action.name) && isListed;
    });
}

/** Follow what hides beside the menu, without the buttons of actions it lists. */
function useMenuHidden(): Accessor<readonly OverflowEntry[]> {
    const beside = useContext(OverflowHiddenContext);

    return () =>
        (beside?.() ?? []).filter((entry) => {
            const target = entry.target();

            return target !== undefined && !target.matches("[data-slot=action-button]");
        });
}

/** Render the button whose menu lists every action on what it sits in, such as a page's object. */
export function ActionMenuButton(
    properties: ButtonProperties & Pick<MenuActionListProperties, "actions">,
): JSX.Element {
    const locale = useLocale();

    return (
        <Autocomplete>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            size="sm"
                            isIconOnly
                            variant="ghost"
                            aria-label={locale().render(t.context("label")`More actions`)}
                            data-slot="action-menu-button"
                            {...omit(properties, "actions")}
                        />
                    )}
                >
                    <Icon icon="ellipsis" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <MenuActionList
                        actions={properties.actions}
                        filter={(action) => !isRename(action)}
                    >
                        <ActionMenuHidden />
                    </MenuActionList>
                </DropdownMenuContent>
            </DropdownMenu>
        </Autocomplete>
    );
}

/** Render what does not fit beside an action menu's button, above the actions it lists. */
function ActionMenuHidden(): JSX.Element {
    const hidden = useMenuHidden();

    return (
        <Show when={hidden().length > 0}>
            <For each={hidden()}>{(entry) => <OverflowMenuItem entry={entry} />}</For>
            <MenuSeparator />
        </Show>
    );
}

/** Render one menu for the page: the actions on what a right click, long press or key is on. */
export function ActionMenu(): JSX.Element {
    // open at a point, on the nearest thing around
    const actions = useActions();
    const search = new AutocompleteState({});
    const state = new MenuState(null, {}, search);
    const short = new MenuState(null);
    let content: HTMLElement | undefined;
    const shell = useShell();
    const owner = getOwner();
    const [isPage, setPage] = createSignal(false, { ownedWrite: true });
    const open = (target: Element, point: Point, focus: MenuFocus): boolean => {
        // offer the page's own actions where none acts on what is there, else leave the browser's menu
        const found = actionsAround(actions, target);
        const isEmpty = found !== undefined && found.around === undefined;
        if (isEmpty && found.running.length === 0) {
            return false;
        }

        // open it for the part there that takes the focus, else for what the pointer is on
        const root = target.ownerDocument.documentElement;
        const focusable = focusableAround(target, root);
        const isInside = found?.around === undefined || found.around.contains(focusable);
        const element = isInside
            ? focusable
            : (target.closest<HTMLElement>("*:not(svg, svg *)") ?? root);

        // ask a framing shell to draw it over the window once its rows load, else draw it here
        if (shell !== null) {
            (isEmpty ? Promise.resolve(pageActions(actions, element)) : actions.on(element))
                .then((acting) => {
                    // open none where nothing beside opening this menu acts
                    const listed = listedOf(acting, new Set()).filter(
                        (action) => action !== openMenu,
                    );
                    if (listed.length > 0) {
                        runWithOwner(owner, () => show(shell, actions, listed, element, point));
                    }
                })
                .catch(reportError);
        } else {
            const change = new OpenChange("trigger-press", undefined, {
                element,
                payload: undefined,
            });
            setPage(isEmpty);

            // open the long menu for actions that load
            const isShort = found !== undefined && found.running.length <= SHORT_MENU;
            (isShort ? short : state).open(focus, change, point);
        }

        return true;
    };

    // open it under what the person is on, by the key
    onCleanup(
        actions.handle(openMenu, {
            run: ({ element }) => {
                // take the focused element in it, such as a link
                const focused = document.activeElement;
                const target = element?.contains(focused) === true ? focused : element;
                const bounds = target?.getBoundingClientRect();
                if (target === null || bounds === undefined) {
                    return;
                }

                // open the menu of an area with its own
                const { left, bottom } = bounds;
                if (target.closest("[data-context-menu]") !== null) {
                    requestMenu(target, { clientX: left, clientY: bottom, buttons: 0 });
                }
                // open this one elsewhere
                else {
                    open(target, { x: left, y: bottom }, "first");
                }
            },
        }),
    );

    // mark what it is on while it is open
    createEffect(
        () => [state, short].find((menu) => menu.isOpen())?.origin() ?? null,
        (origin) => {
            origin?.toggleAttribute("data-menu-open", true);

            return () => origin?.removeAttribute("data-menu-open");
        },
    );

    // open it as the pointer asks, unless a menu took it or the browser's serves the person
    const ask = (event: MouseEvent): void => {
        // leave a menu inside, another view's, a field's, and the one that copies selected text
        const { target } = event;
        const isLeft =
            event.defaultPrevented ||
            event.shiftKey ||
            !(target instanceof Element) ||
            !actions.isIn(target) ||
            isTextField(target) ||
            isInSelection(target);
        // leave the keyboard down after a long press, as focusing the search raises it
        const isTouch = event instanceof PointerEvent && event.pointerType === "touch";
        const point = { x: event.clientX, y: event.clientY };
        if (isLeft || !open(target, point, isTouch ? "none" : "first")) {
            return;
        }

        // take it from the browser, waiting for a pointer still down
        event.preventDefault();
        if (event.buttons !== 0) {
            (short.isOpen() ? short : state).release.await(event);
        }
    };

    // open the menu on a long press
    const press = new LongPress(
        {
            pointerType: "touch",
            canStart: ({ target }) =>
                target instanceof Element &&
                actions.isIn(target) &&
                !isTextField(target) &&
                isActedOn(actions, target),
            onLongPress: ({ pressed }) => {
                const { target } = pressed;
                if (target instanceof Element) {
                    requestMenu(target, pressed);
                }
            },
        },
        useEnvironment().clock,
    );
    onSettled(() => {
        // listen on the whole document until the menu goes
        const closing = new AbortController();
        const { signal } = closing;
        const page = content?.ownerDocument;
        page?.addEventListener("contextmenu", ask, { signal });
        page?.documentElement.addEventListener("pointerdown", press.attributes().onPointerDown, {
            signal,
        });

        return () => closing.abort();
    });

    return (
        <>
            {/* Long menu with a search */}
            <AutocompleteContext value={search}>
                <Menu state={state}>
                    <MenuContent ref={(element) => (content = element)} data-slot="action-menu">
                        <MenuActionList />
                    </MenuContent>
                </Menu>
            </AutocompleteContext>

            {/* Short menu */}
            <Menu state={short}>
                <MenuContent data-slot="action-menu">
                    <Show when={isPage()} fallback={<MenuActionList />}>
                        <PageActionList />
                    </Show>
                </MenuContent>
            </Menu>
        </>
    );
}

/** The actions on the page itself, in the order a browser's menu has them. */
const PAGE_ACTIONS: readonly Action[] = [back, forward, reload, copyLink, palette];

/** Read what acts around an element, else the page's own actions, undefined while either loads. */
function actionsAround(
    actions: ActionRegistry,
    element: Element,
): { readonly around: Element | undefined; readonly running: readonly Action[] } | undefined {
    try {
        const around = actions.targetAt(element)?.element;
        const running =
            around === undefined ? pageActions(actions, element) : actions.actionsOn(element);

        return { around, running };
    } catch (error) {
        // tell actions that load from a failure
        if (error instanceof NotReadyError) {
            return undefined;
        }
        throw error;
    }
}

/** Report whether actions act around an element, or load. */
function isActedOn(actions: ActionRegistry, element: Element): boolean {
    const found = actionsAround(actions, element);

    return found === undefined || found.around !== undefined;
}

/** List the page's own actions that run at an element, one on an object where the page shows it. */
function pageActions(actions: ActionRegistry, element: Element | null): readonly Action[] {
    const running = actions.actions(element);
    const shown = actions.actionsOn(element);

    return PAGE_ACTIONS.filter((action) =>
        (action.target === undefined ? running : shown).includes(action),
    );
}

/** Render the page's own actions where the menu opened. */
function PageActionList(): JSX.Element {
    // list those running at the place it opened on
    const actions = useActions();
    const menu = useMenu();
    const source = new PageMenu(
        actions,
        () => menu.origin(),
        () => {
            const element = menu.origin();

            return untrack(() => pageActions(actions, element));
        },
    );

    return <MenuEntryList source={source} />;
}

/** Report whether text a person selected is in an element, whose menu copies it. */
function isInSelection(element: Element): boolean {
    const selection = element.ownerDocument.getSelection();

    return selection !== null && !selection.isCollapsed && selection.containsNode(element, true);
}

/** The properties of a menu's action. */
export interface MenuActionProperties<Inputs extends ActionInputs = ActionInputs> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** The values the item gives, the rest from where it runs. */
    readonly given?: Partial<ValuesOf<Inputs>>;
    /** The icon, the action's by default. */
    readonly icon?: IconName | undefined;
}

/** Render an action as the menu's item with its keys, left out where it cannot run. */
export function MenuAction<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): JSX.Element {
    // list the one action where the menu opened
    const source = usePageSource(properties);
    const entries = createMemo(() =>
        source.entries().map((entry) => ({ ...entry, icon: properties.icon ?? entry.icon })),
    );

    return (
        <Show when={entries()[0]}>
            {(entry) => <MenuEntryItem entry={entry()} source={source} />}
        </Show>
    );
}

/** Render the input of an action as a submenu's items, left out where it cannot run. */
export function MenuActionInput<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): JSX.Element {
    // list the one action where the menu opened
    const source = usePageSource(properties);

    return (
        <Show when={source.entries()[0]}>
            {(entry) => <MenuEntryInput entry={entry()} source={source} />}
        </Show>
    );
}

/** The properties of a menu's entry. */
export interface MenuEntryProperties {
    /** The entry. */
    readonly entry: MenuEntry;
    /** Where the entry lists and runs. */
    readonly source: MenuSource;
}

/** Render an entry as the menu's item: a submenu for its input, else a checkbox or an item. */
export function MenuEntryItem(properties: MenuEntryProperties): JSX.Element {
    // show the title and keys, and run it without a value
    const actions = useActions();
    const copy = useCommandCopy();
    const run = () => select(actions, copy, properties.source, properties.entry, undefined);

    // name a property alone, as the inspector does, but the whole action to a search
    const menu = useMenu();
    const title = () => {
        const { origin, title: action } = properties.entry;

        return origin.kind === "property" && !menu.isSearching() ? origin.label : action;
    };

    // read the state of a checkbox, and whether a submenu asks for the input
    const check = () => {
        const current = properties.entry.state;

        return current.kind === "check" ? current : undefined;
    };
    const isAsked = () => {
        const { kind } = properties.entry.state;

        return kind === "pick" || kind === "enter";
    };

    return (
        <Show
            when={isAsked()}
            fallback={
                <Show
                    when={check() !== undefined}
                    fallback={
                        <MenuItem
                            disabled={!properties.entry.isEnabled}
                            variant={properties.entry.isDestructive ? "destructive" : "default"}
                            onSelect={run}
                        >
                            <MenuEntryIcon icon={properties.entry.icon} />
                            {title()}
                            <MenuEntryKeys keys={properties.entry.shortcut} />
                        </MenuItem>
                    }
                >
                    <MenuCheckboxItem
                        checked={check()?.isOn === true}
                        disabled={!properties.entry.isEnabled}
                        onCheckedChange={run}
                    >
                        <MenuEntryIcon icon={properties.entry.icon} />
                        {title()}
                        <MenuEntryKeys keys={properties.entry.shortcut} />
                    </MenuCheckboxItem>
                </Show>
            }
        >
            {/* Submenu that asks for the input, searched by its own field */}
            <Autocomplete filter={null}>
                <Menu>
                    <MenuSubTrigger disabled={!properties.entry.isEnabled}>
                        <MenuEntryIcon icon={properties.entry.icon} />
                        {title()}
                        <Show when={properties.entry.shortcut}>
                            {(pressed) => <MenuShortcut keys={pressed()} />}
                        </Show>
                    </MenuSubTrigger>
                    <MenuContent side="right" align="start">
                        <MenuEntryInput entry={properties.entry} source={properties.source} />
                    </MenuContent>
                </Menu>
            </Autocomplete>
        </Show>
    );
}

/** Render an entry's icon before its title, in the room the menu reserves for every row. */
function MenuEntryIcon(properties: {
    /** The icon, null for none. */
    readonly icon: IconName | null;
}): JSX.Element {
    return (
        <Show when={properties.icon}>
            {(icon) => (
                <MenuMedia>
                    <Icon icon={icon()} />
                </MenuMedia>
            )}
        </Show>
    );
}

/** Render the input of an entry: a search and its choices, a value in place, else the entry. */
export function MenuEntryInput(properties: MenuEntryProperties): JSX.Element {
    // follow the input while the menu is open, its choices by the menu's search
    const menu = useMenu();
    const locale = useLocale();
    const search = useContext(AutocompleteContext);
    const followed = properties.source.follow(
        untrack(() => properties.entry),
        () => (menu.root().isOpen() ? (search?.value() ?? "") : null),
    );
    const actions = useActions();
    const copy = useCommandCopy();
    const run = (value: JsonValue | undefined) =>
        select(actions, copy, properties.source, properties.entry, value);
    const preview = (value: JsonValue | undefined) =>
        properties.source.preview(properties.entry, value);

    // read the input a pick or an enter asks for
    const picked = () => {
        const current = properties.entry.state;

        return current.kind === "pick" ? current : undefined;
    };
    const choices = (pick: Accessor<NonNullable<ReturnType<typeof picked>>>) => (
        <MenuPick
            title={ActionInput.from(pick().input).title(locale())}
            input={followed}
            isRepeated={pick().isRepeated}
            run={run}
            preview={preview}
        />
    );
    const entered = createMemo(() => {
        const current = properties.entry.state;

        return current.kind === "enter" ? ActionInput.from(current.input) : undefined;
    });

    return (
        <Switch
            fallback={
                // run without a value, so the action asks for the input itself
                <MenuItem onSelect={() => run(undefined)}>{properties.entry.title}</MenuItem>
            }
        >
            <Match when={picked()}>
                {(pick) => (
                    <Show when={pick().creation} fallback={choices(pick)}>
                        {(creation) => (
                            <MenuChoiceCreate
                                title={creation()}
                                onCreate={(title) =>
                                    properties.source.create(properties.entry, title)
                                }
                            >
                                {choices(pick)}
                            </MenuChoiceCreate>
                        )}
                    </Show>
                )}
            </Match>
            <Match when={entered()}>
                {(input) => <MenuValue input={input()} followed={followed} run={run} />}
            </Match>
        </Switch>
    );
}

/** Render an entry's input in a submenu: a day or an instant on a calendar, else a field. */
export function MenuValue(properties: {
    /** The input. */
    readonly input: ActionInput;
    /** The input as the submenu follows it. */
    readonly followed: MenuInput;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // start from the value every target shares
    const menu = useMenu();
    const locale = useLocale();
    const input = untrack(() => properties.input);
    const shared = () => {
        const [first, ...others] = properties.followed.values();

        return others.length === 0 ? first : undefined;
    };

    // edit a draft of the value in the input of its kind
    const [draft, setDraft] = createSignal<JsonValue | undefined>(undefined, {
        ownedWrite: true,
    });
    const value = () => draft() ?? shared();

    // run the action with the value, then close every menu
    const take = (next: JsonValue) => {
        properties.run(next);
        menu.root().close(true, new OpenChange("item-press"));
    };

    // run the value on Enter
    const enter = (event: KeyboardEvent) => {
        const next = value();
        if (event.key === "Enter" && next !== undefined) {
            event.preventDefault();
            take(next);
        }
    };

    // run a picked value, or clear it as null
    const pick = (next: JsonValue | undefined) => take(next ?? null);

    return (
        <Show
            when={isCalendarType(input.type) ? input.type : undefined}
            fallback={
                <div onKeyDown={enter}>
                    <ValueField<JsonValue | undefined>
                        value={value()}
                        mixed={false}
                        onValueChange={(next) => setDraft(next)}
                        aria-label={input.title(locale())}
                    >
                        {(typed) => <ValueInput {...typed} type={input.type} />}
                    </ValueField>
                </div>
            }
        >
            {(type) => (
                <ValueCalendar
                    type={type()}
                    aria-label={input.title(locale())}
                    value={value()}
                    onValueChange={(next) => setDraft(next)}
                    onPick={pick}
                />
            )}
        </Show>
    );
}

/** Make the source of one action where the menu opened. */
function usePageSource<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): PageMenu {
    // follow the action with the values the menu opened with
    const menu = useMenu();
    const given = untrack(() => properties.given);

    return new PageMenu(
        useActions(),
        () => menu.origin(),
        () => [properties.action],
        given,
    );
}
