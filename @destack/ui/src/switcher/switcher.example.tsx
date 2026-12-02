import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Card, CardDescription, CardHeader, CardTitle } from "../card/index.ts";
import { Switcher } from "./switcher.tsx";
import "./switcher.css";

/** Three plans side by side, stacked once the container is narrower than 40rem. */
export const switcherPlans = defineScenario({
    of: Switcher,
    name: "plans",
    description: t`Three plans side by side, stacked once the container is narrower than 40rem.`,
    render: (properties) => (
        <Switcher {...properties}>
            {[
                ["Personal", "Free"],
                ["Team", "$8 per seat"],
                ["Hosted", "$20 per month"],
            ].map(([title, price]) => (
                <Card>
                    <CardHeader>
                        <CardTitle>{title}</CardTitle>
                        <CardDescription>{price}</CardDescription>
                    </CardHeader>
                </Card>
            ))}
        </Switcher>
    ),
    when: [
        {
            set: {
                threshold: "40rem",
            },
        },
    ],
});

/** The plans stacked below a wider threshold. */
export const switcherPlansStacked = defineScenario({
    of: Switcher,
    name: "plansStacked",
    description: t`The plans stacked below a wider threshold.`,
    render: (properties) => (
        <Switcher {...properties}>
            {[
                ["Personal", "Free"],
                ["Team", "$8 per seat"],
                ["Hosted", "$20 per month"],
            ].map(([title, price]) => (
                <Card>
                    <CardHeader>
                        <CardTitle>{title}</CardTitle>
                        <CardDescription>{price}</CardDescription>
                    </CardHeader>
                </Card>
            ))}
        </Switcher>
    ),
    when: [
        {
            set: {
                threshold: "60rem",
            },
        },
    ],
});
