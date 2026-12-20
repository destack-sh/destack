import { argument, type Shortcut, t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import {
    type Action,
    ActionInput,
    type ActionInputs,
    type Choice,
    type ValuesOf,
} from "@destack/object";
import {
    type ActionRegistry,
    createContext,
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    For,
    getOwner,
    isTextField,
    type JSX,
    Loading,
    Match,
    type MenuEntry,
    type MenuInput,
    type MenuSource,
    onCleanup,
    onSettled,
    PageMenu,
    runWithOwner,
    Show,
    Switch,
    untrack,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { type Shell, useShell } from "@destack/view/frame";
import { openItem, openMenu } from "./action.ts";
import { Autocomplete, AutocompleteContext, AutocompleteState } from "../autocomplete/index.ts";
import { type CommandCopy, useCommandCopy } from "../copy-button/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { focusableAround } from "../focus/index.ts";
import { Icon } from "../icon/index.ts";
import { OpenChange } from "../layer/index.ts";
import type { Point } from "../position/index.ts";
import {
    Menu,
    MenuCheckboxItem,
    MenuChoice,
    MenuContent,
    MenuEmpty,
    type MenuFocus,
    MenuItem,
    MenuMedia,
    MenuRadioGroup,
    MenuRadioItem,
    MenuSearch,
    MenuSeparator,
    MenuShortcut,
    MenuState,
    MenuSubTrigger,
    useMenu,
} from "../menu/index.ts";
import { canonicalize, type JsonValue, PlainDate, present } from "@destack/schema";
import { Calendar } from "../calendar/index.ts";
import { ValueField, ValueInput } from "../value-field/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Loader } from "../loader/index.ts";

/** Create a choice from a menu's search text. */
const MenuChoiceCreateContext = createContext<((title: string) => Promise<void>) | null>(null);

/** Render a search and the actions on what the menu opened on: open, set, the rest, and remove. */
export function MenuActionList(): JSX.Element {
    // list those running as the menu opens, then as the rows of the objects it is on allow
    const actions = useActions();
    const state = useMenu();
    const [read, setRead] = createSignal<
        { readonly element: Element | null; readonly actions: readonly Action[] } | undefined
    >(undefined, { ownedWrite: true });
    const listed = createMemo<readonly Action[]>((last) => {
        // list the rows read for the element it is on, else those running
        const isOpen = state.root().isOpen();
        const element = state.origin();
        const rows = read();
        const running = rows?.element === element ? rows.actions : actions.actionsOn(element);

        return isOpen ? running : (last ?? []);
    });
    createEffect(
        () => ({ isOpen: state.root().isOpen(), element: state.origin() }),
        ({ isOpen, element }) => {
            // read the rows each time it opens
            if (isOpen) {
                void untrack(() => actions.on(element)).then(
                    (found) => setRead({ element, actions: found }),
                    reportError,
                );
            }
        },
    );

    // describe them where the menu opened, leaving out the one that opens this menu
    const source = new PageMenu(
        actions,
        () => state.origin(),
        () => listed().filter((action) => action !== openMenu),
    );

    return <MenuEntryList source={source} />;
}

/** Render a search and a source's entries in groups: open, set, the rest, and remove. */
export function MenuEntryList(properties: {
    /** Where the entries list and run. */
    readonly source: MenuSource;
}): JSX.Element {
    // group them, each group in the order its actions were declared
    const state = useMenu();
    const locale = useLocale();
    const source = untrack(() => properties.source);
    const groups = createMemo(() => {
        const byGroup = Map.groupBy(source.entries(), (entry) => groupOf(entry));

        return [...byGroup].toSorted(([one], [other]) => one - other);
    });

    return (
        <>
            {/* Search */}
            <Show when={state.search}>
                <MenuSearch
                    aria-label={locale().render(t.context("label")`Search actions`)}
                    placeholder={locale().render(t.context("label")`Search actions…`)}
                />
                <MenuSeparator />
            </Show>

            {/* Actions by group */}
            <For each={groups()} keyed={([place]) => place}>
                {(group, index) => (
                    <>
                        <Show when={index() > 0}>
                            <MenuSeparator />
                        </Show>
                        <For
                            each={group()[1]}
                            keyed={(entry) => DeclarationReference.key(entry.action)}
                        >
                            {(entry) => <MenuEntryItem entry={entry()} source={source} />}
                        </For>
                    </>
                )}
            </For>
            <MenuEmpty />
        </>
    );
}

/** Show the actions on an element in a menu the framing shell draws at a point, until it closes. */
function show(shell: Shell, actions: ActionRegistry, element: HTMLElement, point: Point): void {
    createRoot((dispose) => {
        // list the actions at once, then again once their rows load
        const [listed, setListed] = createSignal(actions.actionsOn(element), { ownedWrite: true });
        void actions.on(element).then(setListed, reportError);

        // describe them at the element, leaving out the one that opens this menu
        const source = new PageMenu(
            actions,
            () => element,
            () => listed().filter((action) => action !== openMenu),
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

/** Render an item's keys, or a command's mark while Option is held. */
function MenuEntryKeys(properties: {
    /** The keys running the item, null for none. */
    readonly keys: Shortcut | null;
}): JSX.Element {
    const actions = useActions();

    return (
        <Show
            when={!actions.isAlternate()}
            fallback={
                <MenuChoice>
                    <Icon icon="terminal" />
                </MenuChoice>
            }
        >
            <Show when={properties.keys}>{(pressed) => <MenuShortcut keys={pressed()} />}</Show>
        </Show>
    );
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

/** Read the place of an entry's group in a menu: open, set, the rest, and remove. */
function groupOf(entry: MenuEntry): number {
    // open first
    const { kind } = entry.state;
    if (DeclarationReference.key(entry.action) === DeclarationReference.key(openItem.reference)) {
        return 0;
    }
    // remove last
    else if (entry.isRemoval) {
        return 3;
    }
    // put what sets a property a person picks or enters before the rest
    else if (kind === "pick" || kind === "enter") {
        return 1;
    }
    // the rest
    else {
        return 2;
    }
}

/** Render the button whose menu lists every action on what it sits in, such as a page's object. */
export function ActionMenuButton(properties: ButtonProperties): JSX.Element {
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
                            {...properties}
                        />
                    )}
                >
                    <Icon icon="ellipsis" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <MenuActionList />
                </DropdownMenuContent>
            </DropdownMenu>
        </Autocomplete>
    );
}

/** Render one menu for the page: the actions on what a right click, long press or key is on. */
export function ActionMenu(): JSX.Element {
    // open at a point, on the nearest thing around
    const actions = useActions();
    const search = new AutocompleteState({});
    const state = new MenuState(null, {}, search);
    let content: HTMLElement | undefined;
    const shell = useShell();
    const owner = getOwner();
    const open = (target: Element, point: Point, focus: MenuFocus): boolean => {
        // leave the browser's menu where no action acts on anything but the page
        if (actions.targetAt(target)?.element === undefined) {
            return false;
        }
        const element = focusableAround(target, target.ownerDocument.documentElement);

        // ask a framing shell to draw it over the window, else draw it here
        if (shell !== null) {
            runWithOwner(owner, () => show(shell, actions, element, point));
        } else {
            const change = new OpenChange("trigger-press", undefined, {
                element,
                payload: undefined,
            });
            state.open(focus, change, point);
        }

        return true;
    };

    // open it under what the person is on, by the key
    onCleanup(
        actions.handle(openMenu, {
            run: ({ element }) => {
                const bounds = element?.getBoundingClientRect();
                if (element !== null && bounds !== undefined) {
                    open(element, { x: bounds.left, y: bounds.bottom }, "first");
                }
            },
        }),
    );

    // mark what it is on while it is open
    createEffect(
        () => (state.isOpen() ? state.origin() : null),
        (origin) => {
            origin?.toggleAttribute("data-menu-open", true);

            return () => origin?.removeAttribute("data-menu-open");
        },
    );

    // open it as the pointer asks, unless a menu took it or the browser's serves the person
    const ask = (event: MouseEvent): void => {
        // leave a menu inside, a field's, and the one that copies selected text
        const { target } = event;
        const isLeft =
            event.defaultPrevented ||
            event.shiftKey ||
            !(target instanceof Element) ||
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
            state.release.await(event);
        }
    };
    onSettled(() => {
        // listen on the whole document until the menu goes
        const closing = new AbortController();
        content?.ownerDocument.addEventListener("contextmenu", ask, { signal: closing.signal });

        return () => closing.abort();
    });

    return (
        <AutocompleteContext value={search}>
            <Menu state={state}>
                <MenuContent ref={(element) => (content = element)} data-slot="action-menu">
                    <MenuActionList />
                </MenuContent>
            </Menu>
        </AutocompleteContext>
    );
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
}

/** Render an action as the menu's item with its keys, left out where it cannot run. */
export function MenuAction<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): JSX.Element {
    // list the one action where the menu opened
    const source = usePageSource(properties);

    return (
        <Show when={source.entries()[0]}>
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
                    when={check()}
                    fallback={
                        <MenuItem
                            variant={properties.entry.isDestructive ? "destructive" : "default"}
                            onSelect={run}
                        >
                            {properties.entry.title}
                            <MenuEntryKeys keys={properties.entry.shortcut} />
                        </MenuItem>
                    }
                >
                    {(checked) => (
                        <MenuCheckboxItem checked={checked().isOn} onCheckedChange={run}>
                            {properties.entry.title}
                            <MenuEntryKeys keys={properties.entry.shortcut} />
                        </MenuCheckboxItem>
                    )}
                </Show>
            }
        >
            {/* Submenu that asks for the input, searched by its own field */}
            <Autocomplete filter={null}>
                <Menu>
                    <MenuSubTrigger>
                        {properties.entry.title}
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
                    <>
                        {/* Search where the menu has one, then the choices it finds */}
                        <Show when={search}>
                            <MenuSearch
                                aria-label={ActionInput.from(pick().input).title(locale())}
                                placeholder={ActionInput.from(pick().input).title(locale())}
                            />
                            <MenuSeparator />
                        </Show>
                        {/* Load the choices at each opening, showing the loader meanwhile */}
                        <Show when={menu.root().isOpen()}>
                            <Loading fallback={<Loader />}>
                                <MenuChoices
                                    input={followed}
                                    isRepeated={pick().isRepeated}
                                    run={run}
                                    preview={preview}
                                />
                                <MenuChoiceOffer input={followed} run={run} />
                                <MenuEmpty />
                            </Loading>
                        </Show>
                    </>
                )}
            </Match>
            <Match when={entered()}>
                {(input) => <MenuValue input={input()} followed={followed} run={run} />}
            </Match>
        </Switch>
    );
}

