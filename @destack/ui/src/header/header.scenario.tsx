import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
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
import { ObjectViewTabs } from "../object-view/index.ts";
import {
    Header,
    HeaderActions,
    type HeaderElementProperties,
    HeaderIcon,
    HeaderTitle,
} from "./header.tsx";

/** The views of tasks: the active ones, those not started, and all of them. */
const VIEWS: readonly ObjectView[] = [
    {
        name: "active",
        title: t.context("title")`Active`,
        icon: "contrast",
        layout: { kind: "list" },
    },
    {
        name: "backlog",
        title: t.context("title")`Backlog`,
        icon: "circle-dashed",
        layout: { kind: "list" },
    },
    { name: "all", title: t.context("title")`All tasks`, icon: "layers", layout: { kind: "list" } },
];

/** The widths of the panes headers stand in. */
const styles = style.create({
    narrow: { inlineSize: "16rem" },
    pane: { inlineSize: "36rem" },
    column: { inlineSize: "22rem" },
});

/** A pane's header: the list it shows, then a button to add to it. */
export const headerPane = defineScenario({
    of: Header,
    name: "pane",
    description: t`A pane's header with the list it shows and a button that adds to it.`,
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
    description: t`A sidebar's header with the app's icon lined up with the icons of its rows.`,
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
    description: t`A narrow header whose long title is cut short before its actions.`,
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

/** A list pane's header with more views and actions than its width fits. */
export const headerViews = defineScenario({
    of: Header,
    name: "views",
    description: t`A list pane's header with more views and actions than its width fits.`,
    layout: "padded",
    render: (properties) => <ViewsHeader {...properties} width="pane" />,
});

/** A list pane's header in a column, too narrow for its views and actions. */
export const headerColumn = defineScenario({
    of: Header,
    name: "column",
    description: t`A list pane's header in a column, too narrow for its views and actions.`,
    layout: "padded",
    render: (properties) => <ViewsHeader {...properties} width="column" />,
});

/** Render a list pane's header with its views and actions at a width. */
function ViewsHeader(
    properties: HeaderElementProperties & {
        /** The width of the pane it stands in. */
        readonly width: "pane" | "column";
    },
): JSX.Element {
    return (
        <div {...style.attrs(styles[properties.width])}>
            <Header {...omit(properties, "width")}>
                <Button variant="ghost" isIconOnly aria-label="Toggle sidebar">
                    <Icon icon="panel-left" />
                </Button>
                <HeaderTitle>Release tasks for the spring launch</HeaderTitle>
                <ObjectViewTabs views={VIEWS} value="all" onValueChange={() => undefined} />
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        <Icon icon="list-filter" />
                        Filter
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={(attributes) => (
                                <Button {...attributes} variant="ghost" size="sm" />
                            )}
                        >
                            <Icon icon="settings-2" />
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
