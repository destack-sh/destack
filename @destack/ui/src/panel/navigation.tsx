import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { type JSX, For, palette, Show, useActions, useLocale } from "@destack/view";
import type { View } from "@destack/view/declare";
import type { ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import { useFrame } from "../frame/context.ts";
import { contentOr } from "../render/index.ts";
import { PanelFavorites } from "./favorite.tsx";
import { PanelMenuLayouts, PanelMenuListing, PanelMenuPhase } from "./listing.tsx";
import { PanelMenuSortable } from "./sortable.tsx";
import {
    PanelContent,
    PanelFooter,
    PanelGroup,
    PanelGroupContent,
    PanelMenu,
    PanelMenuActionButton,
    PanelMenuItem,
} from "./panel.tsx";

/** The phases a sidebar links to, from the top. */
const PHASES = ["template", "archived", "trashed"] as const;

/** Render a view's start panel: search, actions, what the app arranges, then the phases. */
export function PanelNavigation(properties: {
    /** What the app arranges, by default its favorites and a listing for each listed type. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // create the first type the view lists, which it opens at
    const types = listedTypes(useFrame());
    const creation = types.find((type) => type.creation() !== undefined);

    return (
        <>
            <PanelContent>
                {/* Search, a new object, then the view's actions */}
                <PanelGroup>
                    <PanelGroupContent>
                        <PanelMenu>
                            <PanelMenuSearch />
                            {creation === undefined ? null : <PanelMenuCreate type={creation} />}
                            <PanelMenuActions />
                        </PanelMenu>
                    </PanelGroupContent>
                </PanelGroup>

                {/* What the app arranges, else the favorites and each type with its layouts */}
                {contentOr(properties, () => (
                    <>
                        <PanelFavorites />
                        <PanelListings>
                            <For each={types}>
                                {(type) => (
                                    <PanelMenuListing type={type}>
                                        <PanelMenuLayouts />
                                    </PanelMenuListing>
                                )}
                            </For>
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
                    <For each={phases}>{(phase) => <PanelMenuPhase phase={phase} />}</For>
                </PanelMenu>
            </PanelFooter>
        </Show>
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

/** Render the entry creating an object of a type. */
export function PanelMenuCreate(properties: {
    /** The type it creates. */
    readonly type: ObjectType;
}): JSX.Element {
    // run the type's creation
    const creation = present(
        properties.type.creation(),
        `the creation of '${properties.type.name}'`,
    );

    return (
        <PanelMenuItem>
            <PanelMenuActionButton action={creation} />
        </PanelMenuItem>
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
        <For each={actions()}>
            {(action) => (
                <PanelMenuItem>
                    <PanelMenuActionButton action={action} />
                </PanelMenuItem>
            )}
        </For>
    );
}

/** List the types a view lists, in the order of their routes. */
function listedTypes(view: View): readonly ObjectType[] {
    return view.routes.flatMap((route) => (route.collection === null ? [] : [route.collection]));
}
