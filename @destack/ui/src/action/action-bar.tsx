import { t } from "@destack/locale";
import type { Action } from "@destack/object";
import { isSameList } from "@destack/schema";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { motion, space, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    onSettled,
    PageMenu,
    Show,
    untrack,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { clearSelection } from "./action.ts";
import { type ItemPlace, placeItems } from "./place.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuAutocomplete } from "../menu/index.ts";
import { Icon } from "../icon/index.ts";
import { ActionButton } from "./action-button.tsx";
import { mainActions, MenuActionList } from "./action-menu.tsx";
import { contentOr, type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of an action bar and its parts. */
const styles = style.create({
    bar: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    inline: {
        paddingBlock: space[2],
    },
    floating: {
        position: "absolute",
        insetBlockEnd: space[5],
        insetInlineStart: "50%",
        zIndex: 2,
        maxWidth: `calc(100% - 2 * ${space[4]})`,
        padding: space[1],
        transform: {
            default: "translateX(-50%)",
            ":dir(rtl)": "translateX(50%)",
        },
        opacity: { default: 1, "@starting-style": 0 },
        translate: { default: "none", "@starting-style": `0 ${space[2]}` },
        transitionProperty: "opacity, translate",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingEmphasised,
    },
    count: {
        paddingInline: space[2],
        fontWeight: weight.medium,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    actions: {
        display: "flex",
    },
    clear: {
        flexShrink: 0,
    },
});

/** What an action bar's parts read. */
interface ActionBarState {
    /** Read how many items are selected. */
    readonly count: () => number;
    /** Read the selected items. */
    readonly items: () => readonly string[];
    /** Read what clears the selection, absent where nothing does. */
    readonly clear: () => (() => void) | undefined;
}

/** The action bar of the nearest action bar, null outside one. */
const ActionBarContext = createContext<ActionBarState | null>(null);

/** Where an action bar stands: over the end of what is around it, or in the flow. */
export type ActionBarPlacement = "floating" | "inline";

/** The properties of an action bar, the native element's attributes included. */
export interface ActionBarProperties
    extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">, ElementProperties {
    /** The selected items, the bar showing while any are, which the actions in it act on. */
    readonly items: readonly string[];
    /** Read the object an item stands for, which actions on its type take, absent for none. */
    readonly reference?: ItemPlace["reference"];
    /** Clear the selection. */
    readonly onClear?: () => void;
    /** Where it stands, floating by default. */
    readonly placement?: ActionBarPlacement;
}

/** The properties of an element of an action bar, the native element's attributes included. */
export type ActionBarElementProperties = Omit<
    JSX.HTMLAttributes<HTMLSpanElement>,
    "class" | "style"
> &
    ElementProperties;

/** Render the actions on selected items while any are, after React Spectrum's action bar. */
export function ActionBar(properties: ActionBarProperties): JSX.Element {
    // show while something is selected
    const locale = useLocale();
    const rest = omit(properties, "items", "reference", "onClear", "placement", "children");
    const placement = (): ActionBarPlacement => properties.placement ?? "floating";

    return (
        <ActionBarContext
            value={{
                count: () => properties.items.length,
                items: () => properties.items,
                clear: () => properties.onClear,
            }}
        >
            <Show when={properties.items.length > 0}>
                {renderElement(
                    "div",
                    "action-bar",
                    rest,
                    () => [
                        text.sm,
                        placement() === "floating" && surface.overlay,
                        styles.bar,
                        styles[placement()],
                    ],
                    {
                        role: "group" as const,
                        ref: placeItems({
                            targets: () => properties.items,
                            reference: (key) => properties.reference?.(key),
                        }),
                        get "aria-label"() {
                            return locale().render(t.context("title")`Actions`);
                        },
                        get "data-placement"() {
                            return placement();
                        },
                        get children() {
                            return contentOr(properties, () => (
                                <>
                                    <ActionBarCount />
                                    <ActionBarActions />
                                    <ActionBarMenu />
                                    <ActionBarClear />
                                </>
                            ));
                        },
                    },
                )}
            </Show>
        </ActionBarContext>
    );
}

/** Render how many items are selected, announced as it changes. */
export function ActionBarCount(properties: ActionBarElementProperties): JSX.Element {
    const locale = useLocale();
    const { count } = useActionBar();

    return renderElement("span", "action-bar-count", properties, styles.count, {
        "aria-live": "polite",
        get children() {
            return contentOr(properties, () =>
                locale().render(t`${locale().number(count())} selected`),
            );
        },
    });
}

/** Render the main actions on the selected items: what sets them, then what removes them. */
export function ActionBarActions(): JSX.Element {
    // read the actions on the selected items, again as the selection changes
    const actions = useActions();
    const { items } = useActionBar();
    const [element, setElement] = createSignal<Element | null>(null, { ownedWrite: true });
    const [listed, setListed] = createSignal<readonly Action[]>([], { ownedWrite: true });
    let start: HTMLElement | undefined;
    onSettled(() => {
        // look for the bar once it is in the page
        setElement(start ?? null);
    });
    createEffect(
        () => ({ bar: element(), items: items() }),
        ({ bar }) => {
            // keep the last selection's answer alone
            let isLast = true;
            if (bar !== null) {
                void untrack(() => actions.on(bar)).then(
                    (found) => isLast && setListed(found),
                    reportError,
                );
            }

            return () => {
                isLast = false;
            };
        },
    );

    // pick the main ones
    const source = new PageMenu(actions, element, listed);
    const main = createMemo(() => mainActions(source.entries(), listed()), {
        equals: isSameList,
    });

    return (
        <span
            ref={(own) => (start = own)}
            data-slot="action-bar-actions"
            {...style.attrs(styles.actions)}
        >
            <For each={main()}>
                {(action) => <ActionButton action={action} variant="ghost" size="sm" isIconOnly />}
            </For>
        </span>
    );
}

/** Render the button whose menu lists every action on the selected items. */
export function ActionBarMenu(properties: ButtonProperties): JSX.Element {
    const locale = useLocale();

    return (
        <MenuAutocomplete>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={locale().render(t.context("label")`More actions`)}
                            data-slot="action-bar-menu"
                            {...properties}
                        />
                    )}
                >
                    {contentOr(properties, () => (
                        <Icon icon="ellipsis" />
                    ))}
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top">
                    <MenuActionList />
                </DropdownMenuContent>
            </DropdownMenu>
        </MenuAutocomplete>
    );
}

/** Render the button that clears the selection. */
export function ActionBarClear(properties: ButtonProperties): JSX.Element {
    const locale = useLocale();
    const { clear } = useActionBar();

    return (
        <Show when={clear()}>
            {(run) => (
                <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    data-slot="action-bar-clear"
                    aria-label={locale().render(clearSelection.title)}
                    onClick={() => run()()}
                    {...properties}
                >
                    {contentOr(properties, () => (
                        <Icon icon="x" />
                    ))}
                </Button>
            )}
        </Show>
    );
}

/** Read the nearest action bar, refusing parts outside one. */
export function useActionBar(): ActionBarState {
    const state = useContext(ActionBarContext);
    if (state === null) {
        throw new TypeError("an action bar part needs an action bar around it");
    }

    return state;
}
