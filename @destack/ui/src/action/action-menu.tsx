import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import type { Action } from "@destack/object";
import {
    type ActionRegistry,
    type MenuEntry,
    type MenuSource,
    PageMenuSource,
    createEffect,
    createMemo,
    createRoot,
    createSignal,
    getOwner,
    runWithOwner,
    For,
    isTextField,
    type JSX,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useActions,
    useLocale,
} from "@destack/view";
import { type Shell, useShell } from "@destack/view/frame";
import { openItem, openMenu } from "./action.ts";
import { Autocomplete, AutocompleteContext, AutocompleteState } from "../autocomplete/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { focusableAround } from "../focus/index.ts";
import { Icon } from "../icon/index.ts";
import { OpenChange } from "../layer/index.ts";
import type { Point } from "../position/index.ts";
import {
    Menu,
    MenuEntryItem,
    MenuContent,
    MenuState,
    MenuEmpty,
    type MenuFocus,
    MenuSearch,
    MenuSeparator,
    useMenu,
} from "../menu/index.ts";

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
    const source = new PageMenuSource(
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
        // list those running, then as the rows of the objects it is on allow
        const [listed, setListed] = createSignal(actions.actionsOn(element), { ownedWrite: true });
        void actions.on(element).then(setListed, reportError);

        // describe them at the element, leaving out the one that opens this menu
        const source = new PageMenuSource(
            actions,
            () => element,
            () => listed().filter((action) => action !== openMenu),
        );

        // mark what it is on while it shows, then focus it again where focus went nowhere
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

/** Read the place of an entry's group in a menu: open, set, the rest, and remove. */
function groupOf(entry: MenuEntry): number {
    // open first
    const { kind } = entry.state;
    if (DeclarationReference.key(entry.action) === DeclarationReference.key(openItem.reference)) {
        return 0;
    }
    // remove last
    else if (entry.isDestructive) {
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
