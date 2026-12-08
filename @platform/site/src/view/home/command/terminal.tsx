import { present } from "@destack/schema";
import * as style from "@destack/style";
import { font } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useContext } from "@destack/view";

import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { AssistantContext, type Terminal, terminals } from "../figure/agent";
import { Cast } from "../figure/cast";
import { useStory } from "../stack/story";
import { Streamed, Typed } from "./chat";
import type { Item, Moment } from "./scene";

/** Each terminal's own words and marks: its command, work line, footer, and accent bars. */
const TERMINALS: Readonly<
    Record<
        Terminal,
        {
            readonly command: string;
            readonly working: string;
            readonly footer: readonly string[];
            readonly isBarred: boolean;
        }
    >
> = {
    "Claude Code": {
        command: "claude",
        working: "✻ Building… (esc to interrupt)",
        footer: ["? for shortcuts", "destack connected"],
        isBarred: false,
    },
    opencode: {
        command: "opencode",
        working: "⠋ Working… (esc to interrupt)",
        footer: ["build · Opus 5.5", "ctrl+p commands"],
        isBarred: true,
    },
};

/** Draw a terminal agent's session a turn at a time, with your space connected. */
export function AgentTerminal(properties: { moment: Moment }) {
    // read the terminal the session runs in
    const assistant = useContext(AssistantContext);
    const terminal = () =>
        present(
            terminals.find((each) => each === assistant()),
            "terminal assistant",
        );
    const words = () => TERMINALS[terminal()];

    return (
        <Cast>
            <div
                data-component="AgentTerminal"
                data-assistant={terminal()}
                {...style.attrs(browserStyles.browser, styles.window)}
            >
                {/* title bar */}
                <span {...style.attrs(styles.bar)}>
                    <TrafficLights />
                    <span {...style.attrs(styles.title)}>~/space — {words().command}</span>
                </span>

                {/* the session, newest at the bottom */}
                <div {...style.attrs(styles.session)}>
                    <For each={properties.moment.items}>
                        {(item) => (
                            <TerminalItem
                                item={item}
                                terminal={terminal()}
                                isBarred={words().isBarred}
                                isRunning={item === properties.moment.running}
                                isDeciding={item === properties.moment.deciding}
                                isPressed={item === properties.moment.pressed}
                                isBuilding={item === properties.moment.building}
                                words={
                                    properties.moment.streaming?.item === item
                                        ? properties.moment.streaming.words
                                        : undefined
                                }
                            />
                        )}
                    </For>
                    <Show when={properties.moment.isWorking}>
                        <span {...style.attrs(styles.accent)}>{words().working}</span>
                    </Show>
                </div>

                {/* prompt, then the footer */}
                <span {...style.attrs(styles.prompt, words().isBarred && styles.promptBarred)}>
                    <span {...style.attrs(styles.muted)}>{">"}</span>
                    <Typed text={properties.moment.typing} placeholder="" />
                </span>
                <span {...style.attrs(styles.footer)}>
                    <For each={words().footer}>{(each) => <span>{each}</span>}</For>
                </span>
            </div>
        </Cast>
    );
}