/** Render the value of an entry's input in a submenu: a day on a calendar, else a field. */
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

    return (
        <Show
            when={input.type.kind === "date"}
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
            <Calendar
                mode="single"
                selected={PlainDate.safeParse(shared()).data}
                onSelect={take}
                autoFocus
            />
        </Show>
    );
}

/** Render a choice's icon and title in a menu item. */
function MenuChoiceLabel(properties: {
    /** The choice. */
    readonly choice: Choice;
}): JSX.Element {
    return (
        <>
            <MenuMedia>
                <ChoiceIcon choice={properties.choice} />
            </MenuMedia>
            {properties.choice.title}
        </>
    );
}

/** Render the choices of an entry's input as a submenu's items, marking those it has. */
function MenuChoices(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Whether a person picks several in a row, the menu staying open. */
    readonly isRepeated: boolean;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
    /** Show what the entry would do with a value, or stop showing it at undefined. */
    readonly preview: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the values the targets have, one shared value keyed for the radio group
    const input = untrack(() => properties.input);
    const keys = createMemo(() => new Set(input.values().map((value) => canonicalize(value))));
    const shared = () => {
        const [first, ...others] = input.values();

        return first === undefined || others.length > 0 ? undefined : canonicalize(first);
    };
    const valueOf = (key: string) => {
        const choice = input.choices().find((each) => canonicalize(each.value) === key);

        return present(choice, `the choice '${key}'`).value;
    };
    const pick = (key: string) => properties.run(valueOf(key));
    const preview = (key: string | undefined) =>
        properties.preview(key === undefined ? undefined : valueOf(key));

    return (
        <Show
            when={!properties.isRepeated}
            fallback={
                // check the targets' values, and stay open
                <For each={input.choices()}>
                    {(choice) => (
                        <MenuCheckboxItem
                            checked={keys().has(canonicalize(choice.value))}
                            onCheckedChange={() => properties.run(choice.value)}
                            onSelect={(event) => event.preventDefault()}
                        >
                            <MenuChoiceLabel choice={choice} />
                            <MenuEntryKeys keys={input.shortcut(choice.value)} />
                        </MenuCheckboxItem>
                    )}
                </For>
            }
        >
            {/* Mark the one value the targets share, previewing each as it is highlighted */}
            <MenuRadioGroup value={shared()} onValueChange={pick} onHighlightChange={preview}>
                <For each={input.choices()}>
                    {(choice) => (
                        <MenuRadioItem value={canonicalize(choice.value)}>
                            <MenuChoiceLabel choice={choice} />
                            <MenuEntryKeys keys={input.shortcut(choice.value)} />
                        </MenuRadioItem>
                    )}
                </For>
            </MenuRadioGroup>
        </Show>
    );
}

