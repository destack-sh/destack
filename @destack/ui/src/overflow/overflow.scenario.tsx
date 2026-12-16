import { defineScenario, type PropertiesOf } from "@destack/scenario";
import { For, type JSX } from "@destack/view";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "../breadcrumb/index.ts";
import { Badge } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import { DropdownMenuItem } from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Menubar,
    MenubarContent,
    MenubarItem,
    MenubarMenu,
    MenubarTrigger,
} from "../menubar/index.ts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../tabs/index.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../toolbar/index.ts";
import {
    Overflow,
    OverflowItem,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "./index.ts";
import { viewInteraction } from "@destack/view/scenario";

/** The views of a project. */
const VIEWS = ["Overview", "Roadmap", "Issues", "Releases", "Members", "Billing", "Settings"];

/** A project's views, the ones that do not fit in a menu. */
export const overflowTabs = defineScenario({
    of: Overflow,
    name: "tabs",
    render: (properties) => (
        <Tabs defaultValue="Overview">
            <Overflow {...properties}>
                <TabsList aria-label="Project" variant="line">
                    <For each={VIEWS}>
                        {(view) => <TabsTrigger value={view}>{view}</TabsTrigger>}
                    </For>
                </TabsList>
                <OverflowMenu />
            </Overflow>
            <For each={VIEWS}>{(view) => <TabsContent value={view}>{view}</TabsContent>}</For>
        </Tabs>
    ),
});

/** A project's views in a narrow column. */
export const overflowNarrow = defineScenario({
    of: Overflow,
    name: "narrow",
    render: (properties) => (
        <div style={{ width: "320px" }}>
            <Tabs defaultValue="Overview">
                <Overflow {...properties}>
                    <TabsList aria-label="Project" variant="line">
                        <For each={VIEWS}>
                            {(view) => <TabsTrigger value={view}>{view}</TabsTrigger>}
                        </For>
                    </TabsList>
                    <OverflowMenu />
                </Overflow>
                <For each={VIEWS}>{(view) => <TabsContent value={view}>{view}</TabsContent>}</For>
            </Tabs>
        </div>
    ),
});

/** The pages above a page, the middle ones in a menu where they do not fit. */
export const overflowBreadcrumb = defineScenario({
    of: Overflow,
    name: "breadcrumb",
    render: (properties) => (
        <Breadcrumb>
            <Overflow {...properties}>
                <BreadcrumbList>
                    <BreadcrumbItem>
                        <BreadcrumbLink href="#home">Home</BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <OverflowMenu>
                            <OverflowMenuTrigger isIconOnly size="sm" />
                            <OverflowMenuContent />
                        </OverflowMenu>
                    </BreadcrumbItem>
                    <For each={["Notebooks", "Trips", "Portugal", "Lisbon"]}>
                        {(page) => (
                            <>
                                <BreadcrumbSeparator />
                                <BreadcrumbItem>
                                    <BreadcrumbLink href={`#${page}`}>{page}</BreadcrumbLink>
                                </BreadcrumbItem>
                            </>
                        )}
                    </For>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem>
                        <BreadcrumbPage>Day two</BreadcrumbPage>
                    </BreadcrumbItem>
                </BreadcrumbList>
            </Overflow>
        </Breadcrumb>
    ),
});

/** What a toolbar's buttons do, the last groups hiding first. */
const COMMANDS = [
    [
        ["Bold", "letter-b"],
        ["Italic", "italic"],
        ["Underline", "underline"],
    ],
    [
        ["Bullets", "list"],
        ["Numbers", "list-ordered"],
    ],
    [
        ["Link", "link"],
        ["Image", "image"],
        ["Code", "code"],
    ],
] as const;

/** A toolbar whose buttons hide by their priority. */
export const overflowToolbar = defineScenario({
    of: Overflow,
    name: "toolbar",
    render: (properties) => (
        <Toolbar aria-label="Format">
            <Overflow {...properties}>
                <For each={COMMANDS}>
                    {(group, index) => (
                        <>
                            {index() > 0 ? <ToolbarSeparator /> : undefined}
                            <For each={group}>
                                {([label, icon]) => (
                                    <ToolbarButton aria-label={label}>
                                        <Icon icon={icon} />
                                    </ToolbarButton>
                                )}
                            </For>
                        </>
                    )}
                </For>
                <OverflowMenu />
                <OverflowItem priority={Infinity}>
                    <Button>Send</Button>
                </OverflowItem>
            </Overflow>
        </Toolbar>
    ),
});

/** An app's menus, the ones that do not fit in one more. */
export const overflowMenubar = defineScenario({
    of: Overflow,
    name: "menubar",
    render: (properties) => (
        <Overflow {...properties}>
            <Menubar>
                <For each={["File", "Edit", "Selection", "View", "Go", "Run", "Terminal", "Help"]}>
                    {(menu) => (
                        <MenubarMenu>
                            <MenubarTrigger>{menu}</MenubarTrigger>
                            <MenubarContent>
                                <MenubarItem>{`${menu} one`}</MenubarItem>
                                <MenubarItem>{`${menu} two`}</MenubarItem>
                            </MenubarContent>
                        </MenubarMenu>
                    )}
                </For>
            </Menubar>
            <OverflowMenu />
        </Overflow>
    ),
});

/** Anything in a row, with a trigger and a menu of its own. */
export const overflowCustom = defineScenario({
    of: Overflow,
    name: "custom",
    render: (properties) => <Labels {...properties} />,
});

/** Render the labels of an issue, counting those that do not fit. */
function Labels(properties: PropertiesOf<typeof Overflow>): JSX.Element {
    return (
        <Overflow {...properties}>
            <For each={["bug", "design", "accessibility", "timeline", "keyboard", "browser"]}>
                {(label) => (
                    <OverflowItem>
                        <Badge variant="soft" color="gray">
                            {label}
                        </Badge>
                    </OverflowItem>
                )}
            </For>
            <OverflowMenu>
                <OverflowMenuTrigger size="sm">More</OverflowMenuTrigger>
                <OverflowMenuContent>
                    {(entry) => <DropdownMenuItem>{entry.label()}</DropdownMenuItem>}
                </OverflowMenuContent>
            </OverflowMenu>
        </Overflow>
    );
}

/** The button that opens the menu of what does not fit. */
export const more = { css: "[data-slot=overflow-menu-trigger]" };

/** Show no menu where everything fits. */
export const overflowShowAll = defineScenario({
    of: Overflow,
    interaction: viewInteraction,
    name: "showAll",
    from: overflowTabs,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Overview" },
            then: [
                { count: { css: "[role=tab]:not([hidden])" }, is: 7 },
                { visible: more, is: false },
            ],
        },
    ],
});
