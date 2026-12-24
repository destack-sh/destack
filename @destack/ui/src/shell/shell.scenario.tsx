import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import * as style from "@destack/style";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../empty/index.ts";
import { Icon } from "../icon/index.ts";
import { Rail, RailContent, RailFooter, RailHeader, RailItem } from "../rail/index.ts";
import { createSignal, type JSX } from "@destack/view";
import { Header, HeaderIcon, HeaderTitle } from "../header/index.ts";
import {
    PanelContent,
    PanelGroup,
    PanelMenu,
    PanelMenuButton,
    PanelMenuItem,
} from "../panel/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { ShellMap, ShellMapRegion } from "./map.tsx";
import { ShellBar, ShellBarAction, ShellBarItem } from "./bar.tsx";
import { Shell, ShellContent, ShellEnd, ShellStart, useShell } from "./shell.tsx";

/** The width of the map of the panels, as wide as a menu. */
const MAP_WIDTH = "12rem";

/** The styles of the space's frame. */
const styles = style.create({
    map: {
        inlineSize: MAP_WIDTH,
    },
});

/** A space's frame: its apps down the rail, the shown app beside, and its statuses under it. */
export const shellSpace = defineScenario({
    of: Shell,
    name: "space",
    layout: "fullscreen",
    render: () => <SpaceFrame />,
});

/** Render a space's frame with its rail, panels, statuses and the given app. */
export function SpaceFrame(properties: { readonly children?: JSX.Element }): JSX.Element {
    // store the person's arrangement of the panels
    const [layout, setLayout] = createSignal(ShellLayout.of());

    return (
        <Shell layout={layout()} onLayoutChange={setLayout}>
            {/* Space and its apps */}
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
                <RailFooter>
                    <RailItem aria-label="Ada">
                        <Avatar>
                            <AvatarFallback>A</AvatarFallback>
                        </Avatar>
                    </RailItem>
                </RailFooter>
            </Rail>

            {/* Panels around the shown app */}
            <ShellStart aria-label="Projects">
                <Header>
                    <HeaderIcon>
                        <Icon icon="folder" />
                    </HeaderIcon>
                    <HeaderTitle>Projects</HeaderTitle>
                </Header>
                <PanelContent>
                    <PanelGroup>
                        <PanelMenu>
                            <PanelMenuItem>
                                <PanelMenuButton href="/inbox">
                                    <Icon icon="inbox" />
                                    Inbox
                                </PanelMenuButton>
                            </PanelMenuItem>
                            <PanelMenuItem>
                                <PanelMenuButton href="/today" active>
                                    <Icon icon="calendar" />
                                    Today
                                </PanelMenuButton>
                            </PanelMenuItem>
                            <PanelMenuItem>
                                <PanelMenuButton href="/projects">
                                    <Icon icon="folder" />
                                    Projects
                                </PanelMenuButton>
                            </PanelMenuItem>
                        </PanelMenu>
                    </PanelGroup>
                </PanelContent>
            </ShellStart>
            <ShellEnd aria-label="Details">
                <Header>
                    <HeaderTitle>Details</HeaderTitle>
                </Header>
            </ShellEnd>

            {/* Shown app */}
            <ShellContent>{properties.children ?? <SpaceStart />}</ShellContent>

            {/* Bar on a phone */}
            <SpaceBar />
        </Shell>
    );
}

/** Render an app with nothing in it but the map of the panels. */
function SpaceStart(): JSX.Element {
    return (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyTitle>Tasks</EmptyTitle>
            </EmptyHeader>

            {/* Map of the panels, each folded and unfolded */}
            <EmptyContent>
                <ShellMap aria-label="Panels" xstyle={styles.map}>
                    <ShellMapRegion region="start" aria-label="Projects" />
                    <ShellMapRegion region="end" aria-label="Details" />
                </ShellMap>
            </EmptyContent>
        </Empty>
    );
}

/** Render the space's bar: its apps, the search, a new object and the inbox. */
function SpaceBar(): JSX.Element {
    const shell = useShell();

    return (
        <ShellBar aria-label="Space">
            <ShellBarItem aria-label="Apps" onClick={() => shell.toggle("start")}>
                <Icon icon="layout-grid" />
            </ShellBarItem>
            <ShellBarItem aria-label="Search">
                <Icon icon="search" />
            </ShellBarItem>
            <ShellBarAction aria-label="New task">
                <Icon icon="plus" />
            </ShellBarAction>
            <ShellBarItem aria-label="Inbox" href="/inbox" active>
                <Icon icon="inbox" />
            </ShellBarItem>
        </ShellBar>
    );
}
