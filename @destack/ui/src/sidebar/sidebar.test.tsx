import { testSimulation } from "@destack/test/world";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { expect, onTestFinished, test } from "@destack/test";
import {
    Sidebar,
    SidebarContent,
    SidebarGroup,
    SidebarGroupLabel,
    SidebarInset,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarMenuSkeleton,
    SidebarProvider,
    SidebarTrigger,
} from "./index.ts";
import { createSignal, flush } from "@destack/view";
import { classes, render, stubPopovers } from "@destack/view/test";

/** Open a tab whose storage starts empty, removing its world once the test ends. */
function openTab(): BrowserEnvironment {
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());

    return new BrowserSimulation(simulation).environment("tab");
}

/** Render a page with a sidebar of notebooks, collapsing to its icons, in a tab. */
function drawPage(changes: boolean[], tab: BrowserEnvironment = openTab()): HTMLElement {
    return render(
        () => (
            <SidebarProvider onOpenChange={(open) => changes.push(open)}>
                <Sidebar collapsible="icon">
                    <SidebarContent>
                        <SidebarGroup>
                            <SidebarGroupLabel>Notebooks</SidebarGroupLabel>
                            <SidebarMenu>
                                <SidebarMenuItem>
                                    <SidebarMenuButton href="/trips" active tooltip="Trips">
                                        Trips
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                                <SidebarMenuItem>
                                    <SidebarMenuButton>New notebook</SidebarMenuButton>
                                </SidebarMenuItem>
                            </SidebarMenu>
                        </SidebarGroup>
                    </SidebarContent>
                </Sidebar>
                <SidebarInset>
                    <SidebarTrigger />
                </SidebarInset>
            </SidebarProvider>
        ),
        { environment: tab },
    ).container;
}

test("collapse by trigger", () => {
    const changes: boolean[] = [];
    const container = drawPage(changes);
    const sidebar = container.querySelector("[data-slot=sidebar]");
    const trigger = container.querySelector<HTMLElement>("[data-slot=sidebar-trigger]");
    const expanded = [
        sidebar?.hasAttribute("data-open"),
        trigger?.getAttribute("aria-expanded"),
        trigger?.getAttribute("aria-controls") === sidebar?.id,
    ];
    const width = classes(sidebar?.parentElement ?? container)[0];
    trigger?.click();
    flush();
    const collapsed = [
        sidebar?.hasAttribute("data-open"),
        sidebar?.getAttribute("data-collapsible"),
        trigger?.getAttribute("aria-expanded"),
    ];
    const isNarrower = classes(sidebar?.parentElement ?? container)[0] !== width;
    expect([expanded, collapsed, isNarrower, changes]).toEqual([
        [true, "true", true],
        [false, "icon", "false"],
        true,
        [false],
    ]);
});

test("render links or buttons", () => {
    const container = drawPage([]);
    const buttons = [...container.querySelectorAll("[data-slot=sidebar-menu-button]")].map(
        (button) =>
            [
                button.tagName,
                button.getAttribute("aria-current"),
                button.hasAttribute("data-active"),
            ].join(" "),
    );
    expect(buttons).toEqual(["A page true", "BUTTON  false"]);
});

test("take a given width", () => {
    // size the sidebar by a width kept elsewhere, then by the theme's again
    const [width, setWidth] = createSignal<number | undefined>(undefined);
    const { container } = render(() => (
        <SidebarProvider width={width()}>
            <Sidebar>
                <SidebarContent />
            </Sidebar>
        </SidebarProvider>
    ));
    flush();
    const sized = () =>
        classes(container.querySelector("[data-slot=sidebar]")?.parentElement ?? container)[0];
    const themed = sized();
    setWidth(300);
    flush();
    const given = sized();
    setWidth(undefined);
    flush();

    expect([given !== themed, sized() === themed]).toEqual([true, true]);
});

test("tooltip collapsed buttons", () => {
    stubPopovers();
    const container = drawPage([]);
    const link = container.querySelector<HTMLElement>("a[data-slot=sidebar-menu-button]");
    const tooltip = () => container.querySelector("[role=tooltip]");
    link?.dispatchEvent(new Event("pointerenter"));
    flush();
    const expanded = [link?.hasAttribute("aria-describedby"), tooltip()];
    link?.dispatchEvent(new Event("pointerleave"));
    container.querySelector<HTMLElement>("[data-slot=sidebar-trigger]")?.click();
    flush();
    link?.dispatchEvent(new Event("pointerenter"));
    flush();

    // an open sidebar shows no tooltip at all, a collapsed one names the entry by it
    expect([
        expanded,
        link?.getAttribute("aria-describedby") === tooltip()?.id,
        tooltip()?.hasAttribute("data-popover-open"),
        tooltip()?.textContent,
    ]).toEqual([[false, null], true, true, "Trips"]);
});

test("show loading rows", () => {
    const { container } = render(() => (
        <SidebarProvider>
            <SidebarMenuSkeleton showIcon />
        </SidebarProvider>
    ));
    expect(
        [...container.querySelectorAll("[data-slot=skeleton]")].map((skeleton) =>
            skeleton.getAttribute("data-sidebar"),
        ),
    ).toEqual(["menu-skeleton-icon", "menu-skeleton-text"]);
});

test("keep fixed sidebars on narrow screens", async () => {
    // render in a tab whose display matches the phone's narrow screen query
    await using simulation = testSimulation();
    const browsers = new BrowserSimulation(simulation, {
        media: { "(width < 48rem)": true },
    });
    const environment = browsers.environment("phone");

    // render one sidebar that cannot collapse and one that collapses off canvas
    const { container } = render(
        () => (
            <>
                <SidebarProvider>
                    <Sidebar collapsible="none">
                        <SidebarContent>Settings</SidebarContent>
                    </Sidebar>
                </SidebarProvider>
                <SidebarProvider>
                    <Sidebar collapsible="offcanvas">
                        <SidebarContent>Notebooks</SidebarContent>
                    </Sidebar>
                </SidebarProvider>
            </>
        ),
        { environment },
    );
    flush();

    // show the settings column in place, and the notebooks both in place, hidden by CSS on the phone, and as its sheet, empty until it opens
    expect(
        [...container.querySelectorAll("[data-slot=sidebar]")].map((sidebar) => [
            sidebar.textContent,
            sidebar.getAttribute("data-mobile"),
        ]),
    ).toEqual([
        ["Settings", null],
        ["Notebooks", null],
        ["", "true"],
    ]);
});
