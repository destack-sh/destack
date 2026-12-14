import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import { Icon } from "../icon/index.ts";
import {
    PanelContent,
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuButton,
    PanelMenuItem,
} from "../panel/index.ts";
import { Shell, ShellContent, ShellStart } from "../shell/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { Rail, RailContent, RailFooter, RailHeader, RailItem } from "./rail.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A space's apps down a rail, its tasks shown. */
export const railApps = defineScenario({
    of: Rail,
    name: "apps",
    description: t`A space's apps down a rail, its tasks shown.`,
    render: () => (
        <Rail aria-label="Apps">
            <RailHeader>
                <RailItem aria-label="@example">
                    <Avatar shape="square">
                        <AvatarFallback>E</AvatarFallback>
                    </Avatar>
                </RailItem>
            </RailHeader>
            <RailContent>
                <RailItem aria-label="Home">
                    <Icon icon="house" />
                </RailItem>
                <RailItem aria-label="Tasks" active>
                    <Icon icon="square-check" />
                </RailItem>
                <RailItem aria-label="Pages">
                    <Icon icon="notebook" />
                </RailItem>
            </RailContent>
        </Rail>
    ),
});

/** A space's rail: its apps, Home counting what needs the person, and settings at its foot. */
export const railCounted = defineScenario({
    of: Rail,
    name: "counted",
    description: t`A space's rail with what needs the person counted on Home, and settings at its foot.`,
    render: () => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Home" count={3}>
                    <Icon icon="house" />
                </RailItem>
                <RailItem aria-label="Tasks" active>
                    <Icon icon="square-check" />
                </RailItem>
            </RailContent>
            <RailFooter>
                <RailItem aria-label="Settings">
                    <Icon icon="settings" />
                </RailItem>
            </RailFooter>
        </Rail>
    ),
});

/** A space's apps down a rail, beside the shown app's places in a sidebar. */
export const railBesideSidebar = defineScenario({
    of: Rail,
    name: "besideSidebar",
    description: t`A space's apps down a rail, beside the shown app's places in a sidebar.`,
    layout: "fullscreen",
    render: () => (
        <Shell layout={ShellLayout.of()} onLayoutChange={() => undefined}>
            {/* Apps */}
            <Rail aria-label="Apps">
                <RailContent>
                    <RailItem aria-label="Home">
                        <Icon icon="house" />
                    </RailItem>
                    <RailItem aria-label="Tasks" active>
                        <Icon icon="square-check" />
                    </RailItem>
                    <RailItem aria-label="Pages">
                        <Icon icon="notebook" />
                    </RailItem>
                </RailContent>
            </Rail>

            {/* Places of the shown app */}
            <ShellStart>
                <PanelContent>
                    <PanelGroup>
                        <PanelGroupLabel>Tasks</PanelGroupLabel>
                        <PanelMenu>
                            <PanelMenuItem>
                                <PanelMenuButton active>Active</PanelMenuButton>
                            </PanelMenuItem>
                            <PanelMenuItem>
                                <PanelMenuButton>Backlog</PanelMenuButton>
                            </PanelMenuItem>
                            <PanelMenuItem>
                                <PanelMenuButton>All tasks</PanelMenuButton>
                            </PanelMenuItem>
                        </PanelMenu>
                    </PanelGroup>
                </PanelContent>
            </ShellStart>
            <ShellContent />
        </Shell>
    ),
});

/** Hover an app on the rail to read its name in a hint. */
export const railHintName = defineScenario({
    of: Rail,
    interaction: viewInteraction,
    name: "hintName",
    description: t`Hover an app on the rail to read its name in a hint.`,
    from: railBesideSidebar,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Pages" } },
        { wait: 1000, then: [{ count: { role: "tooltip", name: "Pages" }, is: 1 }] },
    ],
});
