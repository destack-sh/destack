import textBIcon from "@destack/icon/phosphor/text-b";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Icon } from "@destack/ui/icon";
import { Toggle } from "./toggle.tsx";

/** A toggle that turns bold text on and off. */
export const toggleBold = defineScenario({
    of: Toggle,
    name: "bold",
    description: t`A toggle that turns bold text on and off.`,
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon={textBIcon} />
        </Toggle>
    ),
    when: [
        {
            set: {
                variant: "outline",
                isIconOnly: true,
                "aria-label": "Bold",
            },
        },
    ],
});

/** The bold toggle turned on. */
export const toggleBoldPressed = defineScenario({
    of: Toggle,
    name: "boldPressed",
    description: t`The bold toggle turned on.`,
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon={textBIcon} />
        </Toggle>
    ),
    when: [
        {
            set: {
                variant: "outline",
                isIconOnly: true,
                "aria-label": "Bold",
                defaultPressed: true,
            },
        },
    ],
});
