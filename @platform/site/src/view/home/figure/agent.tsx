import type { IconName } from "@destack/icon";
import { LOGO_COLORS } from "@destack/icon/logo";
import * as style from "@destack/style";
import { Icon } from "@destack/ui/icon";
import { type Accessor, createContext, useContext } from "@destack/view";

/** The assistants that run as chat apps, in the order the dock shows them. */
export const chatApps = ["Claude", "ChatGPT", "Gemini", "Grok", "Muse"] as const;

/** The assistants that run in a terminal, in the order the dock shows them. */
export const terminals = ["Claude Code", "Codex", "Grok Build", "opencode"] as const;

/** The assistants your agent can be, in the dock's order: chat apps, then terminals. */
export const assistants = [...chatApps, ...terminals] as const;

/** An assistant that runs as a chat app. */
export type ChatApp = (typeof chatApps)[number];

/** An assistant that runs in a terminal. */
export type Terminal = (typeof terminals)[number];

/** One assistant your agent can be. */
export type Assistant = ChatApp | Terminal;

/** Each assistant's app icon: its mark, the mark's colour and its ground. */
const ICONS: Readonly<Record<Assistant, readonly [icon: IconName, tint: string, ground: string]>> =
    {
        Claude: ["logo/claude", "#ffffff", "#d97757"],
        ChatGPT: ["logo/openai", "#ffffff", "#0d0d0d"],
        Gemini: ["logo/googlegemini", LOGO_COLORS["logo/googlegemini"], "#ffffff"],
        Grok: ["logo/grok", "#ffffff", "#0d0d0d"],
        Muse: ["logo/muse", LOGO_COLORS["logo/muse"], "#ffffff"],
        "Claude Code": ["logo/claude", "#d97757", "#1f1e1d"],
        Codex: ["logo/codex", "#ffffff", "#4b53e8"],
        "Grok Build": ["logo/grok", "#0d0d0d", "#f3f3f3"],
        opencode: ["logo/opencode", "#ffffff", "#0d0d0d"],
    };

/** The assistant your agent is in a section, which its chat, dock and apps all show. */
export const AssistantContext = createContext<Accessor<Assistant>>(() => "Claude");

/** Report whether an assistant runs in a terminal. */
export function isTerminal(assistant: Assistant): assistant is Terminal {
    return terminals.some((terminal) => terminal === assistant);
}

/** Return the ground of an assistant's app icon. */
export function groundOf(assistant: Assistant): string {
    return ICONS[assistant][2];
}

/** Draw your agent as the assistant it is: the assistant's mark on its ground. */
export function AgentAvatar(properties: { size: "glyph" | "small" | "large" | "fill" }) {
    // read the assistant your agent is
    const assistant = useContext(AssistantContext);

    return (
        <span
            aria-hidden="true"
            title={assistant()}
            style={{ "background-color": groundOf(assistant()) }}
            {...style.attrs(styles.avatar, sizes[properties.size])}
        >
            <AssistantMark assistant={assistant()} />
        </span>
    );
}

/** Draw an assistant's mark filling its box in its colour. */
export function AssistantMark(properties: { assistant: Assistant }) {
    const mark = () => ICONS[properties.assistant];

    return <Icon icon={mark()[0]} xstyle={[styles.mark, styles.tinted(mark()[1])]} />;
}

/** The avatar's sizes: a glyph, a tile as tall as a small avatar, a larger tile, or its box's. */
const sizes = style.create({
    glyph: { height: "1rem", width: "1rem" },
    small: { height: "1.5rem", width: "1.5rem" },
    large: { height: "1.75rem", width: "1.75rem" },
    fill: { height: "100%", width: "100%" },
});

/** The avatar styles. */
const styles = style.create({
    avatar: {
        alignItems: "center",
        borderRadius: "50%",
        boxShadow: "inset 0 0 0 1px color-mix(in oklab, black 8%, transparent)",
        display: "inline-flex",
        flexShrink: 0,
        justifyContent: "center",
    },
    mark: {
        display: "block",
        height: "62%",
        width: "62%",
    },
    tinted: (color: string) => ({ color }),
});
