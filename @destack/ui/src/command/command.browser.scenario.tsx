import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { For } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { commandDialogOpen } from "./command.scenario.tsx";
import {
    Command,
    CommandDialog,
    CommandInput,
    CommandItem,
    CommandItemIcon,
    CommandList,
} from "./command.tsx";

/** The search and the options of a command, their icons and words on one edge each. */
export const commandAligned = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "aligned",
    layout: "padded",
    render: (properties) => (
        <Command {...properties} aria-label="Commands">
            <CommandInput placeholder="Type a command" />
            <CommandList>
                <CommandItem>
                    <CommandItemIcon>
                        <Icon icon="file-text" />
                    </CommandItemIcon>
                    <span>New note</span>
                </CommandItem>
                <CommandItem>
                    <CommandItemIcon>
                        <Icon icon="settings" />
                    </CommandItemIcon>
                    <span>Settings</span>
                </CommandItem>
            </CommandList>
        </Command>
    ),
    parameters: {},
});

/** The titles of more commands than the list shows at once. */
const TITLES = Array.from({ length: 30 }, (_, index) => `Note ${String(index + 1)}`);

/** Return to the first match at the top of the list on each key. */
export const commandSearchFromTop = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "searchFromTop",
    layout: "padded",
    render: (properties) => (
        <Command {...properties} aria-label="Commands">
            <CommandInput placeholder="Type a command" />
            <CommandList>
                <For each={TITLES}>{(title) => <CommandItem>{title}</CommandItem>}</For>
            </CommandList>
        </Command>
    ),
    parameters: {},
    when: [
        { click: { role: "combobox" } },
        {
            press: "End",
            then: [
                { name: { role: "option", selected: true }, is: "Note 30" },
                { visible: { role: "option", name: "Note 1" }, is: false },
            ],
        },
        {
            press: "n",
            then: [
                { name: { role: "option", selected: true }, is: "Note 1" },
                { visible: { role: "option", name: "Note 1" }, is: true },
            ],
        },
    ],
});

/** Close the palette on a phone by its button. */
export const commandClose = defineScenario({
    of: CommandDialog,
    interaction: viewInteraction,
    name: "close",
    from: commandDialogOpen,
    layout: "fullscreen",
    globals: { device: "phone" },
    when: [
        {
            click: { role: "button", name: "Close" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
});
