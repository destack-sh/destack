import { defineScenario } from "@destack/scenario";
import { Card, CardDescription, CardHeader, CardTitle } from "../card/index.ts";
import { Grid } from "./grid.tsx";

/** A space's apps as cards in as many columns as fit. */
export const gridApps = defineScenario({
    of: Grid,
    name: "apps",
    render: (properties) => (
        <Grid {...properties}>
            {[
                ["Notes", "142 notes"],
                ["Tasks", "18 open"],
                ["Pages", "6 published"],
                ["Calendar", "3 events today"],
            ].map(([title, description]) => (
                <Card>
                    <CardHeader>
                        <CardTitle>{title}</CardTitle>
                        <CardDescription>{description}</CardDescription>
                    </CardHeader>
                </Card>
            ))}
        </Grid>
    ),
    when: [
        {
            set: {
                min: "12rem",
            },
        },
    ],
});

/** A space's apps in wider columns. */
export const gridAppsWide = defineScenario({
    of: Grid,
    name: "appsWide",
    render: (properties) => (
        <Grid {...properties}>
            {[
                ["Notes", "142 notes"],
                ["Tasks", "18 open"],
                ["Pages", "6 published"],
                ["Calendar", "3 events today"],
            ].map(([title, description]) => (
                <Card>
                    <CardHeader>
                        <CardTitle>{title}</CardTitle>
                        <CardDescription>{description}</CardDescription>
                    </CardHeader>
                </Card>
            ))}
        </Grid>
    ),
    when: [
        {
            set: {
                min: "16rem",
            },
        },
    ],
});