/** Draw one item of the session as terminal lines. */
function TerminalItem(properties: {
    item: Item;
    terminal: Terminal;
    isBarred: boolean;
    isRunning: boolean;
    isDeciding: boolean;
    isPressed: boolean;
    isBuilding: boolean;
    words: number | undefined;
}): JSX.Element {
    // read the story the app's rows tell
    const story = useStory();
    const item = properties.item;

    // your message
    if (item.kind === "ask") {
        return (
            <span {...style.attrs(styles.ask, properties.isBarred && styles.askBarred)}>
                {`> ${item.text}`}
            </span>
        );
    }
    // a tool the agent runs, then its result under it
    else if (item.kind === "call") {
        return (
            <span {...style.attrs(styles.block)}>
                <span>
                    <span {...style.attrs(properties.isRunning ? styles.muted : styles.done)}>
                        ⏺
                    </span>{" "}
                    <b>destack</b> {properties.isRunning ? item.running : item.title}
                </span>
                <Show when={!properties.isRunning}>
                    <span {...style.attrs(styles.result)}>⎿ {item.response}</span>
                </Show>
            </span>
        );
    }
    // an approval as a numbered choice while you decide, then its outcome
    else if (item.kind === "approval") {
        return (
            <Show
                when={properties.isDeciding}
                fallback={
                    <span {...style.attrs(styles.block)}>
                        <span>
                            <span {...style.attrs(styles.done)}>⏺</span> {properties.terminal}{" "}
                            {item.text}
                        </span>
                        <span {...style.attrs(styles.result)}>⎿ {item.outcome}</span>
                    </span>
                }
            >
                <span {...style.attrs(styles.choice)}>
                    <span>
                        {properties.terminal} {item.text}
                    </span>
                    <span {...style.attrs(styles.muted)}>Do you want to proceed?</span>
                    <span {...style.attrs(styles.accent)}>
                        {properties.isPressed ? "❯ 1. Yes" : "  1. Yes"}
                    </span>
                    <span>
                        {item.grant === "chat"
                            ? "  2. Yes, and allow for this session"
                            : "  2. Yes, and don't ask again"}
                    </span>
                    <span> 3. No</span>
                </span>
            </Show>
        );
    }
    // an app the agent made, live in your space
    else if (item.kind === "app") {
        return (
            <span {...style.attrs(styles.block)}>
                <span>
                    <span {...style.attrs(styles.done)}>⏺</span> <b>{item.title}</b>{" "}
                    <span {...style.attrs(styles.live)}>● {item.badge}</span>
                </span>
                {item.rows(story()).map(([name, asked, state]) => (
                    <span {...style.attrs(styles.result)}>
                        ⎿ {name}{" "}
                        <span {...style.attrs(styles.muted)}>
                            {asked} · {state}
                        </span>
                    </span>
                ))}
                <Show when={!properties.isBuilding}>
                    <span {...style.attrs(styles.result, styles.muted)}>⎿ {item.note}</span>
                </Show>
            </span>
        );
    }
    // the reply, streamed in
    else {
        return (
            <span {...style.attrs(styles.block)}>
                <span>
                    <span {...style.attrs(styles.reply)}>⏺</span>{" "}
                    <Streamed text={item.text} words={properties.words} />
                </span>
            </span>
        );
    }
}

/** The colours of the terminal, a dark one in either appearance. */
const ink = {
    ground: "#1f1e1d",
    text: "#e8e6dc",
    muted: "#8f8d84",
    border: "#4a4945",
    accent: "#d97757",
    done: "#7fc493",
    ask: "#2c2b29",
};

/** The terminal styles. */
const styles = style.create({
    // window
    window: {
        backgroundColor: ink.ground,
        color: ink.text,
        display: "grid",
        fontFamily: font.code,
        fontSize: "0.8125rem",
        gridTemplateRows: "auto minmax(0, 1fr) auto auto",
        height: "100%",
        lineHeight: 1.55,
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

    // session
    session: {
        alignContent: "end",
        display: "grid",
        gap: "0.75rem",
        overflow: "hidden",
        paddingInline: "1rem",
        paddingBlockEnd: "0.75rem",
    },
    block: {
        display: "grid",
    },
    ask: {
        backgroundColor: ink.ask,
        color: ink.muted,
        paddingBlock: "0.25rem",
        paddingInline: "0.5rem",
    },
    askBarred: {
        borderInlineStartColor: ink.accent,
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: "2px",
        color: ink.text,
    },
    result: {
        color: ink.muted,
        paddingInlineStart: "1.25rem",
    },
    choice: {
        borderColor: ink.accent,
        borderRadius: "0.375rem",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "grid",
        paddingBlock: "0.5rem",
        paddingInline: "0.75rem",
        whiteSpace: "pre",
    },

    // prompt
    prompt: {
        alignItems: "baseline",
        borderColor: ink.border,
        borderRadius: "0.375rem",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "flex",
        gap: "0.5rem",
        marginInline: "0.75rem",
        minHeight: "2.25rem",
        paddingBlock: "0.375rem",
        paddingInline: "0.625rem",
    },
    promptBarred: {
        borderColor: "transparent",
        backgroundColor: ink.ask,
        borderInlineStartColor: ink.accent,
        borderInlineStartWidth: "2px",
        borderRadius: 0,
    },
    footer: {
        color: ink.muted,
        display: "flex",
        fontSize: "0.75rem",
        justifyContent: "space-between",
        paddingBlockEnd: "0.625rem",
        paddingBlockStart: "0.375rem",
        paddingInline: "1rem",
    },

    // marks
    muted: {
        color: ink.muted,
    },
    accent: {
        color: ink.accent,
    },
    done: {
        color: ink.done,
    },
    reply: {
        color: ink.text,
    },
    live: {
        color: ink.done,
    },
});
