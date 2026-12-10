import { t } from "@destack/locale";
import boldIcon from "@destack/icon/core/bold";
import italicIcon from "@destack/icon/core/italic";
import rotateCcwIcon from "@destack/icon/core/rotate-ccw";
import rotateCwIcon from "@destack/icon/core/rotate-cw";
import { defineScenario } from "@destack/scenario";
import { Icon } from "../icon/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Input } from "../input/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "./toolbar.tsx";

/** The controls of a text. */
export const toolbarText = defineScenario({
    of: Toolbar,
    name: "text",
    description: t`The controls of a text.`,
    render: (properties) => (
        <Toolbar aria-label="Text" {...properties}>
            <ToolbarGroup aria-label="History">
                <ToolbarButton aria-label="Undo">
                    <Icon icon={rotateCcwIcon} />
                </ToolbarButton>
                <ToolbarButton aria-label="Redo" disabled>
                    <Icon icon={rotateCwIcon} />
                </ToolbarButton>
            </ToolbarGroup>
            <ToolbarSeparator />
            <ToggleGroup multiple defaultValue={["bold"]} aria-label="Style">
                <ToggleGroupItem value="bold" aria-label="Bold">
                    <Icon icon={boldIcon} />
                </ToggleGroupItem>
                <ToggleGroupItem value="italic" aria-label="Italic">
                    <Icon icon={italicIcon} />
                </ToggleGroupItem>
            </ToggleGroup>
            <ToolbarSeparator />
            <Select defaultValue="body" aria-label="Size">
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="title">Title</SelectItem>
                    <SelectItem value="body">Body</SelectItem>
                </SelectContent>
            </Select>
            <Input aria-label="Find" placeholder="Find" />
        </Toolbar>
    ),
});
