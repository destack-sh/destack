import { defineScenario } from "@destack/scenario";
import { layoutInteraction } from "@destack/view/scenario";
import { Icon } from "../icon/index.ts";
import { Command, CommandInput, CommandItem, CommandList } from "./command.tsx";

/** The search and the options of a command, their icons and words on one edge each. */
export const commandAligned = defineScenario({
    of: Command,
    interaction: layoutInteraction,
    name: "aligned",
    layout: "padded",
    render: (properties) => (
        <Command {...properties} aria-label="Commands">
            <CommandInput placeholder="Type a command" />
            <CommandList>
                <CommandItem>
                    <Icon icon="file-text" />
                    <span>New note</span>
                </CommandItem>
                <CommandItem>
                    <Icon icon="settings" />
                    <span>Settings</span>
                </CommandItem>
            </CommandList>
        </Command>
    ),
    parameters: {},
    then: [
        // start the search's icon on the options' icons
        { starts: { css: "[data-slot=command-input-wrapper] svg" }, is: [48] },
        { starts: { css: "[role=option] svg" }, is: [48, 48] },

        // start its words on the options' words
        { starts: { css: "[data-slot=command-input-wrapper] input" }, is: [69] },
        { starts: { css: "[role=option] span" }, is: [69, 69] },
    ],
});
