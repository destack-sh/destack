import { CutTooltip } from "./cut.tsx";
import { TooltipProvider } from "./tooltip.tsx";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the titles, on one line each in a narrow box. */
const styles = style.create({
    list: {
        display: "flex",
        flexDirection: "column",
        width: 180,
    },
    title: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** Two titles in a narrow list, the first too long for it. */
export const cutTooltipTitles = defineScenario({
    of: CutTooltip,
    name: "titles",
    render: () => (
        <div {...style.attrs(styles.list)}>
            <span {...style.attrs(styles.title)}>Print the shelf labels for the shop</span>
            <span {...style.attrs(styles.title)}>Buy milk</span>
            <TooltipProvider delay={0} closeDelay={0}>
                <CutTooltip />
            </TooltipProvider>
        </div>
    ),
});

/** Show the whole of a cut title under the pointer, and nothing for one that fits. */
export const cutTooltipPoint = defineScenario({
    of: CutTooltip,
    interaction: viewInteraction,
    name: "point",
    from: cutTooltipTitles,
    parameters: {},
    when: [
        {
            pointerMove: { text: "Print the shelf labels for the shop" },
            then: [
                {
                    text: { css: "[data-slot=tooltip-content]" },
                    is: "Print the shelf labels for the shop",
                },
            ],
        },
        {
            pointerMove: { text: "Buy milk" },
            then: [{ count: { css: "[data-slot=tooltip-content]" }, is: 0 }],
        },
    ],
});
