import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { createSignal, untrack, useLocale } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { conversationOf } from "../stack/scene";
import { Story, StoryContext } from "../../demo/story";
import { type Assistant, AssistantContext, assistants } from "../figure/agent";
import { AgentChat, AssistantItems, Dock, DockDivider } from "./chat";

/** Draw the chat at a figure's size over its dock, the whole conversation shown. */
function Figure() {
    // tell the story
    const story = new Story();
    const locale = useLocale();
    const chat = untrack(() => conversationOf("Tasks").tell((message) => locale().render(message)));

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
                    <AgentChat title="Publish the essay" moment={chat.at(undefined)} />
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
    layout: "padded",
    render: () => <Figure />,
    parameters: {},
    when: [{ click: { role: "radio", name: "Claude Code" } }, { wait: 400 }],
});

/** Switch the chat to Grok Build, a terminal session, from the dock. */
export const grokBuild = defineScenario({
    of: AgentChat,
    interaction: viewInteraction,
    name: "grokBuild",
    layout: "padded",
    render: () => <Figure />,
    parameters: {},
    when: [{ click: { role: "radio", name: "Grok Build" } }, { wait: 400 }],
});

/** Switch the chat to opencode, a terminal session, from the dock. */
export const opencode = defineScenario({
    of: AgentChat,
    interaction: viewInteraction,
    name: "opencode",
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
