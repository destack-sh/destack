import { Button } from "../button/index.ts";
import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { KbdShortcut } from "../kbd/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** What an icon-only archive button does. */
export const tooltipArchiveButton = defineScenario({
    of: Tooltip,
    name: "archiveButton",
    render: () => (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                aria-label="Archive"
            >
                <Icon icon="archive" />
            </TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ),
});

/** The archive button's tooltip shown above it. */
export const tooltipContentDefault = defineScenario({
    of: TooltipContent,
    name: "default",
    render: (properties) => (
        <Tooltip defaultOpen>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                aria-label="Archive"
            >
                <Icon icon="archive" />
            </TooltipTrigger>
            <TooltipContent {...properties}>Archive note</TooltipContent>
        </Tooltip>
    ),
});

/** A tooltip with the keys that run the action. */
export const tooltipShortcut = defineScenario({
    of: TooltipContent,
    name: "shortcut",
    render: (properties) => (
        <Tooltip defaultOpen>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                aria-label="Archive"
            >
                <Icon icon="archive" />
            </TooltipTrigger>
            <TooltipContent {...properties}>
                Archive note <KbdShortcut keys="shift+d" />
            </TooltipContent>
        </Tooltip>
    ),
});

/** Show a tooltip on focus and hide it on Escape. */
export const tooltipShowOnFocus = defineScenario({
    of: Tooltip,
    interaction: viewInteraction,
    name: "showOnFocus",
    from: tooltipArchiveButton,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Archive" },
            then: [{ visible: { role: "tooltip" }, is: true }],
        },
        { press: "Escape", then: [{ visible: { role: "tooltip" }, is: false }] },
    ],
});
