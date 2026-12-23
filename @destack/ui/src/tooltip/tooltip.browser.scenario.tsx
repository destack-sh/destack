import { TruncationTooltip } from "./truncation.tsx";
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

/** Titles in a narrow list: one too long, one that fits, and a long one with a card. */
export const cutTooltipTitles = defineScenario({
    of: TruncationTooltip,
    name: "titles",
    render: () => (
        <div {...style.attrs(styles.list)}>
            <span {...style.attrs(styles.title)}>Print the shelf labels for the shop</span>
            <span {...style.attrs(styles.title)}>Buy milk</span>
            <span data-preview="" {...style.attrs(styles.title)}>
                Order the flyers for the book fair
            </span>
            <TooltipProvider delay={0} closeDelay={0}>
                <TruncationTooltip />
            </TooltipProvider>
        </div>
    ),
});

/** Show the whole of a cut title, and nothing for one that fits or shows a card. */
export const cutTooltipPoint = defineScenario({
    of: TruncationTooltip,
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
        {
            pointerMove: { text: "Order the flyers for the book fair" },
            then: [{ count: { css: "[data-slot=tooltip-content]" }, is: 0 }],
        },
    ],
});
