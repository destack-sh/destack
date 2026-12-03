import checkSquare from "@destack/icon/phosphor/check-square";
import house from "@destack/icon/phosphor/house";
import notebook from "@destack/icon/phosphor/notebook";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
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
import { Rail, RailContent, RailItem } from "./rail.tsx";

/** A space's apps down a rail, its tasks shown. */
export const railApps = defineScenario({
    of: Rail,
    name: "apps",
    description: t`A space's apps down a rail, its tasks shown.`,
    render: () => (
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
