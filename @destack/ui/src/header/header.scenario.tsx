import { type JSX, omit } from "@destack/view";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { Button } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Overflow,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "../overflow/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";
import {
    Header,
    HeaderActions,
    type HeaderElementProperties,
    HeaderIcon,
    HeaderTitle,
} from "./header.tsx";

/** The widths of the panes headers stand in. */
const styles = style.create({
    narrow: { inlineSize: "16rem" },
    wide: { inlineSize: "40rem" },
    pane: { inlineSize: "34rem" },
    column: { inlineSize: "22rem" },
});

/** A pane's header: the list it shows, then a button to add to it. */
export const headerPane = defineScenario({
    of: Header,
    name: "pane",
    layout: "padded",
    render: (properties) => (
        <Header {...properties}>
            <HeaderTitle>Launch notes</HeaderTitle>
            <HeaderActions>
                <Button variant="ghost" size="sm">
                    New note
                </Button>
            </HeaderActions>
        </Header>
    ),
});

/** A sidebar's header with the app's icon. */
export const headerIcon = defineScenario({
    of: Header,
    name: "icon",
    layout: "padded",
    render: (properties) => (
        <Header {...properties}>
            <HeaderIcon>
                <Icon icon="list-checks" />
            </HeaderIcon>
            <HeaderTitle>Tasks</HeaderTitle>
        </Header>
    ),
});

/** A header whose long title runs out of room, cut short before its actions. */
export const headerLongTitle = defineScenario({
    of: Header,
    name: "longTitle",
    layout: "padded",
    render: (properties) => (
        <div {...style.attrs(styles.narrow)}>
            <Header {...properties}>
                <HeaderTitle>Answers for the questions people ask most often</HeaderTitle>
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        Share
                    </Button>
                </HeaderActions>
            </Header>
        </div>
    ),
});

/** A list pane's header with more layouts and actions than its width fits. */
export const headerViews = defineScenario({
    of: Header,
    name: "layouts",
    layout: "padded",
    render: (properties) => <ViewsHeader {...properties} width="pane" />,
});

/** A list pane's header with room for the words of its main action. */
export const headerWide = defineScenario({
    of: Header,
    name: "wide",
    layout: "padded",
    render: (properties) => <ViewsHeader {...properties} width="wide" />,
});

/** A list pane's header in a column, too narrow for its layouts and actions. */
export const headerColumn = defineScenario({
    of: Header,
    name: "column",
    layout: "padded",
    render: (properties) => <ViewsHeader {...properties} width="column" />,
});

/** Render a list pane's header with its layouts and actions at a width. */
function ViewsHeader(
    properties: HeaderElementProperties & {
        /** The width of the pane it stands in. */
        readonly width: "wide" | "pane" | "column";
    },
): JSX.Element {
    return (
        <div {...style.attrs(styles[properties.width])}>
            <Header {...omit(properties, "width")}>
                <Button variant="ghost" isIconOnly aria-label="Toggle sidebar">
                    <Icon icon="panel-left" />
                </Button>
                <HeaderTitle>Release tasks for the spring launch</HeaderTitle>
                <Tabs value="all">
                    <Overflow>
                        <TabsList variant="subtle" aria-label="Layouts">
                            <TabsTrigger value="active">
                                <Icon icon="contrast" />
                                Active
                            </TabsTrigger>
                            <TabsTrigger value="backlog">
                                <Icon icon="circle-dashed" />
                                Backlog
                            </TabsTrigger>
                            <TabsTrigger value="all">
                                <Icon icon="layers" />
                                All tasks
                            </TabsTrigger>
                        </TabsList>
                        <OverflowMenu>
                            <OverflowMenuTrigger aria-label="Layouts">
                                <Icon icon="chevron-down" />
                            </OverflowMenuTrigger>
                            <OverflowMenuContent />
                        </OverflowMenu>
                    </Overflow>
                </Tabs>
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        <Icon icon="funnel" />
                        Filter
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={(attributes) => (
                                <Button {...attributes} variant="ghost" size="sm" />
                            )}
                        >
                            <Icon icon="sliders-horizontal" />
                            Display
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem>Show sub-tasks</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <Button variant="ghost" size="sm">
                        <Icon icon="plus" />
                        New task
                    </Button>
                </HeaderActions>
            </Header>
        </div>
    );
}
