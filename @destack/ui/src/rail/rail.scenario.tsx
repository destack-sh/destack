import { Failure } from "@destack/error";
import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import { Emblem } from "../emblem/index.ts";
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
import { Mark } from "../mark/index.ts";
import { sync } from "../status/sync.tsx";
import { For, type StatusContent } from "@destack/view";
import {
    Rail,
    RailBadge,
    RailContent,
    RailFooter,
    RailGroup,
    RailGroupContent,
    RailGroupMark,
    RailGroupTrigger,
    RailHeader,
    RailItem,
    RailList,
    RailSeparator,
    RailSkeleton,
    RailStatus,
    RailStatusItem,
    RailTile,
} from "./rail.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A space's apps down a rail, its tasks shown. */
export const railApps = defineScenario({
    of: Rail,
    name: "apps",
    render: () => (
        <Rail aria-label="Apps">
            <RailHeader>
                <RailItem aria-label="@example">
                    <Avatar shape="square" size="lg" color="blue">
                        <AvatarFallback>E</AvatarFallback>
                    </Avatar>
                </RailItem>
            </RailHeader>
            <RailContent>
                <RailItem aria-label="Home">
                    <Mark variant="tile" />
                </RailItem>
                <RailItem aria-label="Tasks" active color="green">
                    <Emblem icon="square-check" />
                </RailItem>
                <RailItem aria-label="Pages" color="yellow">
                    <Emblem icon="files" />
                </RailItem>
                <RailItem aria-label="Canvas" color="purple">
                    <Emblem icon="palette" />
                </RailItem>
                <RailItem aria-label="Calendar" color="red">
                    <Emblem icon="calendar" />
                </RailItem>
                <RailItem aria-label="Money" color="brown">
                    <Emblem icon="piggy-bank" />
                </RailItem>
            </RailContent>
        </Rail>
    ),
});

/** A rail while its places load: a tile for the person's own space, then two for the rest. */
export const railLoading = defineScenario({
    of: Rail,
    interaction: viewInteraction,
    name: "loading",
    render: () => (
        <Rail aria-label="Spaces and apps">
            <RailContent>
                <RailSkeleton />
                <RailSeparator />
                <RailSkeleton />
                <RailSkeleton />
            </RailContent>
        </Rail>
    ),
    then: [{ count: { css: "[data-slot=rail-skeleton]" }, is: 3 }],
});

/** A rail whose places the space refuses. */
export const railRefused = defineScenario({
    of: Rail,
    interaction: viewInteraction,
    name: "refused",
    render: () => (
        <Rail aria-label="Spaces and apps">
            <Refused />
        </Rail>
    ),
    then: [{ count: { role: "alert", within: { role: "navigation" } }, is: 1 }],
});

/** A person's rail across spaces: their own space open, another space, an app and two groups. */
export const railSpaces = defineScenario({
    of: Rail,
    name: "spaces",
    render: () => (
        <Rail aria-label="Spaces and apps">
            <RailContent>
                {/* Own space under Destack's mark, its apps below it */}
                <RailTile>
                    <RailItem aria-label="Your space" badge={{ count: 3, isUrgent: true }}>
                        <Mark variant="tile" />
                    </RailItem>
                </RailTile>
                <RailList>
                    <RailItem aria-label="Tasks" active color="green">
                        <Emblem icon="square-check" />
                    </RailItem>
                    <RailItem
                        aria-label="Pages"
                        badge={{ count: 0, isUrgent: false }}
                        color="yellow"
                    >
                        <Emblem icon="files" />
                    </RailItem>
                </RailList>
                <RailSeparator />

                {/* Another space, closed to its tile */}
                <RailTile>
                    <RailItem aria-label="@example">
                        <Avatar shape="square" size="lg" color="green">
                            <AvatarFallback>E</AvatarFallback>
                        </Avatar>
                    </RailItem>
                </RailTile>

                {/* An app pinned apart from its space, wearing the space's badge */}
                <RailTile>
                    <RailItem aria-label="Calendar in @example" color="red">
                        <Emblem icon="calendar" />
                    </RailItem>
                    <RailBadge>
                        <Avatar shape="square" size="xs" color="green">
                            <AvatarFallback>E</AvatarFallback>
                        </Avatar>
                    </RailBadge>
                </RailTile>

                {/* A closed group, its apps' marks on its tile */}
                <RailGroup isOpen={false} color="orange">
                    <RailGroupTrigger aria-label="Writing" badge={{ count: 1, isUrgent: false }}>
                        <RailGroupMark color="yellow">
                            <Icon icon="files" />
                        </RailGroupMark>
                        <RailGroupMark color="purple">
                            <Icon icon="piano" />
                        </RailGroupMark>
                        <RailGroupMark color="blue">
                            <Icon icon="messages-square" />
                        </RailGroupMark>
                    </RailGroupTrigger>
                    <RailGroupContent>
                        <RailList>
                            <RailItem aria-label="Pages" color="yellow">
                                <Emblem icon="files" />
                            </RailItem>
                        </RailList>
                    </RailGroupContent>
                </RailGroup>

                {/* An open group, its apps below its tile */}
                <RailGroup isOpen color="purple">
                    <RailGroupTrigger aria-label="Music" />
                    <RailGroupContent>
                        <RailList>
                            <RailItem aria-label="Piano" color="purple">
                                <Emblem icon="piano" />
                            </RailItem>
                            <RailItem aria-label="Chat" color="blue">
                                <Emblem icon="messages-square" />
                            </RailItem>
                        </RailList>
                    </RailGroupContent>
                </RailGroup>

                {/* Adding an app */}
                <RailItem aria-label="Add an app">
                    <Icon icon="plus" />
                </RailItem>
            </RailContent>
            <RailFooter>
                <RailItem aria-label="Account">
                    <Avatar size="sm" color="cyan">
                        <AvatarFallback>F</AvatarFallback>
                    </Avatar>
                </RailItem>
            </RailFooter>
        </Rail>
    ),
});

