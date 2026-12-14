import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { viewInteraction } from "@destack/view/scenario";
import {
    PanelContent,
    PanelFooter,
    PanelGroup,
    PanelGroupLabel,
    PanelHeader,
    PanelMenu,
    PanelMenuBadge,
    PanelMenuButton,
    PanelMenuItem,
    PanelMenuSub,
    PanelMenuSubButton,
    PanelMenuSubItem,
} from "./panel.tsx";

/** A panel of notebooks: a group of entries with counts, nested sections, a header and a footer. */
export const panelNotebooks = defineScenario({
    of: PanelMenuButton,
    interaction: viewInteraction,
    name: "notebooks",
    description: t`A panel of notebooks with counts and nested sections.`,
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
                            <PanelMenuSub>
                                <PanelMenuSubItem>
                                    <PanelMenuSubButton href="/trips/lisbon" active>
                                        Lisbon
                                    </PanelMenuSubButton>
                                </PanelMenuSubItem>
                            </PanelMenuSub>
                        </PanelMenuItem>
                    </PanelMenu>
                </PanelGroup>
            </PanelContent>
            <PanelFooter>Settings</PanelFooter>
        </>
    ),
    then: [{ count: { role: "link", name: "Lisbon" }, is: 1 }],
});

/** A notebook's nested section entry, set on its own. */
export const panelMenuSubButtonDefault = defineScenario({
    of: PanelMenuSubButton,
    name: "default",
    description: t`A notebook's nested section entry, set on its own.`,
    layout: "fullscreen",
    render: (properties) => (
        <PanelContent>
            <PanelMenu>
                <PanelMenuItem>
                    <PanelMenuButton href="/trips">Trips</PanelMenuButton>
                    <PanelMenuSub>
                        <PanelMenuSubItem>
                            <PanelMenuSubButton href="/trips/lisbon" {...properties}>
                                Lisbon
                            </PanelMenuSubButton>
                        </PanelMenuSubItem>
                    </PanelMenuSub>
                </PanelMenuItem>
            </PanelMenu>
        </PanelContent>
    ),
});
