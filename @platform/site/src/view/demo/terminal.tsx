import { t } from "@destack/locale";
import * as style from "@destack/style";
import { font } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, For, untrack, useLocale } from "@destack/view";
import { browserStyles } from "../home/figure/browser";
import { Cast } from "../home/figure/cast";
import { ink } from "../home/command/terminal.stylex";
import { TrafficLights } from "../layout/window";
import { useDemo } from "./demo";
import { CommandLine, type Line, type Run } from "./line";

/** The most commands the session keeps. */
const RUN_LIMIT = 8;

/** The command the session starts with, whose output follows the app beside. */
const FIRST_COMMAND = "destack tasks --watch";

/** Draw a terminal on your space: it lists what the app beside shows, and runs what you type. */
export function Terminal() {
    // run the command of each place shown
    const demo = useDemo();
    const locale = useLocale();
    const line = new CommandLine(demo, (message) => locale().render(message));
    const [runs, setRuns] = createSignal<readonly Run[]>([line.run(FIRST_COMMAND)], {
        ownedWrite: true,
    });
    const run = (words: string) => {
        const next = untrack(() => line.run(words));
        setRuns((all) => [...all, next].slice(-RUN_LIMIT));
    };
    createEffect(
        () => line.commandOf(demo().shot()),
        (words) => {
            if (words !== FIRST_COMMAND) {
                run(words);
            }
        },
    );

    // keep the last line in view
    const [session, setSession] = createSignal<HTMLElement>();
    createEffect(
        () => [session(), runs()] as const,
        ([element]) => {
            element?.scrollTo({ top: element.scrollHeight });
        },
    );

    // run what the reader typed
    let field: HTMLInputElement | undefined;
    const enter = (event: SubmitEvent) => {
        event.preventDefault();
        const words = field?.value.trim() ?? "";
        if (field !== undefined && words !== "") {
            field.value = "";
            run(words);
        }
    };

    return (
        <Cast>
            <div
                data-component="Terminal"
                onClick={() => {
                    // focus the prompt, unless the reader selects text
                    if (getSelection()?.isCollapsed !== false) {
                        field?.focus({ preventScroll: true });
                    }
                }}
                {...style.attrs(browserStyles.browser, styles.window)}
            >
                {/* Title bar */}
                <span {...style.attrs(styles.bar)}>
                    <TrafficLights />
                    <span {...style.attrs(styles.title)}>~ — destack</span>
                </span>

                {/* Session */}
                <div ref={setSession} dir="ltr" {...style.attrs(styles.session)}>
                    <For each={runs()}>
                        {({ words, output }, index) => (
                            <>
                                <span
                                    data-note={
                                        index() === runs().length - 1 ? "command" : undefined
                                    }
                                >
                                    <span {...style.attrs(styles.accent)}>$</span> {words}
                                </span>
                                <div {...style.attrs(styles.output)}>
                                    <For each={output()}>{(each) => <Output line={each} />}</For>
                                </div>
                            </>
                        )}
                    </For>

                    {/* Prompt */}
                    <form data-note="prompt" onSubmit={enter} {...style.attrs(styles.prompt)}>
                        <span {...style.attrs(styles.accent)}>$</span>
                        <input
                            ref={(element) => {
                                field = element;
                            }}
                            aria-label={locale().render(t.context("label")`Command`)}
                            placeholder={`destack task new --title "${locale().render(t`Redraw the teapot`)}"`}
                            autocomplete="off"
                            autocapitalize="off"
                            spellcheck={false}
                            {...style.attrs(styles.field)}
                        />
                    </form>
                </div>
            </div>
        </Cast>
    );
}

/** Draw a line a command prints: its cells, the last one at the end. */
function Output(properties: { readonly line: Line }) {
    return (
        <span {...style.attrs(styles.line)}>
            <For each={properties.line.cells}>
                {(cell, index) => (
                    <span
                        {...style.attrs(
                            index() === properties.line.wide ? styles.wide : styles.narrow,
                            properties.line.tone === "done" && index() !== properties.line.wide
                                ? styles.done
                                : index() !== properties.line.wide && styles.muted,
                        )}
                    >
                        {cell}
                    </span>
                )}
            </For>
        </span>
    );
}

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
        gridTemplateColumns: "3.25rem 1fr 3.25rem",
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
        gridTemplateColumns: "minmax(0, 1fr)",
        overflowY: "auto",
        paddingBlockEnd: "1rem",
        paddingInline: "1rem",
        scrollbarWidth: "none",
    },
    command: { justifySelf: "start" },
    output: { display: "grid", paddingBlockEnd: "0.75rem" },
    line: { columnGap: "0.75rem", display: "flex", minWidth: 0 },
    wide: {
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    narrow: { flexShrink: 0 },
    accent: { color: ink.accent },
    muted: { color: ink.muted },
    done: { color: ink.done },
    prompt: { display: "flex", gap: "0.6em" },
    field: {
        "::placeholder": { color: ink.muted, opacity: 0.6 },
        backgroundColor: "transparent",
        borderWidth: 0,
        caretColor: ink.accent,
        color: "inherit",
        flexGrow: 1,
        font: "inherit",
        // keep iOS from zooming in on a smaller field
        fontSize: { default: "inherit", "@media (pointer: coarse)": "16px" },
        minWidth: 0,
        outlineStyle: "none",
        padding: 0,
    },
});
