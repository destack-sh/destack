import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { space, weight } from "@destack/theme/tokens.stylex";
import { Mark } from "./mark.tsx";

/** The styles of the scenario: the mark beside the brand's name. */
const styles = style.create({
    brand: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        fontWeight: weight.semibold,
    },
});

/** The mark beside the brand's name, as a header shows it. */
export const markBrand = defineScenario({
    of: Mark,
    name: "brand",
    description: t`The mark beside the brand's name, as a header shows it.`,
    render: () => (
        <span {...style.attrs(text.lg, styles.brand)}>
            <Mark />
            Destack
        </span>
    ),
    parameters: {},
    when: [],
});
