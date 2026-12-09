import checkSquare from "@destack/icon/phosphor/check-square";
import gear from "@destack/icon/phosphor/gear";
import house from "@destack/icon/phosphor/house";
import notebook from "@destack/icon/phosphor/notebook";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Sidebar,
    SidebarContent,
    SidebarGroup,
    SidebarGroupLabel,
    SidebarInset,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarProvider,
} from "../sidebar/index.ts";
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
                    <Icon icon={house} />
                </RailItem>
                <RailItem aria-label="Tasks" active>
                    <Icon icon={checkSquare} />
                </RailItem>
                <RailItem aria-label="Pages">
                    <Icon icon={notebook} />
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
                    <Icon icon={house} />
                </RailItem>
                <RailItem aria-label="Tasks" active>
                    <Icon icon={checkSquare} />
                </RailItem>
            </RailContent>
            <RailFooter>
                <RailItem aria-label="Settings">
                    <Icon icon={gear} />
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
        <SidebarProvider>
            {/* Apps */}
            <Rail aria-label="Apps">
                <RailContent>
                    <RailItem aria-label="Home">
                        <Icon icon={house} />
                    </RailItem>
                    <RailItem aria-label="Tasks" active>
                        <Icon icon={checkSquare} />
                    </RailItem>
                    <RailItem aria-label="Pages">
                        <Icon icon={notebook} />
                    </RailItem>
                </RailContent>
            </Rail>

            {/* Places of the shown app */}
            <Sidebar>
                <SidebarContent>
                    <SidebarGroup>
                        <SidebarGroupLabel>Tasks</SidebarGroupLabel>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton active>Active</SidebarMenuButton>
                            </SidebarMenuItem>
                            <SidebarMenuItem>
                                <SidebarMenuButton>Backlog</SidebarMenuButton>
                            </SidebarMenuItem>
                            <SidebarMenuItem>
                                <SidebarMenuButton>All tasks</SidebarMenuButton>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroup>
                </SidebarContent>
            </Sidebar>
            <SidebarInset />
        </SidebarProvider>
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
