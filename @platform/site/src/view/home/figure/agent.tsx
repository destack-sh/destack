import * as style from "@destack/style";
import { type Accessor, createContext, Show, useContext } from "@destack/view";

/** The icon name that stands for your agent, drawn as its avatar instead of a glyph. */
const AGENT = "agent";

/** The assistants your agent can be, in the order the dock shows them. */
export const assistants = ["Claude", "ChatGPT", "Gemini", "Grok", "Muse"] as const;

/** One assistant your agent can be. */
export type Assistant = (typeof assistants)[number];

/** Each assistant's app icon: its mark, the mark's colour or null for its own, and its ground. */
const ICONS: Readonly<
    Record<Assistant, readonly [icon: string, tint: string | null, ground: string]>
> = {
    Claude: ["claude", "#ffffff", "#d97757"],
    ChatGPT: ["openai", "#ffffff", "#0d0d0d"],
    Gemini: ["gemini", null, "#ffffff"],
    Grok: ["grok", "#ffffff", "#0d0d0d"],
    Muse: ["muse", null, "#ffffff"],
};

/** The assistant your agent is in a section, which its chat, dock and apps all show. */
export const AssistantContext = createContext<Accessor<Assistant>>(() => "Claude");

/** Report whether an icon stands for your agent, which shows as its avatar instead of a glyph. */
export function isAgent(icon: string): boolean {
    return icon === AGENT;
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

/** Draw an assistant's mark filling its box: in one colour, or in its own colours. */
export function AssistantMark(properties: { assistant: Assistant }) {
    const icon = () => ICONS[properties.assistant][0];

    return (
        <Show
            when={ICONS[properties.assistant][1]}
            fallback={<img alt="" src={`/diagram/${icon()}.svg`} {...style.attrs(styles.mark)} />}
        >
            {(tint) => (
                <span
                    style={{
                        "background-color": tint(),
                        "mask-image": `url(/diagram/${icon()}.svg)`,
                    }}
                    {...style.attrs(styles.mark, styles.masked)}
                />
            )}
        </Show>
    );
}

/** The avatar's sizes: an in-page glyph, a small or large tile, or its container's full size. */
const sizes = style.create({
    glyph: { height: "1rem", width: "1rem" },
    small: { height: "1.25rem", width: "1.25rem" },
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
    masked: {
        maskPosition: "center",
        maskRepeat: "no-repeat",
        maskSize: "contain",
    },
});
