import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import { createEffect, createMemo, createSignal, Show, untrack, useLocale } from "@destack/view";
import { createReducedMotion } from "@destack/view/motion";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";

import { SpaceBrowser } from "../../demo/browser";
import { backupsOf, contentsOf } from "../../demo/content";
import { Demo, DemoContext } from "../../demo/demo";
import { Notes } from "../../demo/note";
import { Phone } from "../../demo/phone";
import { SCENES } from "../../demo/scene";
import { Space } from "../../demo/space";
import { type Story, useStory } from "../../demo/story";
import { SceneSwitcher } from "../../demo/switcher";
import { Terminal } from "../../demo/terminal";
import { measure } from "../../layout/measure.stylex";
import { lattice } from "../../layout/lattice.stylex";
import { Heading, type SectionHeading } from "../heading/heading";
import { type Assistant, AssistantContext, assistants } from "../figure/agent";
import { AgentChat, AssistantItems, createBeat, Dock, DockDivider } from "../command/chat";
import { type Conversation, CONVERSATIONS } from "./scene";

/** The passage of the title drawn underlined. */
const OWN = t.context("title")`own`;

/** The scenes where an assistant works beside the browser. */
const TALKING = ["agents", "build", "mcp"] as const;

/** The scenes with a window beside the browser. */
const BESIDE = [...TALKING, "terminal", "phone"] as const;

/** Open the page: your apps in a browser, your agent beside, and notes on both. */
export function Stack() {
    // write the title in the reader's language
    const locale = useLocale();
    const heading = (): SectionHeading => {
        const own = locale().render(OWN);

        return {
            title: locale().render(t.context("title")`${own} your stack`),
            highlight: [own],
        };
    };

    // fill a space for the week of the story, on the scene shown before
    const story = useStory();
    const demo = createMemo((previous: Demo | undefined) => {
        const week: Story = story();

        return untrack(() => {
            const contents = contentsOf(week, (message) => locale().render(message));

            return new Demo(
                new Space(contents),
                week,
                previous?.scene() ?? present(SCENES[0], "the first scene"),
                backupsOf(week, contents),
            );
        });
    });

    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });
    const [stage, setStage] = createSignal<HTMLElement>();

    // show a window beside the browser while the scene is about it
    const beside = () => BESIDE.find((name) => name === demo().scene()?.name);
    const isBeside = () => beside() !== undefined;
    const talking = () => TALKING.find((name) => name === beside());
    const hasAgents = () => talking() !== undefined;

    // run each conversation once while it shows, then stay at its end
    const conversation = createMemo((previous: Conversation | undefined): Conversation => {
        const name = talking();

        return name === undefined ? (previous ?? CONVERSATIONS.agents) : CONVERSATIONS[name];
    });
    const chat = createMemo(() => conversation().tell((message) => locale().render(message)));
    const beat = createBeat(() => !isReduced() && isShown() && hasAgents(), chat);
    const played = () => Math.min(beat(), chat().length - 1);
    const moment = () => chat().at(isReduced() ? undefined : played());

    // look like the assistant the reader chose, else like the conversation's own
    const [chosen, setChosen] = createSignal<Assistant | undefined>(undefined);
    const look = () => chosen() ?? conversation().assistant;
    const choose = (name: string) => setChosen(assistants.find((each) => each === name));
    createEffect(conversation, () => setChosen(undefined));

    // bring the results into the space once the assistant replies
    const isAnswered = createMemo(() => moment().items.some((item) => item.kind === "reply"));
    createEffect(
        () => [demo(), conversation(), hasAgents() && isAnswered()] as const,
        ([shown, { finish }, isDone]) => {
            if (isDone) {
                untrack(() => finish(shown, (message) => locale().render(message)));
            }
        },
    );

    return (
        <section
            ref={setSection}
            {...style.attrs(
                lattice.span,
                lattice.ruled,
                lattice.section,
                styles.section,
                isBeside() && styles.flanked,
            )}
        >
            <DemoContext value={demo}>
                <AssistantContext value={look}>
                    {/* Title */}
                    <div data-head {...style.attrs(lattice.cell, styles.head)}>
                        <Heading heading={heading()} isTitle />
                    </div>

                    {/* Scenes */}
                    <div
                        data-head
                        {...style.attrs(lattice.cell, styles.scenes, isBeside() && styles.across)}
                    >
                        <SceneSwitcher />
                    </div>

                    {/* Your space */}
                    <div
                        ref={setStage}
                        {...style.attrs(
                            lattice.cell,
                            lattice.figureCell,
                            styles.stage,
                            isBeside() ? styles.half : styles.whole,
                            beside() === "phone" && styles.wide,
                        )}
                    >
                        <SpaceBrowser />
                    </div>

                    {/* Your agent, over the assistants to pick from */}
                    <Show when={hasAgents()}>
                        <div
                            data-note="chat"
                            {...style.attrs(lattice.cell, lattice.figureCell, styles.side)}
                        >
                            <AgentChat
                                title={locale().render(conversation().title)}
                                moment={moment()}
                            />
                        </div>
                        <div {...style.attrs(lattice.cell, lattice.dock)}>
                            <Dock open={look()} destack={stage()} onChoose={choose}>
                                <DockDivider />
                                <AssistantItems open={look()} />
                            </Dock>
                        </div>
                    </Show>

                    {/* Your terminal */}
                    <Show when={beside() === "terminal"}>
                        <div {...style.attrs(lattice.cell, lattice.figureCell, styles.side)}>
                            <Terminal />
                        </div>
                    </Show>

                    {/* Your phone */}
                    <Show when={beside() === "phone"}>
                        <div
                            {...style.attrs(
                                lattice.cell,
                                lattice.figureCell,
                                styles.side,
                                styles.slim,
                            )}
                        >
                            <Phone />
                        </div>
                    </Show>

                    {/* Notes on both */}
                    <Notes section={section()} />
                </AssistantContext>
            </DemoContext>
        </section>
    );
}

