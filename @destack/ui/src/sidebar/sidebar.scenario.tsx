import * as style from "@destack/style";
import notebookIcon from "@destack/icon/phosphor/notebook";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { color, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { Separator } from "../separator/index.ts";
import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarInset,
    SidebarMenu,
    SidebarMenuBadge,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarMenuSub,
    SidebarMenuSubButton,
    SidebarMenuSubItem,
    SidebarProvider,
    SidebarRail,
    SidebarTrigger,
} from "./sidebar.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The header and page of the inset beside the sidebar, after shadcn/ui's sidebar demo. */
const styles = style.create({
    header: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        height: size[4],
        paddingInline: space[4],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    separator: {
        alignSelf: "center",
        height: space[4],
    },
    title: {
        fontWeight: weight.medium,
    },
    page: {
        padding: space[4],
        color: color.mutedForeground,
    },
});
/** An app's sidebar of notebooks beside its main content. */
export const sidebarNotebooks = defineScenario({
    of: Sidebar,
    name: "notebooks",
    description: t`An app's sidebar of notebooks beside its main content.`,
    layout: "fullscreen",
    render: (properties) => (
        <SidebarProvider>
            <Sidebar {...properties}>
                <SidebarHeader>Notes</SidebarHeader>
                <SidebarContent>
                    <SidebarGroup>
                        <SidebarGroupLabel>Notebooks</SidebarGroupLabel>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton href="/trips" active>
                                    <Icon icon={notebookIcon} />
                                    Trips
                                </SidebarMenuButton>
                                <SidebarMenuBadge>12</SidebarMenuBadge>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroup>
                </SidebarContent>
                <SidebarFooter>Ada Lovelace</SidebarFooter>
                <SidebarRail />
            </Sidebar>
            <SidebarInset>
                <header {...style.attrs(styles.header)}>
                    <SidebarTrigger />
                    <Separator orientation="vertical" xstyle={styles.separator} />
                    <span {...style.attrs(text.sm, styles.title)}>Trips</span>
                </header>
                <div {...style.attrs(text.sm, styles.page)}>
                    12 notes from Lisbon, Porto and Madeira.
                </div>
            </SidebarInset>
        </SidebarProvider>
    ),
    when: [
        {
            set: {
                collapsible: "icon",
            },
        },
    ],
});

/** An app's sidebar of notebooks collapsed to its icons beside its main content. */
export const sidebarNotebooksCollapsed = defineScenario({
    of: Sidebar,
    name: "notebooksCollapsed",
    description: t`An app's sidebar of notebooks collapsed to its icons beside its main content.`,
    layout: "fullscreen",
    render: (properties) => (
        <SidebarProvider defaultOpen={false}>
            <Sidebar {...properties}>
                <SidebarHeader>Notes</SidebarHeader>
                <SidebarContent>
                    <SidebarGroup>
                        <SidebarGroupLabel>Notebooks</SidebarGroupLabel>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton href="/trips" active>
                                    <Icon icon={notebookIcon} />
                                    Trips
                                </SidebarMenuButton>
                                <SidebarMenuBadge>12</SidebarMenuBadge>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroup>
                </SidebarContent>
                <SidebarFooter>Ada Lovelace</SidebarFooter>
                <SidebarRail />
            </Sidebar>
            <SidebarInset>
                <header {...style.attrs(styles.header)}>
                    <SidebarTrigger />
                    <Separator orientation="vertical" xstyle={styles.separator} />
                    <span {...style.attrs(text.sm, styles.title)}>Trips</span>
                </header>
                <div {...style.attrs(text.sm, styles.page)}>
                    12 notes from Lisbon, Porto and Madeira.
                </div>
            </SidebarInset>
        </SidebarProvider>
    ),
    when: [
        {
            set: {
                collapsible: "icon",
            },
        },
    ],
});

/** A sidebar's notebook entry, set on its own. */
export const sidebarMenuButtonDefault = defineScenario({
    of: SidebarMenuButton,
    name: "default",
    description: t`A sidebar's notebook entry, set on its own.`,
    layout: "fullscreen",
    render: (properties) => (
        <SidebarProvider>
            <Sidebar>
                <SidebarContent>
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <SidebarMenuButton href="/trips" {...properties}>
                                <Icon icon={notebookIcon} />
                                Trips
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    </SidebarMenu>
                </SidebarContent>
            </Sidebar>
        </SidebarProvider>
    ),
});

/** A notebook's nested section entry, set on its own. */
export const sidebarMenuSubButtonDefault = defineScenario({
    of: SidebarMenuSubButton,
    name: "default",
    description: t`A notebook's nested section entry, set on its own.`,
    layout: "fullscreen",
    render: (properties) => (
        <SidebarProvider>
            <Sidebar>
                <SidebarContent>
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <SidebarMenuButton href="/trips">Trips</SidebarMenuButton>
                            <SidebarMenuSub>
                                <SidebarMenuSubItem>
                                    <SidebarMenuSubButton href="/trips/lisbon" {...properties}>
                                        Lisbon
                                    </SidebarMenuSubButton>
                                </SidebarMenuSubItem>
                            </SidebarMenuSub>
                        </SidebarMenuItem>
                    </SidebarMenu>
                </SidebarContent>
            </Sidebar>
        </SidebarProvider>
    ),
});

/** Collapse and expand the sidebar with its shortcut. */
export const sidebarToggleWithShortcut = defineScenario({
    of: Sidebar,
    interaction: viewInteraction,
    name: "toggleWithShortcut",
    description: t`Collapse and expand the sidebar with its keys.`,
    from: sidebarNotebooks,
    parameters: {},
    when: [
        {
            press: "Control+b",
            then: [
                {
                    state: "expanded",
                    of: { role: "button", name: "Toggle sidebar", nth: 1 },
                    is: false,
                },
            ],
        },
        {
            press: "Control+b",
            then: [
                {
                    state: "expanded",
                    of: { role: "button", name: "Toggle sidebar", nth: 1 },
                    is: true,
                },
            ],
        },
    ],
});

/** The sidebar's rail along its page-facing edge. */
const rail = { css: "[data-slot=sidebar-rail]" };

/** Widen the sidebar by its rail, collapse it past its narrowest, and click it open again. */
export const sidebarResizeWithRail = defineScenario({
    of: Sidebar,
    interaction: viewInteraction,
    name: "resizeWithRail",
    description: t`Drag the rail to widen the sidebar, drag it past its narrowest to collapse it, and click it open.`,
    from: sidebarNotebooks,
    parameters: {},
    when: [
        { pointerMove: rail, position: { x: 8, y: 200 } },
        { pointerDown: {} },
        { pointerMove: rail, position: { x: 108, y: 200 } },
        { pointerUp: {} },
        { pointerMove: rail, position: { x: 8, y: 200 } },
        { pointerDown: {} },
        { pointerMove: rail, position: { x: -400, y: 200 } },
        { pointerUp: {} },
        { click: rail },
    ],
});
