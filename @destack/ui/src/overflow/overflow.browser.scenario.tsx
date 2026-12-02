import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { overflowNarrow, overflowTabs } from "./overflow.example.tsx";
import { Overflow } from "./overflow.tsx";

/** The button that opens the menu of what does not fit. */
const more = { css: "[data-slot=overflow-menu-trigger]" };

/** Hide what does not fit, and show what is chosen from the menu in its place. */
export const overflowChooseHidden = defineScenario({
    of: Overflow,
    interaction: viewInteraction,
    name: "chooseHidden",
    description: t`Hide what does not fit, and show what is chosen from the menu in its place.`,
    from: overflowNarrow,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Overview" },
            then: [
                { visible: { role: "tab", name: "Roadmap" }, is: true },
                { visible: more, is: true },
                { count: { css: "[role=tab]:not([hidden])" }, is: 3 },
            ],
        },
        {
            click: more,
            then: [
                {
                    texts: { css: "[role=menuitem]" },
                    is: ["Releases", "Members", "Billing", "Settings"],
                },
            ],
        },
        { click: { role: "menuitem", name: "Billing" } },
        {
            wait: 200,
            then: [
                { focused: {}, is: "Billing" },
                { name: { role: "tab", selected: true }, is: "Billing" },
                { text: { role: "tabpanel" }, is: "Billing" },
                { visible: { role: "tab", name: "Billing" }, is: true },
            ],
        },
    ],
});

/** Show no menu where everything fits. */
export const overflowShowAll = defineScenario({
    of: Overflow,
    interaction: viewInteraction,
    name: "showAll",
    description: t`Show no menu where everything fits.`,
    from: overflowTabs,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "Overview" },
            then: [
                { count: { css: "[role=tab]:not([hidden])" }, is: 7 },
                { visible: more, is: false },
            ],
        },
    ],
});
