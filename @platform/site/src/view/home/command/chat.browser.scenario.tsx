import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { createSignal, useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { scene } from "../stack/scene";
import { Story, StoryContext } from "../stack/story";
import { type Assistant, AssistantContext, assistants } from "../figure/agent";
import { AgentChat, AssistantItems, Dock, DockDivider } from "./chat";

/** Draw the chat at a figure's size over its dock, the whole conversation shown. */
function Figure() {
    // tell the story from the scenario's clock
    const { clock, timeZone } = useEnvironment();
    const story = Story.of(TimeZone.date(timeZone, clock.now()), timeZone);

    // show the assistant picked from the dock
    const [shown, setShown] = createSignal<Assistant>("Claude");
    const [figure, setFigure] = createSignal<HTMLElement>();
    const choose = (name: string) => {
        const picked = assistants.find((candidate) => candidate === name);
        if (picked !== undefined) {
            setShown(picked);
        }
    };

    return (
        <StoryContext value={() => story}>
            <div ref={setFigure} {...style.attrs(styles.figure)}>
                <AssistantContext value={shown}>
                    <AgentChat title="Cancel what I moved off" moment={scene.at(undefined)} />
                    <Dock open={shown()} destack={figure()} onChoose={choose}>
                        <DockDivider />
                        <AssistantItems open={shown()} />
                    </Dock>
                </AssistantContext>
            </div>
        </StoryContext>
    );
}

/** Switch the chat to each assistant from the dock, ending on Muse. */
export const switching = defineScenario({
    of: AgentChat,
    interaction: viewInteraction,
    name: "switching",
    description: t`Switch the chat to each assistant from the dock, ending on Muse.`,
    layout: "padded",
    render: () => <Figure />,
    parameters: {},
    when: [
        { click: { role: "radio", name: "ChatGPT" } },
        { click: { role: "radio", name: "Gemini" } },
        { click: { role: "radio", name: "Grok" } },
        { click: { role: "radio", name: "Muse" } },
        { wait: 400 },
    ],
});

/** Switch the chat to Claude Code, a terminal session, from the dock. */
export const claudeCode = defineScenario({
    of: AgentChat,
    interaction: viewInteraction,
    name: "claudeCode",
    description: t`Switch the chat to Claude Code, a terminal session, from the dock.`,
    layout: "padded",
    render: () => <Figure />,
    parameters: {},
    when: [{ click: { role: "radio", name: "Claude Code" } }, { wait: 400 }],
});

/** Switch the chat to opencode, a terminal session, from the dock. */
export const opencode = defineScenario({
    of: AgentChat,
    interaction: viewInteraction,
    name: "opencode",
    description: t`Switch the chat to opencode, a terminal session, from the dock.`,
    layout: "padded",
    render: () => <Figure />,
    parameters: {},
    when: [{ click: { role: "radio", name: "opencode" } }, { wait: 400 }],
});

/** The scenario styles. */
const styles = style.create({
    figure: {
        display: "grid",
        gap: "1.5rem",
        gridTemplateRows: "36rem auto",
        justifyItems: "center",
        width: "32rem",
    },
});
