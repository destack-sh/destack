import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { radius, space, weight } from "@destack/theme/tokens.stylex";
import { viewInteraction } from "@destack/view/scenario";
import { Mark } from "../mark/index.ts";
import { Sky } from "../sky/index.ts";
import { Backdrop } from "./backdrop.tsx";

/** The height of the band, the size of a greeting's band in an app. */
const BAND_HEIGHT = "8rem";

/** The styles of the scenarios: a band above a plate, the brand over each. */
const styles = style.create({
    page: {
        display: "grid",
        gridTemplateRows: `${BAND_HEIGHT} minmax(0, 1fr)`,
        gap: space[4],
        blockSize: "100%",
        padding: space[4],
        boxSizing: "border-box",
    },
    band: {
        borderRadius: radius[4],
        overflow: "hidden",
    },
    plate: {
        borderRadius: radius[5],
        overflow: "hidden",
    },
    brand: {
        display: "flex",
        alignItems: "end",
        gap: space[2],
        blockSize: "100%",
        padding: space[3],
        boxSizing: "border-box",
        fontWeight: weight.semibold,
    },
});

/** The sky over Zurich, the brand's home. */
const ZURICH = Sky.of("Europe/Zurich");

/** Paint the sky over Zurich in a band and a plate, with the brand over each. */
function Skies() {
    return (
        <div {...style.attrs(styles.page)}>
            <Backdrop painter={ZURICH.strip} xstyle={[Sky.ground, styles.band]}>
                <span {...style.attrs(text.xl, styles.brand)}>Destack</span>
            </Backdrop>
            <Backdrop painter={ZURICH.plate} xstyle={[Sky.ground, styles.plate]}>
                <span {...style.attrs(text.lg, styles.brand)}>
                    <Mark />
                    Destack
                </span>
            </Backdrop>
        </div>
    );
}

/** The sky over Zurich late in the evening, its stars out. */
export const backdropNight = defineScenario({
    of: Backdrop,
    interaction: viewInteraction,
    name: "night",
    description: t`The sky over Zurich late in the evening, its stars out.`,
    layout: "fullscreen",
    render: () => <Skies />,
    globals: { start: "2026-10-01T22:30:00+02:00" },
    parameters: {},
    when: [],
});

/** The sky over Zurich just after sunset, warm in the west. */
export const backdropDusk = defineScenario({
    of: Backdrop,
    interaction: viewInteraction,
    name: "dusk",
    description: t`The sky over Zurich just after sunset, warm in the west.`,
    layout: "fullscreen",
    render: () => <Skies />,
    globals: { start: "2026-10-01T19:25:00+02:00" },
    parameters: {},
    when: [],
});

/** The sky over Zurich at noon, a clean day's blue. */
export const backdropNoon = defineScenario({
    of: Backdrop,
    interaction: viewInteraction,
    name: "noon",
    description: t`The sky over Zurich at noon, a clean day's blue.`,
    layout: "fullscreen",
    render: () => <Skies />,
    globals: { start: "2026-10-01T13:15:00+02:00" },
    parameters: {},
    when: [],
});