/** The properties of a menu's creation of choices. */
export interface MenuChoiceCreateProperties {
    /** Create a choice from the text, which the menu picks once listed. */
    readonly onCreate: (title: string) => Promise<void>;
    /** The menus inside, whose searches offer it. */
    readonly children: JSX.Element;
}

/** Offer to create a choice from the search text in the menus inside. */
export function MenuChoiceCreate(properties: MenuChoiceCreateProperties): JSX.Element {
    return (
        <MenuChoiceCreateContext value={properties.onCreate}>
            {properties.children}
        </MenuChoiceCreateContext>
    );
}

/** Render the item that creates a choice from the search text. */
function MenuChoiceOffer(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // offer new text only, never a title the choices have
    const menu = useMenu();
    const create = useContext(MenuChoiceCreateContext);
    const search = useContext(AutocompleteContext);
    const locale = useLocale();
    const typed = () => search?.value().trim() ?? "";
    const isOffered = () => {
        const lowered = typed().toLocaleLowerCase();
        const choices = properties.input.choices();

        return (
            lowered !== "" && !choices.some((each) => each.title.toLocaleLowerCase() === lowered)
        );
    };

    // create the choice, and stay open until the input lists it
    const [pending, setPending] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const pick = async (event: Event, title: string) => {
        event.preventDefault();
        await present(create, "a menu's creation of choices")(title);
        setPending(title.toLocaleLowerCase());
    };

    // find the new choice's value once the input lists it
    const choice = createMemo(() => {
        // match the input's choices by title
        const title = pending();
        const choices = properties.input.choices();

        return choices.find((each) => each.title.toLocaleLowerCase() === title)?.value;
    });

    // pick it once listed, then close every menu
    createEffect(
        () => choice(),
        (value) => {
            if (value !== undefined) {
                untrack(() => {
                    properties.run(value);
                    menu.root().close(true, new OpenChange("item-press"));
                });
            }
        },
    );

    return (
        <Show when={create !== null && isOffered()}>
            <MenuItem onSelect={(event) => void pick(event, typed())}>
                <MenuMedia>
                    <Icon icon="plus" />
                </MenuMedia>
                {locale().render(t.context("action")`Create '${argument("title")}'`, {
                    title: typed(),
                })}
            </MenuItem>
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
