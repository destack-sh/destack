import archiveIcon from "@destack/icon/phosphor/archive";
import { t } from "@destack/locale";
import { Button } from "../button/index.ts";
import { defineScenario } from "@destack/package/declare";
import { Icon } from "@destack/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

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
