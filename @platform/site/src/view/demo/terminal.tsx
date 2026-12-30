import { t } from "@destack/locale";
import * as style from "@destack/style";
import { font, motion } from "@destack/theme/tokens.stylex";
import { For, Show, untrack, useLocale } from "@destack/view";
import { browserStyles } from "../home/figure/browser";
import { Cast } from "../home/figure/cast";
import { ink } from "../home/command/terminal.stylex";
import { TrafficLights } from "../layout/window";
import { useDemo } from "./demo";
import { TASK_STATES, type TaskState } from "./object";

/** The mark before each state, as the command line prints it. */
const MARKS: Readonly<Record<TaskState, string>> = {
    todo: "○",
    started: "◐",
    review: "◑",
    done: "●",
};

/** The task created on the command line. */
const CREATED = "TASK-9";

/** Draw a terminal that watches your tasks, printing each change made in the browser. */
export function Terminal() {
    // follow the tasks, and what last changed
    const demo = useDemo();
    const locale = useLocale();
    const tasks = () => demo().space.tasks.all();
    const first = untrack(() => demo().space.changes.all().length);
    const last = () => {
        const change = demo().space.changes.all().slice(first).at(-1);

        return change === undefined
            ? undefined
            : `${change.object} ${demo().space.contacts.find(change.by)?.title ?? ""} ${change.text}`;
    };

    return (
        <Cast>
            <div
                data-component="Terminal"
                data-note="terminal"
                {...style.attrs(browserStyles.browser, styles.window)}
            >
                {/* Title bar */}
                <span {...style.attrs(styles.bar)}>
                    <TrafficLights />
                    <span {...style.attrs(styles.title)}>~ — destack</span>
                </span>

                {/* Session */}
                <div dir="ltr" {...style.attrs(styles.session)}>
                    <Prompt words="destack login" />
                    <span {...style.attrs(styles.muted)}>
                        {locale().render(t`signed in to destack.space/@florian`)}
                    </span>
                    <Show when={demo().space.tasks.find(CREATED)}>
                        {(task) => (
                            <>
                                <Prompt words={`destack task new "${task().title}"`} />
                                <span data-note="created" {...style.attrs(styles.created)}>
                                    <span {...style.attrs(styles.done)}>✓</span>{" "}
                                    {locale().render(t`${task().title} created`)}{" "}
                                    <span {...style.attrs(styles.muted)}>{CREATED}</span>
                                </span>
                            </>
                        )}
                    </Show>
                    <Prompt words="destack tasks --watch" />
                    <div data-note="table" {...style.attrs(styles.table)}>
                        <For each={tasks()} keyed={({ id }) => id}>
                            {(task) => (
                                <>
                                    <span {...style.attrs(styles.muted)}>{task().id}</span>
                                    <span {...style.attrs(styles.line)}>{task().title}</span>
                                    <span
                                        {...style.attrs(
                                            task().state === "done" ? styles.done : styles.muted,
                                        )}
                                    >
                                        {MARKS[task().state]}{" "}
                                        {locale().render(TASK_STATES[task().state].label)}
                                    </span>
                                </>
                            )}
                        </For>
                    </div>
                    <span {...style.attrs(styles.muted)}>{last()}</span>
                    <span {...style.attrs(styles.cursor)} />
                </div>
            </div>
        </Cast>
    );
}

/** Draw a command typed at the prompt. */
function Prompt(properties: { readonly words: string }) {
    return (
        <span data-note="command" {...style.attrs(styles.prompt)}>
            <span {...style.attrs(styles.accent)}>$</span> {properties.words}
        </span>
    );
}

/** Blink a cursor. */
const blink = style.keyframes({ "0%, 49%": { opacity: 1 }, "50%, 100%": { opacity: 0 } });

/** The styles of the terminal. */
const styles = style.create({
    window: {
        backgroundColor: ink.ground,
        color: ink.text,
        fontFamily: font.code,
        fontSize: "0.8125rem",
        gridTemplateRows: "auto minmax(0, 1fr)",
        lineHeight: 1.6,
    },
    bar: {
        alignItems: "center",
        display: "grid",
        gridTemplateColumns: "auto 1fr auto",
        paddingBlock: "0.625rem",
        paddingInline: "0.75rem",
    },
    title: {
        color: ink.muted,
        fontFamily: font.text,
        fontSize: "0.75rem",
        textAlign: "center",
    },
    session: {
        alignContent: "start",
        display: "grid",
        gap: "0.5rem",
        overflow: "hidden",
        paddingBlockEnd: "1rem",
        paddingInline: "1rem",
    },
    prompt: { justifySelf: "start" },
    created: { justifySelf: "start" },
    accent: { color: ink.accent },
    muted: { color: ink.muted },
    done: { color: ink.done },
    line: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    table: {
        columnGap: "0.75rem",
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
    },
    cursor: {
        animationDuration: `calc(3 * ${motion.durationLong})`,
        animationIterationCount: "infinite",
        animationName: {
            default: blink,
            "@media (prefers-reduced-motion: reduce)": "none",
        },
        animationTimingFunction: motion.easingStandard,
        backgroundColor: ink.text,
        blockSize: "1.1em",
        inlineSize: "0.55em",
    },
});
