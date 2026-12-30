import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { color, radius } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { createSignal, Show, useLocale } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Timeout } from "@destack/view/primitives/timer";

import { agentPrompt, product, setupGuide } from "../content/site";
import { createDownloads } from "./download";

/** How long the button tells what came of a press, long enough to read it. */
const TOLD_MILLISECONDS = 4000;

/** What came of copying the prompt: nothing yet, copied, or refused by the browser. */
type Outcome = "idle" | "copied" | "refused";

/** Offer the ways to start: the prompt for an agent, then the download for this machine. */
export function Start() {
    // offer the product itself on a machine without a build
    const { selected } = createDownloads();
    const locale = useLocale();

    return (
        <div {...style.attrs(styles.start)}>
            {/* Product, for a person who has it, in a wide window */}
            <Show when={selected()}>
                <span {...style.attrs(styles.wide)}>
                    <Button
                        variant="ghost"
                        render={(attributes) => <a {...attributes} href={product} />}
                    >
                        {locale().render(t.context("action")`open`)}
                    </Button>
                </span>
            </Show>

            {/* Prompt, under the page on a phone */}
            <span {...style.attrs(styles.wide)}>
                <AgentPrompt />
            </span>

            {/* Download */}
            <Button
                size="lg"
                xstyle={styles.action}
                render={(attributes) => <a {...attributes} href={selected()?.url ?? product} />}
            >
                <Icon icon={selected() === undefined ? "arrow-up-right" : "download"} />
                {locale().render(
                    selected() === undefined
                        ? t.context("action")`open`
                        : t.context("action")`download`,
                )}
            </Button>
        </div>
    );
}

/** Copy the prompt that sets up Destack with an agent. */
export function AgentPrompt() {
    // copy the prompt, then tell what came of it for a while
    const locale = useLocale();
    const [outcome, setOutcome] = createSignal<Outcome>("idle", { ownedWrite: true });
    const timeout = new Timeout();
    const tell = (next: Outcome) => {
        setOutcome(next);
        timeout.set(() => setOutcome("idle"), TOLD_MILLISECONDS);
    };
    const copy = () =>
        void writeClipboard(locale().render(agentPrompt(setupGuide))).then(
            () => tell("copied"),
            () => tell("refused"),
        );

    return (
        <button
            type="button"
            title={locale().render(t.context("action")`Copy the prompt`)}
            onClick={copy}
            {...style.attrs(state.focus, styles.agent)}
        >
            <Icon icon="bot" size={18} />

            {/* keep the width of the prompt while it tells what came of it */}
            <span {...style.attrs(styles.words, outcome() === "copied" && styles.hidden)}>
                {locale().render(agentPrompt(new URL(setupGuide).host))}
            </span>
            <Show when={outcome() === "copied"}>
                <span role="status" {...style.attrs(styles.words, styles.told)}>
                    {locale().render(t`copied, paste it to your agent`)}
                </span>
            </Show>
            <Icon icon={outcome() === "copied" ? "check" : "copy"} size={14} />
        </button>
    );
}

/** The styles of the ways to start. */
const styles = style.create({
    start: {
        alignItems: "center",
        display: "flex",
        gap: "0.5rem",
    },
    wide: { display: { default: "inline-flex", [media.maxMd]: "none" } },
    action: { blockSize: "2.5rem", borderRadius: radius[5], paddingInline: "1rem" },
    agent: {
        alignItems: "center",
        backgroundColor: {
            default: color.popover,
            ":hover": { default: null, [media.hover]: color.muted },
        },
        blockSize: "2.5rem",
        borderRadius: radius[5],
        borderWidth: 0,
        color: color.foreground,
        cursor: "pointer",
        display: "inline-flex",
        fontFamily: "inherit",
        fontSize: "0.9375rem",
        gap: "0.625rem",
        paddingInline: "1rem",
        position: "relative",
    },
    words: { whiteSpace: "nowrap" },
    hidden: { visibility: "hidden" },
    told: { insetInlineStart: "2.75rem", position: "absolute" },
});
