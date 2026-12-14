import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import * as style from "@destack/style";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../empty/index.ts";
import { Icon } from "../icon/index.ts";
import { Rail, RailContent, RailFooter, RailHeader, RailItem } from "../rail/index.ts";
import { createSignal } from "@destack/view";
import { Header, HeaderTitle } from "../header/index.ts";
import { StatusBar, StatusBarGroup, StatusBarItem } from "../status-bar/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { ShellMap, ShellMapRegion } from "./map.tsx";
import { Shell, ShellBottom, ShellContent, ShellEnd, ShellStart, ShellToggle } from "./shell.tsx";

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
    description: t`A space's frame: its apps down the rail, the shown app beside, and its statuses under it.`,
    layout: "fullscreen",
    render: () => {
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
                        <HeaderTitle>Projects</HeaderTitle>
                    </Header>
                </ShellStart>
                <ShellEnd aria-label="Details">
                    <Header>
                        <HeaderTitle>Details</HeaderTitle>
                    </Header>
                </ShellEnd>
                <ShellBottom aria-label="Activity">
                    <Header>
                        <HeaderTitle>Activity</HeaderTitle>
                    </Header>
                </ShellBottom>

                {/* Shown app */}
                <ShellContent>
                    <Empty>
                        <EmptyHeader>
                            <EmptyTitle>Tasks</EmptyTitle>
                        </EmptyHeader>

                        {/* Map of the panels, each stepped on and off */}
                        <EmptyContent>
                            <ShellMap aria-label="Panels" xstyle={styles.map}>
                                <ShellMapRegion region="start" aria-label="Projects" />
                                <ShellMapRegion region="bottom" aria-label="Activity" />
                                <ShellMapRegion region="end" aria-label="Details" />
                            </ShellMap>
                        </EmptyContent>
                    </Empty>
                </ShellContent>

                {/* Statuses */}
                <StatusBar aria-label="Status">
                    <StatusBarGroup>
                        <ShellToggle
                            region="start"
                            priority={20}
                            label="Projects"
                            aria-label="Projects"
                        />
                        <StatusBarItem priority={10}>Synced</StatusBarItem>
                    </StatusBarGroup>
                    <StatusBarGroup>
                        <ShellToggle
                            region="bottom"
                            priority={20}
                            label="Activity"
                            aria-label="Activity"
                        />
                        <ShellToggle
                            region="end"
                            priority={20}
                            label="Details"
                            aria-label="Details"
                        />
                    </StatusBarGroup>
                </StatusBar>
            </Shell>
        );
    },
});
