import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Stack } from "../stack/index.ts";
import { Separator } from "./separator.tsx";

/** The row of footer links. */
const styles = style.create({
    footer: { display: "flex", gap: space[3] },
});

/** A footer whose links a vertical line divides. */
export const separatorFooterLinks = defineScenario({
    of: Separator,
    name: "footerLinks",
    description: t`A footer whose links a vertical line divides.`,
    render: (properties) => (
        <nav aria-label="Footer" {...style.attrs(styles.footer)}>
            <a href="/privacy">Privacy</a>
            <Separator {...properties} />
            <a href="/terms">Terms</a>
        </nav>
    ),
    when: [
        {
            set: {
                orientation: "vertical",
            },
        },
    ],
});

/** Two sections of a settings page that a horizontal line divides. */
export const separatorSections = defineScenario({
    of: Separator,
    name: "sections",
    description: t`Two sections of a settings page that a horizontal line divides.`,
    render: (properties) => (
        <Stack>
            <p>Account</p>
            <Separator {...properties} />
            <p>Notifications</p>
        </Stack>
    ),
    when: [
        {
            set: {
                orientation: "horizontal",
            },
        },
    ],
});
