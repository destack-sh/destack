import archiveIcon from "@destack/icon/phosphor/archive";
import { t } from "@destack/locale";
import { Button } from "../button/index.ts";
import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** What an icon-only archive button does. */
export const tooltipArchiveButton = defineScenario({
    of: Tooltip,
    name: "archiveButton",
    description: t`What an icon-only archive button does.`,
    render: () => (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                aria-label="Archive"
            >
                <Icon icon={archiveIcon} />
            </TooltipTrigger>
            <TooltipContent>Archive note</TooltipContent>
        </Tooltip>
    ),
});

/** The archive button's tooltip shown above it. */
export const tooltipContentDefault = defineScenario({
    of: TooltipContent,
    name: "default",
    description: t`The archive button's tooltip shown above it.`,
    render: (properties) => (
        <Tooltip defaultOpen>
            <TooltipTrigger
                render={(attributes) => <Button isIconOnly {...attributes} variant="ghost" />}
                aria-label="Archive"
            >
                <Icon icon={archiveIcon} />
            </TooltipTrigger>
            <TooltipContent {...properties}>Archive note</TooltipContent>
        </Tooltip>
    ),
});

/** Show a tooltip on focus and hide it on Escape. */
export const tooltipShowOnFocus = defineScenario({
    of: Tooltip,
    interaction: viewInteraction,
    name: "showOnFocus",
    description: t`Show a tooltip at once while its trigger has the focus and hide it on Escape.`,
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
