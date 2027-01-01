import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { radius, space } from "@destack/theme/tokens.stylex";
import { viewInteraction } from "@destack/view/scenario";
import { Horizon } from "./horizon.tsx";

/** The styles of the scenario: a phone's strip above a panel. */
const styles = style.create({
    page: {
        display: "grid",
        gridTemplateRows: "16rem minmax(0, 1fr)",
        gap: space[4],
        blockSize: "100%",
        padding: space[4],
        boxSizing: "border-box",
    },
    strip: {
        inlineSize: "25rem",
        borderRadius: radius[5],
    },
    panel: {
        borderRadius: radius[5],
    },
});

/** Show the planet's surface in a phone's strip and in a panel. */
export const horizonSizes = defineScenario({
    of: Horizon,
    interaction: viewInteraction,
    name: "sizes",
    layout: "fullscreen",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <Horizon xstyle={styles.strip} />
            <Horizon xstyle={styles.panel} />
        </div>
    ),
    parameters: {},
    when: [],
});
