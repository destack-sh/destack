import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { type JSX, For, palette, useActions, useLocale } from "@destack/view";
import type { View } from "@destack/view/declare";
import type { ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import { PanelMenuLayouts, PanelMenuListing } from "./listing.tsx";
import { PanelMenuSortable } from "./sortable.tsx";
import {
    PanelContent,
    PanelGroup,
    PanelGroupContent,
    PanelMenu,
    PanelMenuActionButton,
    PanelMenuItem,
} from "./panel.tsx";

/** Render a view's start panel: search, actions, then each listed type and its layouts. */
export function PanelNavigation(properties: {
    /** The view the panel navigates. */
    readonly view: View;
}): JSX.Element {
    // read the types the view lists, in the order of their routes
    const types = () =>
        properties.view.routes.flatMap((route) =>
            route.collection === null ? [] : [route.collection],
        );

    return (
        <PanelContent>
            {/* Search, then the view's actions */}
            <PanelGroup>
                <PanelGroupContent>
                    <PanelMenu>
                        <PanelMenuSearch />
                        <PanelMenuActions view={properties.view} />
                    </PanelMenu>
                </PanelGroupContent>
            </PanelGroup>

            {/* Each listed type */}
            <PanelGroup>
                <PanelGroupContent>
                    <PanelMenuSortable view={properties.view}>
                        <For each={types()}>
                            {(type) => (
                                <PanelMenuListing view={properties.view} type={type}>
                                    <PanelMenuLayouts />
                                </PanelMenuListing>
                            )}
                        </For>
                    </PanelMenuSortable>
                </PanelGroupContent>
            </PanelGroup>
        </PanelContent>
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
export function PanelMenuActions(properties: {
    /** The view whose actions the entries run. */
    readonly view: View;
}): JSX.Element {
    // read the keyed actions the app's menu offers too, leaving creations to their listings' rows
    const registry = useActions();
    const creations = () =>
        new Set(
            properties.view.objects.flatMap((type) => {
                const creation = type.creation();

                return creation === undefined ? [] : [DeclarationReference.key(creation.reference)];
            }),
        );
    const actions = () =>
        properties.view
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
