import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { ActionPalette } from "../action/index.ts";
import { palette } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import {
    PanelContent,
    PanelFooter,
    PanelGroup,
    PanelGroupLabel,
    PanelHeader,
    PanelMenu,
    PanelMenuActionButton,
    PanelMenuBadge,
    PanelMenuButton,
    PanelMenuItem,
    PanelMenuNest,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";

/** A panel of notebooks: a group of entries with counts, nested sections, a header and a footer. */
export const panelNotebooks = defineScenario({
    of: PanelMenuButton,
    interaction: viewInteraction,
    name: "notebooks",
    layout: "fullscreen",
    render: (properties) => (
        <>
            <PanelHeader>Notes</PanelHeader>
            <PanelContent>
                <PanelGroup>
                    <PanelGroupLabel>Notebooks</PanelGroupLabel>
                    <PanelMenu>
                        <PanelMenuItem>
                            <PanelMenuButton href="/trips" {...properties}>
                                <Icon icon="notebook" />
                                Trips
                            </PanelMenuButton>
                            <PanelMenuBadge>12</PanelMenuBadge>
                            <PanelMenuNest>
                                <PanelMenuSub>
                                    <PanelMenuSubItem>
                                        <PanelMenuSubButton href="/trips/lisbon" active>
                                            <Icon icon="map-pin" />
                                            Lisbon
                                        </PanelMenuSubButton>
                                    </PanelMenuSubItem>
                                </PanelMenuSub>
                            </PanelMenuNest>
                        </PanelMenuItem>
                    </PanelMenu>
                </PanelGroup>
            </PanelContent>
            <PanelFooter>Settings</PanelFooter>
        </>
    ),
    then: [
        { count: { role: "link", name: "Lisbon" }, is: 1 },
        // start a child's icon under its parent's title
        {
            starts: {
                css: ":is([data-slot=panel-menu-button], [data-slot=panel-menu-sub-button]) > [data-slot=icon]",
            },
            is: [20, 44],
        },
    ],
});

/** A notebook's nested section entry, set on its own. */
export const panelMenuSubButtonDefault = defineScenario({
    of: PanelMenuSubButton,
    name: "default",
    layout: "fullscreen",
    render: (properties) => (
        <PanelContent>
            <PanelMenu>
                <PanelMenuItem>
                    <PanelMenuButton href="/trips">Trips</PanelMenuButton>
                    <PanelMenuNest>
                        <PanelMenuSub>
                            <PanelMenuSubItem>
                                <PanelMenuSubButton href="/trips/lisbon" {...properties}>
                                    Lisbon
                                </PanelMenuSubButton>
                            </PanelMenuSubItem>
                        </PanelMenuSub>
                    </PanelMenuNest>
                </PanelMenuItem>
            </PanelMenu>
        </PanelContent>
    ),
});

/** A panel's header of entries that run actions, its first opening the palette. */
export const panelMenuActionButtonSearch = defineScenario({
    of: PanelMenuActionButton,
    interaction: viewInteraction,
    name: "search",
    layout: "fullscreen",
    render: () => (
        <>
            <PanelHeader>
                <PanelMenu>
                    <PanelMenuItem>
                        <PanelMenuActionButton action={palette} icon="search">
                            Search
                        </PanelMenuActionButton>
                    </PanelMenuItem>
                </PanelMenu>
            </PanelHeader>
            <PanelContent>
                <PanelMenu>
                    <PanelMenuItem>
                        <PanelMenuButton href="/trips">
                            <Icon icon="notebook" />
                            Trips
                        </PanelMenuButton>
                    </PanelMenuItem>
                </PanelMenu>
            </PanelContent>
            <ActionPalette uses={[]} onUsesChange={() => {}} title="Notes" />
        </>
    ),
    when: [
        {
            click: { role: "button", name: "Search" },
            then: [{ visible: { role: "dialog" }, is: true }],
        },
    ],
});
