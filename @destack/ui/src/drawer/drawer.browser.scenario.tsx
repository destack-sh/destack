import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { drawerContentDefault } from "./drawer.example.tsx";
import { Drawer } from "./drawer.tsx";

/** The open drawer's content. */
const content = { css: "[data-slot=drawer-content]" };

/** Swipe a drawer closed with a finger. */
export const drawerSwipeClosed = defineScenario({
    of: Drawer,
    interaction: viewInteraction,
    name: "swipeClosed",
    description: t`Swipe an open drawer toward its edge with a finger and see it closed.`,
    from: drawerContentDefault,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        {
            pointerMove: content,
            position: { x: 200, y: 16 },
            then: [{ visible: content, is: true }],
        },
        { pointerDown: {} },
        {
            pointerMove: content,
            position: { x: 200, y: 140 },
            then: [{ attribute: "data-swiping", of: content, is: "" }],
        },
        { pointerUp: {}, then: [{ visible: content, is: false }] },
    ],
});
