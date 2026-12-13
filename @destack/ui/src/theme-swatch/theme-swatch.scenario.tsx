import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { THEMES } from "@destack/theme/declare";
import { For } from "@destack/view";
import { Stack } from "../stack/index.ts";
import { ThemeSwatch } from "./theme-swatch.tsx";

/** Every theme Destack ships, one swatch per theme. */
export const themeSwatchThemes = defineScenario({
    of: ThemeSwatch,
    name: "themes",
    description: t`Every theme Destack ships, one swatch per theme.`,
    render: () => (
        <Stack space="2">
            <For each={THEMES}>{(theme) => <ThemeSwatch theme={theme} />}</For>
        </Stack>
    ),
});