/** The stack section styles. */
const styles = style.create({
    head: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gap: "0.875rem",
        gridColumn: "1 / -1",
        justifyItems: "center",
        paddingBlockEnd: "0.75rem",
        paddingBlockStart: 0,
        paddingInline: measure.inset,
        textAlign: "center",
    },
    section: {
        gridTemplateRows: { default: "auto auto minmax(0, 1fr) auto", [media.maxLg]: "auto" },
        // leave room for the note under the app
        paddingBlockEnd: { default: null, [media.maxLg]: "12rem" },
        height: { default: `max(${measure.section}, 44rem)`, [media.maxLg]: "auto" },
    },
    // leave room for notes beside two windows
    flanked: {
        paddingInline: {
            default: "max(0px, (100% - max(56rem, 100vw - 18rem)) / 2)",
            [media.maxLg]: 0,
        },
    },
    scenes: {
        gridColumn: "1 / -1",
        minWidth: 0,
        boxSizing: "border-box",
        inlineSize: { default: "clamp(46rem, 100vw - 31rem, 76rem)", [media.maxLg]: "100%" },
        justifySelf: "center",
        paddingBlockEnd: "0.75rem",
        paddingInline: { default: "1.25rem", [media.maxLg]: measure.inset },
    },
    // run over both windows
    across: { inlineSize: "100%", paddingInline: measure.inset },
    stage: {
        containerType: "inline-size",
        gridTemplateRows: { default: "minmax(0, 1fr)", [media.maxLg]: "27rem" },
    },
    // stand in the middle, room for notes on both sides
    whole: {
        boxSizing: "border-box",
        gridColumn: "1 / -1",
        inlineSize: { default: "clamp(46rem, 100vw - 31rem, 76rem)", [media.maxLg]: "100%" },
        justifySelf: "center",
        paddingInlineEnd: { default: "1.25rem", [media.maxLg]: measure.inset },
        paddingInlineStart: { default: "1.25rem", [media.maxLg]: measure.inset },
    },
    // stand beside your agent or your terminal, left out on a phone
    half: {
        display: { default: "grid", [media.maxLg]: "none" },
        gridColumn: { default: "1 / 7", [media.maxLg]: "1 / -1" },
    },
    // leave a phone its width
    wide: { gridColumn: { default: "1 / 9", [media.maxLg]: "1 / -1" } },
    slim: {
        gridColumn: { default: "9 / -1", [media.maxLg]: "1 / -1" },
        gridTemplateRows: { default: "minmax(0, 1fr)", [media.maxLg]: "34rem" },
    },
    side: {
        gridColumn: { default: "7 / -1", [media.maxLg]: "1 / -1" },
        gridTemplateRows: { default: "minmax(0, 1fr)", [media.maxLg]: "27rem" },
        paddingInlineEnd: measure.inset,
        position: "relative",
    },
});
