import checkSquare from "@destack/icon/phosphor/check-square";
import house from "@destack/icon/phosphor/house";
import notebook from "@destack/icon/phosphor/notebook";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import { Empty, EmptyHeader, EmptyTitle } from "../empty/index.ts";
import { Icon } from "../icon/index.ts";
import { Rail, RailContent, RailFooter, RailHeader, RailItem } from "../rail/index.ts";
import { StatusBar, StatusBarGroup, StatusBarItem } from "../status-bar/index.ts";
import { Shell, ShellContent } from "./shell.tsx";

/** A space's frame: its apps down the rail, the shown app beside, and its statuses under it. */
export const shellSpace = defineScenario({
    of: Shell,
    name: "space",
    description: t`A space's frame: its apps down the rail, the shown app beside, and its statuses under it.`,
    layout: "fullscreen",
    render: () => (
        <Shell>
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
                        <Icon icon={house} />
                    </RailItem>
                    <RailItem aria-label="Tasks" active>
                        <Icon icon={checkSquare} />
                    </RailItem>
                    <RailItem aria-label="Pages">
                        <Icon icon={notebook} />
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

            {/* Shown app */}
            <ShellContent>
                <Empty>
                    <EmptyHeader>
                        <EmptyTitle>Tasks</EmptyTitle>
                    </EmptyHeader>
                </Empty>
            </ShellContent>

            {/* Statuses */}
            <StatusBar aria-label="Status">
                <StatusBarGroup>
                    <StatusBarItem priority={10}>Synced</StatusBarItem>
                </StatusBarGroup>
            </StatusBar>
        </Shell>
    ),
});
