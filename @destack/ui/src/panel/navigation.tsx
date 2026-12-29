import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import {
    type JSX,
    For,
    palette,
    Show,
    useActions,
    useLink,
    useLocale,
    useLocation,
} from "@destack/view";
import type { View } from "@destack/view/declare";
import type { ObjectType, QueryPhase } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, icon, radius, size, space } from "@destack/theme/tokens.stylex";
import { bar } from "../shell/bands.stylex.ts";
import { ActionButton, MenuAction } from "../action/index.ts";
import { ContextMenu, ContextMenuContent, ContextMenuControl } from "../context-menu/index.ts";
import { useFrame } from "../frame/context.ts";
import { Icon } from "../icon/index.ts";
import { LAYOUT_PHASES } from "../object-layout/phase.tsx";
import { contentOr } from "../render/index.ts";
import { PanelFavorites } from "./favorite.tsx";
import { PanelMenuListing } from "./listing.tsx";
import { PanelMenuSortable } from "./sortable.tsx";
import {
    PanelContent,
    PanelFooter,
    PanelGroup,
    PanelGroupContent,
    PanelMenu,
    PanelMenuActionButton,
    PanelMenuButton,
    PanelMenuItem,
} from "./panel.tsx";

/** The styles of a view's start panel. */
const styles = style.create({
    // stand on the line of the page's header
    bar: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        padding: space[1],
        paddingInline: space[2],
    },
    search: {
        flexGrow: 1,
        minWidth: 0,
        borderRadius: radius[3],
        backgroundColor: `color-mix(in oklab, ${color.foreground} 4%, transparent)`,
    },
    // stand as high as the search, the plus over those of the headings
    create: {
        width: `calc(${icon.base} + 2 * ${space.rowInset})`,
        height: size.row,
    },
    // start on the line of the inspector's first heading
    content: {
        paddingBlockStart: `calc(${space[3]} - (${bar.height} - ${size.row}) / 2)`,
    },
});

/** The phases a sidebar links to, from the top. */
const PHASES = ["template", "archived", "trashed"] as const;

/** Render a view's start panel: search, actions, what the app arranges, then the phases. */
export function PanelNavigation(properties: {
    /** What the app arranges, by default its favorites and a listing for each listed type. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const types = listedTypes(useFrame());

    return (
        <>
            {/* Search and a new object */}
            <div data-slot="panel-bar" {...style.attrs(styles.bar)}>
                <div {...style.attrs(styles.search)}>
                    <PanelMenu>
                        <PanelMenuSearch />
                    </PanelMenu>
                </div>
                <PanelCreate />
            </div>
            <PanelContent xstyle={styles.content}>
                {/* The view's actions */}
                <PanelMenuActions />

                {/* What the app arranges, else the favorites and each type with its layouts */}
                {contentOr(properties, () => (
                    <>
                        <PanelFavorites />
                        <PanelListings>
                            <For each={types}>{(type) => <PanelMenuListing type={type} />}</For>
                        </PanelListings>
                    </>
                ))}
            </PanelContent>
            <PanelPhases />
        </>
    );
}

/** Render the view's listings, which the person drags into their order and hides. */
export function PanelListings(properties: {
    /** The listings, one for each type. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <PanelGroup>
            <PanelGroupContent>
                <PanelMenuSortable>{properties.children}</PanelMenuSortable>
            </PanelGroupContent>
        </PanelGroup>
    );
}

/** Render the phases the view's listed types have at the bottom, such as their trash. */
export function PanelPhases(): JSX.Element {
    // read them where the view has a route showing them
    const view = useFrame();
    const types = view.phases() === undefined ? [] : listedTypes(view);
    const phases = PHASES.filter((phase) =>
        types.some((type) =>
            phase === "template" ? type.isTemplated : type.lifecycle.phases.includes(phase),
        ),
    );

    return (
        <Show when={phases.length > 0}>
            <PanelFooter>
                <PanelMenu>
                    <For each={phases}>{(phase) => <PanelPhase phase={phase} />}</For>
                </PanelMenu>
            </PanelFooter>
        </Show>
    );
}

/** Render the row linking to the view's objects in a lifecycle phase, such as its trash. */
function PanelPhase(properties: {
    /** The phase it lists. */
    readonly phase: QueryPhase;
}): JSX.Element {
    // read the view's phase route
    const { phase } = properties;
    const view = useFrame();
    const route = present(view.phases(), `the phase route of view '${view.name}'`);
    const look = LAYOUT_PHASES[phase];
    const locale = useLocale();
    const link = useLink(view);
    const [location] = useLocation(view);

    // mark it while the view shows the phase
    const isActive = () => location().route === route && location().query.phase === phase;

    return (
        <PanelMenuItem>
            <PanelMenuButton
                active={isActive()}
                {...link({ route, parameters: {}, query: { layout: undefined, phase } })}
            >
                <Icon icon={look.icon} />
                {locale().render(look.title)}
            </PanelMenuButton>
        </PanelMenuItem>
    );
}

/** Render the entry that opens the search, its keys at its end. */
export function PanelMenuSearch(): JSX.Element {
    const locale = useLocale();

    return (
        <PanelMenuItem>
            <PanelMenuActionButton action={palette} icon="search">
                {locale().render(t.context("action")`Search`)}
            </PanelMenuActionButton>
        </PanelMenuItem>
    );
}

/** Render the button creating what the view opens at, its menu listing all a person creates. */
export function PanelCreate(): JSX.Element {
    // list the app's types that stand on their own, those the view lists first
    const view = useFrame();
    const own = view.objects.filter((type) => type.package.id === view.package.id);
    const types = new Set([...listedTypes(view), ...own]);
    const creations = [...types].flatMap((type) => {
        const action = type.creation();

        return action?.isStandalone() === true ? [{ action, icon: type.declared.icon }] : [];
    });

    return (
        <Show when={creations[0]} keyed>
            {(first) => (
                <ContextMenu>
                    <ContextMenuControl>
                        <ActionButton
                            action={first.action}
                            icon="plus"
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            xstyle={styles.create}
                        />
                    </ContextMenuControl>
                    <ContextMenuContent align="end">
                        <For each={creations}>
                            {(each) => <MenuAction action={each.action} icon={each.icon} />}
                        </For>
                    </ContextMenuContent>
                </ContextMenu>
            )}
        </Show>
    );
}

/** Render an entry for each keyed action the view runs without a selection, its keys at its end. */
export function PanelMenuActions(): JSX.Element {
    // read the keyed actions the app's menu offers too, leaving creations to their listings' rows
    const view = useFrame();
    const registry = useActions();
    const creations = () =>
        new Set(
            view.objects.flatMap((type) => {
                const creation = type.creation();

                return creation === undefined ? [] : [DeclarationReference.key(creation.reference)];
            }),
        );
    const actions = () =>
        view
            .offered()
            .filter(
                (action) =>
                    action.isStandalone() &&
                    registry.shortcut(action) !== undefined &&
                    !creations().has(DeclarationReference.key(action.reference)),
            );

    return (
        <Show when={actions().length > 0}>
            <PanelGroup>
                <PanelMenu>
                    <For each={actions()}>
                        {(action) => (
                            <PanelMenuItem>
                                <PanelMenuActionButton action={action} />
                            </PanelMenuItem>
                        )}
                    </For>
                </PanelMenu>
            </PanelGroup>
        </Show>
    );
}

/** List the types a view lists, in the order of their routes. */
function listedTypes(view: View): readonly ObjectType[] {
    return view.routes.flatMap((route) => (route.collection === null ? [] : [route.collection]));
}
