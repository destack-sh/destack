import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { type ColorScheme, DEFAULT_DISPLAY } from "@destack/theme";
import { THEMES } from "@destack/theme/declare";
import { color } from "@destack/theme/tokens.stylex";
import { useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { AgentChat } from "./command/chat";
import { XRay } from "./engine/xray";
import { scene } from "./stack/scene";
import { apps, SpaceBrowser } from "./stack/space";
import { Story, StoryContext } from "./stack/story";

/** Draw every app, the x-ray and the chat side by side in one theme and scheme. */
function Gallery(properties: { theme: string; scheme: ColorScheme }) {
    // tell the story from the scenario's clock
    const { clock, timeZone } = useEnvironment();
    const story = Story.of(TimeZone.date(timeZone, clock.now()), timeZone);

    // paint the gallery in the theme's variables and the scheme
    const theme = present(
        THEMES.find((candidate) => candidate.name === properties.theme),
        `theme ${properties.theme}`,
    );
    const variables = {
        ...theme.variables({ ...DEFAULT_DISPLAY, typeface: null }),
        "color-scheme": properties.scheme,
    };

    return (
        <StoryContext value={() => story}>
            <div {...style.attributes([styles.gallery], variables)}>
                {apps.map((app) => (
                    <div {...style.attrs(styles.cell)}>
                        <SpaceBrowser shown={app} isChanged onShow={() => undefined} />
                    </div>
                ))}
                <div {...style.attrs(styles.cell)}>
                    <XRay lit={undefined} onLight={() => undefined} />
                </div>
                <div {...style.attrs(styles.cell)}>
                    <AgentChat title="Cancel what I moved off" moment={scene.at(undefined)} />
                </div>
            </div>
        </StoryContext>
    );
}

/** Show every app in destack, light. */
export const destackLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "destackLight",
    description: t`Show every app in destack, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="destack" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in destack, dark. */
export const destackDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "destackDark",
    description: t`Show every app in destack, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="destack" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in enceladus, light. */
export const enceladusLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "enceladusLight",
    description: t`Show every app in enceladus, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="enceladus" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in enceladus, dark. */
export const enceladusDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "enceladusDark",
    description: t`Show every app in enceladus, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="enceladus" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in umbriel, light. */
export const umbrielLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "umbrielLight",
    description: t`Show every app in umbriel, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="umbriel" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in umbriel, dark. */
export const umbrielDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "umbrielDark",
    description: t`Show every app in umbriel, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="umbriel" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in triton, light. */
export const tritonLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "tritonLight",
    description: t`Show every app in triton, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="triton" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in triton, dark. */
export const tritonDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "tritonDark",
    description: t`Show every app in triton, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="triton" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in iapetus, light. */
export const iapetusLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "iapetusLight",
    description: t`Show every app in iapetus, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="iapetus" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in iapetus, dark. */
export const iapetusDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "iapetusDark",
    description: t`Show every app in iapetus, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="iapetus" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in pandora, light. */
export const pandoraLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "pandoraLight",
    description: t`Show every app in pandora, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="pandora" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in pandora, dark. */
export const pandoraDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "pandoraDark",
    description: t`Show every app in pandora, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="pandora" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in titan, light. */
export const titanLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "titanLight",
    description: t`Show every app in titan, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="titan" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in titan, dark. */
export const titanDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "titanDark",
    description: t`Show every app in titan, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="titan" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in europa, light. */
export const europaLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "europaLight",
    description: t`Show every app in europa, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="europa" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in europa, dark. */
export const europaDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "europaDark",
    description: t`Show every app in europa, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="europa" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in charon, light. */
export const charonLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "charonLight",
    description: t`Show every app in charon, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="charon" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in charon, dark. */
export const charonDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "charonDark",
    description: t`Show every app in charon, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="charon" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in ariel, light. */
export const arielLight = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "arielLight",
    description: t`Show every app in ariel, light.`,
    layout: "fullscreen",
    render: () => <Gallery theme="ariel" scheme="light" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** Show every app in ariel, dark. */
export const arielDark = defineScenario({
    of: Gallery,
    interaction: viewInteraction,
    name: "arielDark",
    description: t`Show every app in ariel, dark.`,
    layout: "fullscreen",
    render: () => <Gallery theme="ariel" scheme="dark" />,
    parameters: {},
    when: [{ wait: 600 }],
});

/** The gallery styles. */
const styles = style.create({
    gallery: {
        backgroundColor: color.background,
        display: "grid",
        gap: "12px",
        gridTemplateColumns: "repeat(3, 720px)",
        gridTemplateRows: "repeat(3, 440px)",
        padding: "12px",
        transform: "scale(0.565)",
        transformOrigin: "0 0",
    },
    cell: {
        display: "grid",
        minHeight: 0,
        minWidth: 0,
        position: "relative",
    },
});
