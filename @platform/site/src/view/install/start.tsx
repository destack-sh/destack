import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, font, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { CopyButton } from "@destack/ui/copy-button";
import { Icon } from "@destack/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@destack/ui/popover";
import { For, type JSX, Show, useEnvironment, useLocale } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";

import { agentPrompt, installCommand, product, setupGuide } from "../content/site";
import { createDownloads } from "./download";

/** An agent on the reader's computer, which opens with a prompt from a link. */
type LinkedAgent = {
    /** Its name. */
    readonly name: string;
    /** Its logo. */
    readonly icon: IconName;
    /** Write the link that opens it with a prompt, which the reader still sends. */
    readonly link: (prompt: string) => string;
};

/** The agents whose desktop apps open from a link, as each documents it. */
const AGENTS: readonly LinkedAgent[] = [
    {
        name: "Claude",
        icon: "logo/claude",
        link: (prompt) => `claude://code/new?q=${encodeURIComponent(prompt)}`,
    },
    {
        name: "ChatGPT",
        icon: "logo/openai",
        link: (prompt) => `codex://new?prompt=${encodeURIComponent(prompt)}`,
    },
];

/** Offer the two ways in: install Destack, or open it in the browser. */
export function Start() {
    const locale = useLocale();

    return (
        <div {...style.attrs(styles.start)}>
            {/* Install */}
            <span {...style.attrs(styles.install)}>
                <Popover>
                    <PopoverTrigger
                        render={(attributes) => (
                            <Button {...attributes} size="lg" xstyle={styles.action} />
                        )}
                    >
                        <Icon icon="download" size={18} />
                        {locale().render(t.context("action")`install`)}
                    </PopoverTrigger>
                    <PopoverContent align="end" width="fit" xstyle={styles.content}>
                        <AgentInstall />
                        <AppInstall />
                        <TerminalInstall />
                    </PopoverContent>
                </Popover>
            </span>

            {/* Open */}
            <Button
                size="lg"
                variant="outline"
                xstyle={[styles.action, styles.open]}
                render={(attributes) => <a {...attributes} href={product} />}
            >
                {locale().render(t.context("action")`open`)}
                <Icon icon="arrow-up-right" size={18} />
            </Button>
        </div>
    );
}

/** Hand the setup to the reader's agent: open one with the prompt, or copy it for any other. */
function AgentInstall() {
    // copy the prompt too, for an agent that is not installed
    const locale = useLocale();
    const { navigation } = useEnvironment();
    const prompt = () => locale().render(agentPrompt(setupGuide));
    const open = (agent: LinkedAgent) => {
        writeClipboard(prompt()).catch(reportError);
        navigation.assign(agent.link(prompt()));
    };

    return (
        <InstallOption icon="bot" title={locale().render(t.context("title")`ask your agent`)}>
            <Command value={prompt()} />
            <div {...style.attrs(styles.agents)}>
                <For each={AGENTS}>
                    {(agent) => (
                        <Button
                            variant="outline"
                            aria-label={locale().render(t`Open in ${agent.name}`)}
                            xstyle={styles.agent}
                            onClick={() => open(agent)}
                        >
                            <Icon icon={agent.icon} size={16} />
                            {agent.name}
                        </Button>
                    )}
                </For>

                {/* copy the command that starts Grok Build, which has no link */}
                <CopyButton
                    variant="outline"
                    icon="logo/grok"
                    aria-label={locale().render(t`Copy the command for ${"Grok"}`)}
                    value={`grok "${prompt()}"`}
                    xstyle={styles.agent}
                >
                    Grok
                </CopyButton>
            </div>
        </InstallOption>
    );
}

/** Offer the app for this machine, or for each system where this one has none. */
function AppInstall() {
    // list the build for this machine, else every build
    const locale = useLocale();
    const { downloads, selected, error } = createDownloads();
    const offered = () => {
        const own = selected();

        return own === undefined ? downloads() : [own];
    };

    return (
        <InstallOption icon="laptop" title={locale().render(t.context("title")`get the app`)}>
            <Show when={error()}>{(message) => <p>{message()}</p>}</Show>
            <For each={offered()}>
                {(download) => (
                    <Button
                        variant="outline"
                        xstyle={styles.download}
                        render={(attributes) => <a {...attributes} href={download.url} />}
                    >
                        <Icon icon="download" size={16} />
                        {download.file}
                        <span {...style.attrs(styles.system)}>{download.label}</span>
                    </Button>
                )}
            </For>
        </InstallOption>
    );
}

/** Offer the command that installs Destack from a terminal. */
function TerminalInstall() {
    const locale = useLocale();

    return (
        <InstallOption
            icon="terminal"
            title={locale().render(t.context("title")`use the terminal`)}
        >
            <Command value={installCommand} />
        </InstallOption>
    );
}

/** Draw a way to install under its title. */
function InstallOption(properties: {
    readonly icon: IconName;
    readonly title: string;
    readonly children: JSX.Element;
}) {
    return (
        <section {...style.attrs(styles.option)}>
            <h2 {...style.attrs(text.sm, styles.title)}>
                <Icon icon={properties.icon} size={16} />
                {properties.title}
            </h2>
            {properties.children}
        </section>
    );
}

/** Draw text to paste elsewhere, with a button that copies it. */
function Command(properties: { readonly value: string }) {
    const locale = useLocale();

    return (
        <div {...style.attrs(styles.command)}>
            <code {...style.attrs(text.xs, styles.code)}>{properties.value}</code>
            <CopyButton
                variant="ghost"
                size="sm"
                value={properties.value}
                label={locale().render(t.context("action")`Copy`)}
            />
        </div>
    );
}

/** The styles of the ways to start. */
const styles = style.create({
    start: { alignItems: "center", display: "flex", gap: "0.5rem" },
    // leave out the install on a phone, which runs Destack in its browser
    install: { display: { default: "inline-flex", [media.maxMd]: "none" } },
    action: {
        blockSize: "2.5rem",
        borderRadius: radius[5],
        fontWeight: weight.semibold,
        justifyContent: "center",
        paddingInline: "1rem",
    },
    // stand on the sky as a card does
    open: { backgroundColor: color.background, borderColor: "transparent" },
    content: { inlineSize: "24rem", padding: 0 },
    option: {
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: { default: "1px", ":first-child": 0 },
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        padding: space[4],
    },
    title: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.semibold,
        gap: space[2],
    },
    command: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: radius[3],
        display: "flex",
        gap: space[1],
        justifyContent: "space-between",
        paddingBlock: space[1],
        paddingInlineEnd: space[1],
        paddingInlineStart: space[3],
    },
    code: {
        fontFamily: font.code,
        minInlineSize: 0,
        overflowX: "auto",
        whiteSpace: "nowrap",
    },
    agents: { display: "grid", gap: space[2], gridTemplateColumns: "repeat(3, 1fr)" },
    agent: { paddingInline: space[2] },
    download: { justifyContent: "flex-start" },
    system: { color: color.mutedForeground, marginInlineStart: "auto" },
});
