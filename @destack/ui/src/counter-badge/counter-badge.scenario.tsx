import { defineScenario } from "@destack/scenario";
import { CounterBadge } from "./counter-badge.tsx";

/** Draw zero as a dot. */
export const counterBadgeDot = defineScenario({
    of: CounterBadge,
    name: "dot",
    render: () => <CounterBadge badge={{ count: 0, isUrgent: false }} />,
});

/** Draw a count as a number. */
export const counterBadgeNumber = defineScenario({
    of: CounterBadge,
    name: "number",
    render: () => <CounterBadge badge={{ count: 3, isUrgent: false }} />,
});

/** Draw an urgent count in red. */
export const counterBadgeUrgent = defineScenario({
    of: CounterBadge,
    name: "urgent",
    render: () => <CounterBadge badge={{ count: 12, isUrgent: true }} />,
});
