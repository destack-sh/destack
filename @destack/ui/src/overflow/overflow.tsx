import { t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    For,
    type JSX,
    omit,
    onSettled,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { isRenderedAtOnce } from "../near/index.ts";
import { type MenuContentProperties, useMenu } from "../menu/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import { type Axis, ORIENTATION } from "../position/index.ts";
import { overflowMarker } from "./marker.stylex.ts";
import {
    OverflowContext,
    OverflowState,
    OverflowEntry,
    OverflowEntryContext,
    useOverflow,
} from "./state.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/**
 * The shrink weight of an overflow, far above its neighbours' 1, so it gives up room first.
 *
 * Other elements shrink by less than the 1/64 px browsers round to.
 */
const SHRINK = 1_000_000_000;

/** The styles of an overflow. */
const styles = style.create({
    // shrink before its neighbours
    overflow: {
        flexShrink: SHRINK,
        position: "relative",
        display: "grid",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
        minHeight: 0,
        whiteSpace: "nowrap",
    },
    horizontal: {
        // size across by the whole length
        contain: "inline-size",
        // paint nothing past the row in the frame before it measures
        overflowX: "clip",

        // leave rings and outlines room inside the clip, in the same place
        paddingInline: space[1],
        marginInline: `calc(-1 * ${space[1]})`,
        gridTemplateColumns: "minmax(0, 1fr)",
    },
    // size the served markup by its content
    served: { contain: "none" },
    vertical: {
        gridTemplateRows: "minmax(0, 1fr)",
        height: "100%",
    },
    // fill the overflow's height, its entries aligned as the overflow aligns them
    content: {
        position: "relative",
        display: "flex",
        alignSelf: "stretch",
        alignItems: "inherit",
        justifyContent: "inherit",
        gap: "inherit",
        minWidth: 0,
        minHeight: 0,
    },
    // lay entries out at full width, at least as wide as the overflow
    row: {
        width: "max-content",
        minWidth: "100%",
    },
    column: {
        flexDirection: "column",
        height: "100%",
    },
    trigger: {
        flexShrink: 0,
    },
});

/** The properties people change in an overflow's controls and inspector. */
const OVERFLOW_PROPERTIES = {
    orientation: ORIENTATION.described(t`Whether its items line up across or down.`).default(
        "horizontal",
    ),
};

/** The properties of an overflow besides its declared ones: its native attributes. */
export type OverflowAttributes = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> &
    ElementProperties;

/** Render items along an axis, hiding those that do not fit. */
export const Overflow = defineComponent({
    name: "overflow",
    properties: OVERFLOW_PROPERTIES,
    render(
        properties: RenderProperties<OverflowAttributes, typeof OVERFLOW_PROPERTIES>,
    ): JSX.Element {
        // hide by the room of the element
        const orientation = (): Axis => properties.orientation;
        const state = new OverflowState(orientation, useEnvironment());
        const [isServed, setServed] = createSignal(isRenderedAtOnce(), { ownedWrite: true });
        onSettled(() => {
            setServed(false);
        });

        return (
            <OverflowContext value={state}>
                <OverflowEntryContext value={null}>
                    {renderElement(
                        "div",
                        "overflow",
                        omit(properties, "orientation", "children"),
                        () => [styles.overflow, styles[orientation()], isServed() && styles.served],
                        {
                            get "data-orientation"() {
                                return orientation();
                            },
                            get children() {
                                return (
                                    <div
                                        ref={(element) => state.attach(element)}
                                        {...style.attributes([
                                            overflowMarker,
                                            styles.content,
                                            orientation() === "vertical"
                                                ? styles.column
                                                : styles.row,
                                        ])}
                                    >
                                        {properties.children}
                                    </div>
                                );
                            },
                        },
                    )}
                </OverflowEntryContext>
            </OverflowContext>
        );
    },
});

/** The properties of an overflow, its native attributes included. */
export type OverflowProperties = ComponentProperties<typeof Overflow>;

/** The properties of an overflow's item, the native element's attributes included. */
export type OverflowItemProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> &
    ElementProperties & {
        /** The order in which it hides, the lowest first, zero by default and never at infinity. */
        readonly priority?: number;
        /** What the menu calls it, its own words by default. */
        readonly label?: string;
    };

/** Render something that hides where it does not fit. */
export function OverflowItem(properties: OverflowItemProperties): JSX.Element {
    // join as one entry with everything in it
    let element: HTMLElement | undefined;
    const entry = useOverflow().add({
        kind: "item",
        element: () => element,
        priority: () => properties.priority,
        label: () => properties.label,
    });

    return (
        <OverflowEntryContext value={entry}>
            {renderElement("div", "overflow-item", omit(properties, "priority", "label"), null, {
                ref: (created) => {
                    element = created;
                },
            })}
        </OverflowEntryContext>
    );
}

/** Hold the menu of what does not fit, shown only where something does not. */
export function OverflowMenu(properties: {
    /** The trigger and the content, the standard ones by default. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <DropdownMenu>
            {contentOr(properties, () => (
                <>
                    <OverflowMenuTrigger />
                    <OverflowMenuContent />
                </>
            ))}
        </DropdownMenu>
    );
}

/** Render the button that opens the menu, which counts as the item it stands in. */
export function OverflowMenuTrigger(properties: ButtonProperties): JSX.Element {
    // show and hide the item around it, or the button by itself
    const state = useOverflow();
    const menu = useMenu();
    const locale = useLocale();
    const around = useContext(OverflowEntryContext);
    let element: HTMLElement | undefined;
    if (around === null) {
        state.add({ kind: "menu", element: () => element });
    } else {
        around.kind = "menu";
    }

    // close the menu once everything fits
    createEffect(
        () => state.hidden().length,
        (count) => {
            if (count === 0 && untrack(() => menu.isOpen())) {
                menu.close(false);
            }
        },
    );

    return (
        <DropdownMenuTrigger
            render={(attributes) => (
                <Button
                    isIconOnly
                    variant="ghost"

                    hidden={around === null}
                    aria-label={locale().render(t.context("action")`More`)}
                    {...mergeProperties(attributes, omit(properties, "xstyle", "children"))}
                    data-slot="overflow-menu-trigger"
                    xstyle={[styles.trigger, properties.xstyle]}
                >
                    {contentOr(properties, () => (
                        <Icon icon="ellipsis" />
                    ))}
                </Button>
            )}
            ref={(created: HTMLElement) => {
                element = created;
            }}
        />
    );
}

/** The properties of an overflow's menu. */
export type OverflowMenuContentProperties = Omit<MenuContentProperties, "children"> & {
    /** Render the item of an entry that does not fit, the standard one by default. */
    readonly children?: (entry: OverflowEntry) => JSX.Element;
};

/** Render the menu of what does not fit. */
export function OverflowMenuContent(properties: OverflowMenuContentProperties): JSX.Element {
    const state = useOverflow();
    const rest = omit(properties, "children");

    return (
        <DropdownMenuContent data-slot="overflow-menu-content" {...rest}>
            <For each={state.hidden()}>
                {(entry) =>
                    properties.children === undefined ? (
                        <OverflowMenuItem entry={entry} />
                    ) : (
                        properties.children(entry)
                    )
                }
            </For>
        </DropdownMenuContent>
    );
}

/** Render the menu item of an entry, which presses it or lists its own menu. */
export function OverflowMenuItem(properties: {
    /** The entry. */
    readonly entry: OverflowEntry;
    /** What it shows, the entry's icon and label by default. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // press it once the menu gave the focus back
    const { display } = useEnvironment();
    const menu = useMenu();
    const entry = untrack(() => properties.entry);
    const press = (): void => void display.frame().then(() => entry.press());

    // read it again each time the menu opens
    const read = <Value,>(value: () => Value): Value => {
        menu.isOpen();

        return value();
    };
    const content = (): JSX.Element =>
        contentOr(properties, () => (
            <>
                <Show when={read(() => entry.icon())}>
                    {(icon) => <DropdownMenuMedia>{icon()}</DropdownMenuMedia>}
                </Show>
                {read(() => entry.label())}
            </>
        ));
    const isChecked = (): boolean | undefined => read(() => entry.isChecked());
    const isDisabled = (): boolean => read(() => entry.isDisabled());

    // list a menu's own items under it
    const { menu: items } = entry;
    if (items !== undefined) {
        return (
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>{content()}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>{items()}</DropdownMenuSubContent>
            </DropdownMenuSub>
        );
    }

    // check what toggles
    return (
        <Show
            when={isChecked() !== undefined}
            fallback={
                <DropdownMenuItem disabled={isDisabled()} onSelect={press}>
                    {content()}
                </DropdownMenuItem>
            }
        >
            <DropdownMenuCheckboxItem
                checked={isChecked() === true}
                disabled={isDisabled()}
                onSelect={press}
            >
                {content()}
            </DropdownMenuCheckboxItem>
        </Show>
    );
}
