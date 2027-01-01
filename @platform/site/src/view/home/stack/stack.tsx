import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { t } from "@destack/locale";
import { createEffect, createMemo, createSignal, Show, untrack, useLocale } from "@destack/view";
import { createReducedMotion } from "@destack/view/motion";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";
import { createMediaQuery } from "@destack/view/primitives/media";
import { createTimer } from "@destack/view/primitives/timer";

import { SecondWindow } from "../../demo/second";
import { SpaceWindow } from "../../demo/browser";
import { backupsOf, contentsOf } from "../../demo/content";
import { Demo, DemoContext } from "../../demo/demo";
import { NoteLines, NoteList, Notes, NoteState } from "../../demo/note";
import { Device } from "../../demo/device";
import { FIRST_SCENE, isSameShot } from "../../demo/scene";
import { Space } from "../../demo/space";
import { type Story, useStory } from "../../demo/story";
import { NARROW_QUERY, SceneSwitcher } from "../../demo/switcher";
import { Terminal } from "../../demo/terminal";
import { measure } from "../../layout/measure.stylex";
import { lattice } from "../../layout/lattice.stylex";
import { screen } from "../../layout/screen.stylex";
import { Heading, type SectionHeading } from "../heading/heading";
import { type Assistant, AssistantContext, assistants } from "../figure/agent";
import { AgentChat, AssistantItems, createBeat, Dock, DockDivider } from "../command/chat";
import { type Conversation, conversationOf } from "./scene";

/** The milliseconds a tour stays on an object, time to compare it with the last. */
const TOUR_PERIOD = 4000;

/** The height of the app over the notes: a phone of 600px on a screen of 844px. */
const NARROW_HEIGHT = "clamp(30rem, 100svh - 15rem, 46rem)";

/** The passage of the title drawn underlined. */
const OWN = t.context("title")`own`;

