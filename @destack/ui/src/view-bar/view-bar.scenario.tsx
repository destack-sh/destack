import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";
import { ViewBar, ViewBarActions } from "./view-bar.tsx";

/** A list's bar: its saved views as tabs, then its display and create buttons. */
export const viewBarList = defineScenario({
    of: ViewBar,
    name: "list",
    description: t`A list's bar with its saved views as tabs, then display and create buttons.`,
    layout: "padded",
    render: (properties) => (
        <ViewBar {...properties}>
            <Tabs defaultValue="active">
                <TabsList aria-label="Views">
                    <TabsTrigger value="active">Active</TabsTrigger>
                    <TabsTrigger value="backlog">Backlog</TabsTrigger>
                    <TabsTrigger value="all">All</TabsTrigger>
                </TabsList>
            </Tabs>
            <ViewBarActions>
                <Button variant="ghost" size="sm">
                    Display
                </Button>
                <Button variant="ghost" size="sm">
                    New
                </Button>
            </ViewBarActions>
        </ViewBar>
    ),
});
