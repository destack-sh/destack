import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { radius, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuMedia,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { Hint } from "@destack/ui/tooltip";
import { createSignal, For, useEnvironment, useLocale } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Timeout } from "@destack/view/primitives/timer";

import { agentPrompt, product, setupGuide } from "../content/site";
import { createDownloads } from "./download";

/** How long the button tells that the prompt is copied, long enough to read it. */
const TOLD_MILLISECONDS = 4000;

/** An agent on the reader's computer, which opens with a prompt from a link. */
type LinkedAgent = {
    /** Its name. */
    readonly name: string;
    /** Its logo. */
    readonly icon: IconName;
    /** Write the link that opens it with a prompt, which the reader still sends. */
    readonly link: (prompt: string) => string;
};

/** The agents that open from a link, as each documents it. */
const AGENTS: readonly LinkedAgent[] = [
    {
        name: "Claude Code",
        icon: "logo/claude",
        link: (prompt) => `claude-cli://open?q=${encodeURIComponent(prompt)}`,
    },
    {
        name: "Codex",
        icon: "logo/openai",
        link: (prompt) => `codex://new?prompt=${encodeURIComponent(prompt)}`,
    },
    {
        name: "Cursor",
        icon: "logo/cursor",
        link: (prompt) =>
            `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`,
    },
];

/** Offer the ways to start as two buttons alike: your agent, then the download. */
export function Start() {
    // offer the product itself on a machine without a build
    const { selected } = createDownloads();
    const locale = useLocale();

    return (
        <div {...style.attrs(styles.start)}>
            <span {...style.attrs(styles.agent)}>
                <AgentStart />
            </span>
            <Button
                size="lg"
                xstyle={styles.action}
                render={(attributes) => <a {...attributes} href={selected()?.url ?? product} />}
            >
                <Icon icon={selected() === undefined ? "arrow-up-right" : "download"} size={18} />
                {locale().render(
                    selected() === undefined
                        ? t.context("action")`open`
                        : t.context("action")`download`,
                )}
            </Button>
        </div>
    );
}

/** Open the setup prompt in the reader's agent, or copy it for any other. */
function AgentStart() {
    // copy the prompt, and tell so for a while
    const locale = useLocale();
    const { navigation } = useEnvironment();
    const [isCopied, setCopied] = createSignal(false, { ownedWrite: true });
    const timeout = new Timeout();
    const prompt = () => locale().render(agentPrompt(setupGuide));
    const copy = async () => {
        await writeClipboard(prompt());
        setCopied(true);
        timeout.set(() => setCopied(false), TOLD_MILLISECONDS);
    };

    // open an agent, with the prompt copied too for one that is not installed
    const open = (agent: LinkedAgent) => {
        copy().catch(reportError);
        navigation.assign(agent.link(prompt()));
    };

    return (
        <DropdownMenu>
            <Hint text={locale().render(t`your agent sets up Destack for you`)}>
                {(hint) => (
                    <DropdownMenuTrigger
                        {...hint}
                        render={(attributes) => (
                            <Button {...attributes} size="lg" xstyle={styles.action} />
                        )}
                    >
                        <Icon icon={isCopied() ? "check" : "bot"} size={18} />
                        {new URL(setupGuide).host}
                    </DropdownMenuTrigger>
                )}
            </Hint>
            <DropdownMenuContent align="end">
                <DropdownMenuLabel>{prompt()}</DropdownMenuLabel>
                <For each={AGENTS}>
                    {(agent) => (
                        <DropdownMenuItem onSelect={() => open(agent)}>
                            <DropdownMenuMedia>
                                <Icon icon={agent.icon} />
                            </DropdownMenuMedia>
                            {locale().render(t`Open in ${agent.name}`)}
                        </DropdownMenuItem>
                    )}
                </For>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void copy().catch(reportError)}>
                    <DropdownMenuMedia>
                        <Icon icon="copy" />
                    </DropdownMenuMedia>
                    {locale().render(t.context("action")`Copy the prompt`)}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** The styles of the ways to start. */
const styles = style.create({
    start: { alignItems: "center", display: "flex", gap: "0.5rem" },
    // leave out agents on a phone, which has none
    agent: { display: { default: "inline-flex", [media.maxMd]: "none" } },
    // keep both buttons as wide as each other
    action: {
        blockSize: "2.5rem",
        borderRadius: radius[5],
        fontWeight: weight.semibold,
        justifyContent: "center",
        minInlineSize: "8.5rem",
        paddingInline: "1rem",
    },
});