/** A space's rail: its apps, Home counting what needs the person, and settings at its foot. */
export const railCounts = defineScenario({
    of: Rail,
    name: "counts",
    render: () => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Home" badge={{ count: 3, isUrgent: true }}>
                    <Icon icon="house" />
                </RailItem>
                <RailItem aria-label="Tasks" active color="green">
                    <Emblem icon="square-check" />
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
    layout: "fullscreen",
    render: () => (
        <Shell layout={ShellLayout.of()} onLayoutChange={() => undefined}>
            {/* Apps */}
            <Rail aria-label="Apps">
                <RailContent>
                    <RailItem aria-label="Home">
                        <Icon icon="house" />
                    </RailItem>
                    <RailItem aria-label="Tasks" active color="green">
                        <Emblem icon="square-check" />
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
    from: railBesideSidebar,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Pages" } },
        { wait: 1000, then: [{ count: { role: "tooltip", name: "Pages" }, is: 1 }] },
    ],
});

/** Fail as a space refusing a rail's places does. */
function Refused(): never {
    throw Failure.error(Failure.http("FORBIDDEN", "refused"));
}

/** Describe a status as its tile shows it, toned and under way as asked. */
function entry(text: string, tone: "warning" | "danger" | undefined, isWorking: boolean) {
    return sync.entry(
        {
            text,
            ...(tone === undefined ? {} : { tone }),
            ...(isWorking ? { progress: "indeterminate" as const } : {}),
        },
        () => "Sync",
    );
}

/** Tiles with a status dot: a warning, a failure, work under way, and the person offline. */
export const railStatuses = defineScenario({
    of: RailStatus,
    name: "statuses",
    render: () => {
        return (
            <Rail aria-label="Apps">
                <RailContent>
                    <RailTile>
                        <RailItem aria-label="Tasks" color="green">
                            <Emblem icon="square-check" />
                        </RailItem>
                        <RailStatus entries={[entry("Waiting for approval", "warning", false)]}>
                            Waiting for approval
                        </RailStatus>
                    </RailTile>
                    <RailTile>
                        <RailItem aria-label="Pages" color="yellow">
                            <Emblem icon="files" />
                        </RailItem>
                        <RailStatus entries={[entry("Failed to install", "danger", false)]}>
                            Failed to install
                        </RailStatus>
                    </RailTile>
                    <RailTile>
                        <RailItem aria-label="Canvas" color="purple">
                            <Emblem icon="palette" />
                        </RailItem>
                        <RailStatus entries={[entry("Installing", undefined, true)]}>
                            Installing
                        </RailStatus>
                    </RailTile>
                </RailContent>
                <RailFooter>
                    <RailTile>
                        <RailItem aria-label="Account">
                            <Avatar shape="square" size="lg" color="green">
                                <AvatarFallback>F</AvatarFallback>
                            </Avatar>
                        </RailItem>
                        <RailStatus entries={[entry("Offline", "warning", false)]}>
                            Offline
                        </RailStatus>
                    </RailTile>
                </RailFooter>
            </Rail>
        );
    },
});

/** What a shell's status tile shows, one tile for each. */
const SHELL_STATUSES: readonly StatusContent[] = [
    { text: "Offline", icon: "plug", tone: "warning" },
    { text: "Connecting", icon: "satellite-dish", progress: "indeterminate" },
    { text: "2 changes not saved", icon: "siren", tone: "danger" },
    { text: "Reload to update Tasks", icon: "gift", tone: "success" },
];

/** A shell's status tile in each state, as an emblem in the color of the tone. */
export const railStatusItems = defineScenario({
    of: RailStatusItem,
    interaction: viewInteraction,
    name: "items",
    render: () => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Tasks" color="purple">
                    <Emblem icon="square-check" />
                </RailItem>
            </RailContent>
            <RailFooter>
                <For each={SHELL_STATUSES}>
                    {(content) => (
                        <RailStatusItem entries={[sync.entry(content, () => "Sync")]}>
                            {content.text}
                        </RailStatusItem>
                    )}
                </For>
            </RailFooter>
        </Rail>
    ),
    when: [
        {
            click: { role: "button", name: "2 changes not saved" },
            then: [{ count: { role: "dialog" }, is: 1 }],
        },
    ],
});