/** Open the page: your space in the form the reader picks, with notes around. */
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

    // fill a space for the week of the story, on the shot shown before
    const story = useStory();
    const demo = createMemo((previous: Demo | undefined) => {
        const week: Story = story();

        return untrack(() => {
            const contents = contentsOf(week, (message) => locale().render(message));

            return new Demo(
                new Space(contents, week.now),
                week,
                previous?.shot() ?? FIRST_SCENE.shot,
                backupsOf(week, contents),
                previous?.form(),
                previous?.picked(),
            );
        });
    });

    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });
    const [stage, setStage] = createSignal<HTMLElement>();

    // show a phone, a terminal or an agent beside the browser
    const form = () => demo().form();
    const isBeside = () => form() !== "browser" && form() !== "desktop";
    const isNarrow = createMediaQuery(NARROW_QUERY);
    const hasAgent = () => form() === "agent";
    const notes = new NoteState(demo, section);

    // go on through the tour until the reader touches the demo, waiting while on a note
    const [isTouched, setTouched] = createSignal(false, { ownedWrite: true });
    const isWatched = () =>
        !isReduced() && isShown() && !isTouched() && notes.selected() === undefined;
    createEffect(
        () => [demo().tour(), form()] as const,
        () => void setTouched(false),
    );
    createTimer(
        () => {
            // find the shot after the one shown
            const tour = demo().tour();
            const at = tour.findIndex((shot) => isSameShot(shot, demo().shot()));
            const next = tour[(at + 1) % tour.length];

            // show it
            if (next !== undefined) {
                demo().play(next);
            }
        },
        () => (isWatched() && demo().tour().length > 0 ? TOUR_PERIOD : false),
        "interval",
    );
    const touch = () => {
        demo().stay();
        setTouched(true);
    };

    // run the conversation of the scene picked once, then stay at its end
    const conversation = createMemo((): Conversation => conversationOf(demo().picked().shot.app));
    const chat = createMemo(() => conversation().tell((message) => locale().render(message)));
    const beat = createBeat(() => !isReduced() && isShown() && hasAgent(), chat);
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
        () => [demo(), conversation(), hasAgent() && isAnswered()] as const,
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

                    {/* Scenes, forms and themes */}
                    <div data-head {...style.attrs(lattice.cell, styles.scenes)}>
                        <SceneSwitcher />
                    </div>

                    {/* Your space */}
                    <div
                        ref={setStage}
                        onPointerDown={touch}
                        onKeyDown={touch}
                        {...style.attrs(
                            lattice.cell,
                            lattice.figureCell,
                            styles.stage,
                            isBeside() ? styles.half : styles.whole,
                            form() === "phone" && styles.wide,
                            form() === "apps" && styles.alone,
                        )}
                    >
                        <SpaceWindow />
                    </div>

                    {/* Your agent, over the assistants to pick from */}
                    <Show when={hasAgent()}>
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
                    <Show when={form() === "terminal"}>
                        <div {...style.attrs(lattice.cell, lattice.figureCell, styles.side)}>
                            <Terminal />
                        </div>
                    </Show>

                    {/* Another app of yours */}
                    <Show when={form() === "apps" && !isNarrow()}>
                        <div
                            onPointerDown={touch}
                            onKeyDown={touch}
                            {...style.attrs(lattice.cell, lattice.figureCell, styles.side)}
                        >
                            <SecondWindow isRunning={isWatched()} />
                        </div>
                    </Show>

                    {/* Your phone */}
                    <Show when={form() === "phone"}>
                        <div
                            {...style.attrs(
                                lattice.cell,
                                lattice.figureCell,
                                styles.side,
                                styles.slim,
                            )}
                        >
                            <Device name="phone" />
                        </div>
                    </Show>

                    {/* Notes on both */}
                    <NoteLines state={notes} />
                    <Notes state={notes} />
                    <NoteList state={notes} />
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
        gridTemplateRows: { default: "auto auto minmax(0, 1fr) auto", [screen.narrow]: "auto" },
        height: { default: `max(${measure.section}, 44rem)`, [screen.narrow]: "auto" },
    },
    // leave room for a note on each side of both windows
    flanked: {
        maxWidth: {
            default: "clamp(46rem, 100vw - 34rem, 76rem)",
            [screen.narrow]: measure.width,
        },
    },
    scenes: {
        gridColumn: "1 / -1",
        minWidth: 0,
        boxSizing: "border-box",
        // run as wide as the header, over the notes beside the app
        inlineSize: { default: "min(76rem, 100vw - 4rem)", [media.maxLg]: "100%" },
        marginInline: {
            default: "calc((100% - min(76rem, 100vw - 4rem)) / 2)",
            [media.maxLg]: 0,
        },
        paddingBlockEnd: "0.75rem",
        paddingInline: { default: 0, [media.maxLg]: measure.inset },
    },
    stage: {
        containerType: "inline-size",
        gridTemplateRows: { default: "minmax(0, 1fr)", [screen.narrow]: NARROW_HEIGHT },
    },
    // stand in the middle, room for notes on both sides
    whole: {
        boxSizing: "border-box",
        gridColumn: "1 / -1",
        inlineSize: { default: "clamp(46rem, 100vw - 34rem, 76rem)", [screen.narrow]: "100%" },
        justifySelf: "center",
        paddingInlineEnd: { default: "1.25rem", [media.maxLg]: measure.inset },
        paddingInlineStart: { default: "1.25rem", [media.maxLg]: measure.inset },
    },
    // stand beside your agent or your terminal, left out in a narrow window
    half: {
        display: { default: "grid", [media.maxLg]: "none" },
        gridColumn: { default: "1 / 7", [media.maxLg]: "1 / -1" },
        paddingInlineStart: { default: "1.25rem", [media.maxLg]: measure.inset },
    },
    // leave a phone its width, and stand in for it in a narrow window
    wide: { display: "grid", gridColumn: { default: "1 / 8", [media.maxLg]: "1 / -1" } },
    // keep the first of two apps in a narrow window
    alone: { display: "grid" },
    slim: {
        display: { default: "grid", [media.maxLg]: "none" },
        gridColumn: "8 / -1",
    },
    side: {
        gridColumn: { default: "7 / -1", [media.maxLg]: "1 / -1" },
        gridTemplateRows: { default: "minmax(0, 1fr)", [screen.narrow]: NARROW_HEIGHT },
        paddingInlineEnd: { default: "1.25rem", [media.maxLg]: measure.inset },
        position: "relative",
    },
});
