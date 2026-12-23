import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { toasterDefault } from "./toast.scenario.tsx";
import { Toaster } from "./toast.tsx";

/** The shown toast. */
const toast = { css: "[data-slot=toast]:not([data-leaving], [data-limited])" };

/** Swipe a toast up and away on a phone, where it shows below the header. */
export const toasterPhone = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "phone",
    from: toasterDefault,
    globals: { device: "phone" },
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Archive" },
            then: [
                {
                    attribute: "data-position",
                    of: { css: "[data-slot=toaster]" },
                    is: "top-center",
                },
            ],
        },
        { pointerMove: toast, position: { x: 40, y: 30 } },
        { pointerDown: {} },
        {
            pointerMove: toast,
            position: { x: 40, y: -40 },
            then: [{ attribute: "data-swiping", of: toast, is: "" }],
        },
        { pointerUp: {}, then: [{ count: toast, is: 0 }] },
    ],
});
