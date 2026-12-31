import { LOGO_COLORS } from "@destack/icon/logo";
import { media } from "@destack/style/media.stylex";
import { color, font, motion } from "@destack/theme/tokens.stylex";
import { type Message, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { createTimer } from "@destack/view/primitives/timer";
import { createReducedMotion } from "@destack/view/motion";

import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { Favicon } from "../figure/favicon";
import { Icon } from "@destack/ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { assistant, chat, chatgpt, claude, gemini, grok, muse } from "./chat.stylex";
import { brand } from "../../brand";
import {
    type Assistant,
    AssistantContext,
    AssistantMark,
    type ChatApp,
    chatApps,
    groundOf,
    isTerminal,
    terminals,
} from "../figure/agent";
import { AgentTerminal } from "./terminal";
import {
    BEAT,
    CHARACTERS_PER_BEAT,
    type Grant,
    type Item,
    type Moment,
    type Scene,
    WORDS_PER_BEAT,
} from "./scene";
import { Cast } from "../figure/cast";
import { useStory } from "../../demo/story";

/** The sans the assistants' chrome and your messages set in. */
const SANS = 'ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif';

/** The label of a chat's share button. */
const SHARE = t.context("action")`Share`;

/** What a chat says while its assistant works. */
const THINKING = t.context("label")`Thinking`;

/** The size of a dock's icons: 3rem, smaller where 10 icons and 74px of gaps must fit a phone. */
const DOCK_ICON = "clamp(1.5rem, calc((100vw - 7.5rem) / 10), 3rem)";

/** The color of the Destack favicon's tile, `space` of the theme's brand. */
const TILE = "#18172b";

/** The milliseconds a raised window pulses, as long as a short motion. */
const RAISE_DURATION = 320;

/** Count a chat's beats while it runs, carried through the steps two scenes share on a switch. */
export function createBeat(isRunning: () => boolean, scene: () => Scene) {
    // count a beat at a time while the chat runs
    const [beat, setBeat] = createSignal(0);
    createTimer(
        () => setBeat((current) => current + 1),
        () => (isRunning() ? BEAT : false),
        "interval",
    );

    // go on from the steps the scenes share when the scene switches, instead of starting over
    let shown: Scene | undefined;
    createEffect(scene, (next) => {
        const previous = shown;
        shown = next;
        if (previous !== undefined && previous !== next) {
            setBeat((current) => next.resume(previous, current));
        }
    });

    return beat;
}

/** Draw your agent a turn at a time as the assistant it is: a chat app or a terminal session. */
export function AgentChat(properties: { title: string; moment: Moment }) {
    // read the assistant, as a chat app while it is one
    const look = useContext(AssistantContext);
    const app = () => {
        const each = look();

        return isTerminal(each) ? undefined : each;
    };

    return (
        <Show when={app()} fallback={<AgentTerminal moment={properties.moment} />}>
            {(shown) => (
                <ChatWindow look={shown} title={properties.title} moment={properties.moment} />
            )}
        </Show>
    );
}

/** Draw a chat app a turn at a time, with your space connected. */
function ChatWindow(properties: { look: () => ChatApp; title: string; moment: Moment }) {
    // read the reader's language and the chat app the window looks like
    const locale = useLocale();
    const look = properties.look;

    // tell each look's chrome apart, so the shown one fades in over the rest
    const isShown = (candidate: ChatApp) => look() === candidate;

    // settle the conversation into the new look's type each time the look's name changes
    const name = createMemo(() => look());
    const [settles, setSettles] = createSignal(0);
    createEffect(name, () => {
        setSettles((count) => count + 1);
    });

    // send once a message is typed, stop while the assistant works, and rest otherwise
    const send = (): Send =>
        properties.moment.isWorking
            ? "stop"
            : properties.moment.typing === undefined
              ? "idle"
              : "ready";

    // show the assistant at work under the conversation, and its actions once it replied
    const isReplied = () => properties.moment.items.some((item) => item.kind === "reply");

    return (
        <Cast>
            <div
                data-component="AgentChat"
                data-assistant={look()}
                {...style.attrs(browserStyles.browser, styles.window, themes[look()])}
            >
                {/* title bar, one per assistant */}
                <div {...style.attrs(styles.stack)}>
                    <Layer isShown={isShown("Claude")}>
                        <span {...style.attrs(styles.bar)}>
                            <TrafficLights />
                            <Icon icon="panel-left" size={15} />
                            <span {...style.attrs(styles.conversation)}>
                                {properties.title}
                                <Icon icon="chevron-down" size={11} />
                            </span>
                            <span {...style.attrs(styles.barEnd)}>
                                <span {...style.attrs(styles.share)}>{locale().render(SHARE)}</span>
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("ChatGPT")}>
                        <span {...style.attrs(styles.bar)}>
                            <TrafficLights />
                            <Icon icon="panel-left" size={15} />
                            <Icon icon="square-pen" size={15} />
                            <span {...style.attrs(styles.barEnd)}>
                                <span {...style.attrs(styles.share, styles.chatgptShare)}>
                                    <Icon icon="share" size={13} />
                                    {locale().render(SHARE)}
                                </span>
                                <Icon icon="ellipsis" size={15} />
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Grok")}>
                        <span {...style.attrs(styles.bar)}>
                            <TrafficLights />
                            <Icon icon="panel-left" size={15} />
                            <span {...style.attrs(styles.conversation)}>{properties.title}</span>
                            <span {...style.attrs(styles.barEnd)}>
                                <Icon icon="share" size={14} />
                                <Icon icon="ellipsis" size={15} />
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Muse")}>
                        <span {...style.attrs(styles.bar)}>
                            <TrafficLights />
                            <Icon icon="panel-left" size={15} />
                            <span {...style.attrs(styles.conversation)}>{properties.title}</span>
                            <span {...style.attrs(styles.barEnd)}>
                                <span {...style.attrs(styles.share)}>{locale().render(SHARE)}</span>
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Gemini")}>
                        <span {...style.attrs(styles.bar)}>
                            <TrafficLights />
                            <Icon icon="menu" size={16} />
                            <span {...style.attrs(styles.barEnd)}>
                                <Icon icon="layout-grid" size={15} />
                                <span {...style.attrs(styles.avatar)}>F</span>
                            </span>
                        </span>
                    </Layer>
                </div>

                {/* the conversation, newest at the bottom, settling into each assistant's type */}
                <div
                    data-note="messages"
                    {...style.attrs(
                        styles.messages,
                        settles() % 2 === 0 ? styles.settleEven : styles.settleOdd,
                    )}
                >
                    <For each={properties.moment.items}>
                        {(item) => (
                            <ItemView
                                item={item}
                                assistant={look()}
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

                    {/* each assistant at work, then its mark or actions under its reply */}
                    <span {...style.attrs(styles.stack, styles.footer)}>
                        <Layer isShown={isShown("Claude")}>
                            {properties.moment.isWorking ? (
                                <span {...style.attrs(styles.spinning)}>
                                    <Favicon icon="logo/claude" tint={assistant.clay} size={18} />
                                </span>
                            ) : isReplied() ? (
                                <Favicon icon="logo/claude" tint={assistant.clay} size={18} />
                            ) : undefined}
                        </Layer>
                        <Layer isShown={isShown("ChatGPT")}>
                            {properties.moment.isWorking ? (
                                <span {...style.attrs(styles.thinking, styles.shimmer)}>
                                    {locale().render(THINKING)}
                                </span>
                            ) : isReplied() ? (
                                <span {...style.attrs(styles.actions)}>
                                    <Icon icon="copy" size={14} />
                                    <Icon icon="thumbs-up" size={14} />
                                    <Icon icon="thumbs-down" size={14} />
                                    <Icon icon="rotate-cw" size={14} />
                                </span>
                            ) : undefined}
                        </Layer>
                        <Layer isShown={isShown("Gemini")}>
                            {properties.moment.isWorking ? (
                                <span {...style.attrs(styles.spinning)}>
                                    <Favicon
                                        icon="logo/googlegemini"
                                        tint={gemini.spark}
                                        size={18}
                                    />
                                </span>
                            ) : isReplied() ? (
                                <span {...style.attrs(styles.actions)}>
                                    <Icon icon="thumbs-up" size={14} />
                                    <Icon icon="thumbs-down" size={14} />
                                    <Icon icon="share" size={14} />
                                    <Icon icon="ellipsis" size={14} />
                                </span>
                            ) : undefined}
                        </Layer>
                        <Layer isShown={isShown("Muse")}>
                            {properties.moment.isWorking ? (
                                <span {...style.attrs(styles.spinning)}>
                                    <Favicon
                                        icon="logo/muse"
                                        tint={LOGO_COLORS["logo/muse"]}
                                        size={18}
                                    />
                                </span>
                            ) : isReplied() ? (
                                <span {...style.attrs(styles.actions)}>
                                    <Icon icon="copy" size={14} />
                                    <Icon icon="thumbs-up" size={14} />
                                    <Icon icon="thumbs-down" size={14} />
                                </span>
                            ) : undefined}
                        </Layer>
                        <Layer isShown={isShown("Grok")}>
                            {properties.moment.isWorking ? (
                                <span {...style.attrs(styles.thinking, styles.shimmer)}>
                                    {locale().render(THINKING)}
                                </span>
                            ) : isReplied() ? (
                                <span {...style.attrs(styles.actions)}>
                                    <Icon icon="copy" size={14} />
                                    <Icon icon="rotate-cw" size={14} />
                                    <Icon icon="thumbs-up" size={14} />
                                    <Icon icon="thumbs-down" size={14} />
                                </span>
                            ) : undefined}
                        </Layer>
                    </span>
                </div>

                {/* composer, one per assistant */}
                <div {...style.attrs(styles.stack, styles.composers)}>
                    <Layer isShown={isShown("Claude")}>
                        <span {...style.attrs(styles.composer, styles.claudeComposer)}>
                            <Typed
                                text={properties.moment.typing}
                                placeholder={locale().render(t.context("label")`Reply to Claude…`)}
                            />
                            <span {...style.attrs(styles.composerRow)}>
                                <span {...style.attrs(styles.claudePlus)}>
                                    <Icon icon="plus" size={14} />
                                </span>
                                <span {...style.attrs(styles.claudePlus)}>
                                    <Icon icon="sliders-horizontal" size={14} />
                                </span>
                                <Connectors />
                                <span {...style.attrs(styles.hint, styles.end)}>
                                    Opus 5.6
                                    <Icon icon="chevron-down" size={10} />
                                </span>
                                <ClaudeSend send={send()} />
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("ChatGPT")}>
                        <span {...style.attrs(styles.composer, styles.chatgptComposer)}>
                            <Typed
                                text={properties.moment.typing}
                                placeholder={locale().render(t.context("label")`Ask anything`)}
                            />
                            <span {...style.attrs(styles.composerRow)}>
                                <Icon icon="plus" size={18} />
                                <Connectors />
                                <span {...style.attrs(styles.end)}>
                                    <Icon icon="mic" size={16} />
                                </span>
                                <span {...style.attrs(styles.chatgptSend)}>
                                    {send() === "idle" ? (
                                        <Icon icon="audio-lines" size={15} />
                                    ) : (
                                        <SendMark send={send()} />
                                    )}
                                </span>
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Gemini")}>
                        <span {...style.attrs(styles.composer, styles.geminiComposer)}>
                            <Typed
                                text={properties.moment.typing}
                                placeholder={locale().render(t.context("label")`Ask Gemini`)}
                            />
                            <span {...style.attrs(styles.composerRow)}>
                                <Icon icon="plus" size={16} />
                                <span {...style.attrs(styles.geminiTools)}>
                                    <Icon icon="sliders-horizontal" size={14} />
                                    {locale().render(t.context("label")`Tools`)}
                                </span>
                                <Connectors />
                                <span {...style.attrs(styles.end)}>
                                    {send() === "idle" ? (
                                        <Icon icon="mic" size={18} />
                                    ) : (
                                        <span {...style.attrs(styles.geminiSend)}>
                                            <SendMark send={send()} />
                                        </span>
                                    )}
                                </span>
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Muse")}>
                        <span {...style.attrs(styles.composer, styles.museComposer)}>
                            <Typed
                                text={properties.moment.typing}
                                placeholder={locale().render(t.context("label")`Ask Muse`)}
                            />
                            <span {...style.attrs(styles.composerRow)}>
                                <Icon icon="plus" size={16} />
                                <Connectors />
                                <span {...style.attrs(styles.museSend, styles.end)}>
                                    <SendMark send={send()} />
                                </span>
                            </span>
                        </span>
                    </Layer>
                    <Layer isShown={isShown("Grok")}>
                        <span {...style.attrs(styles.composer, styles.grokComposer)}>
                            <Typed
                                text={properties.moment.typing}
                                placeholder={locale().render(t.context("label")`Ask Grok anything`)}
                            />
                            <span {...style.attrs(styles.composerRow)}>
                                <Icon icon="plus" size={18} />
                                <Connectors />
                                <span {...style.attrs(styles.hint, styles.end)}>
                                    Fast
                                    <Icon icon="chevron-down" size={10} />
                                </span>
                                <span {...style.attrs(styles.grokSend)}>
                                    {send() === "idle" ? (
                                        <Icon icon="audio-lines" size={15} />
                                    ) : (
                                        <SendMark send={send()} />
                                    )}
                                </span>
                            </span>
                        </span>
                    </Layer>
                </div>
            </div>
        </Cast>
    );
}

/** Draw the connector the composer has on: your space. */
function Connectors() {
    return (
        <span {...style.attrs(styles.connectors)}>
            <span {...style.attrs(styles.logos)}>
                <span {...style.attrs(styles.logo)}>
                    <img alt="" src={brand.favicon} {...style.attrs(styles.server)} />
                </span>
            </span>
            Destack
        </span>
    );
}

/** Draw a dock: Destack always open, raising its window, then the items the reader switches. */
export function Dock(properties: {
    open: string;
    destack: HTMLElement | undefined;
    onChoose: (name: string) => void;
    children: JSX.Element;
}) {
    // follow the motion the reader asks for
    const [dock, setDock] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(dock);

    return (
        <div ref={setDock} data-component="Dock" {...style.attrs(styles.dock)}>
            {/* Destack, always open */}
            <button
                type="button"
                title="Destack"
                onClick={() =>
                    raise(present(properties.destack, "the Destack window"), isReduced())
                }
                {...style.attrs(styles.dockItem, styles.dockItemOpen)}
            >
                <img
                    alt="Destack"
                    src={brand.favicon}
                    {...style.attrs(styles.dockIcon, styles.planet)}
                />
            </button>

            {/* the items, one open at a time */}
            <ToggleGroup
                aria-label="Open"
                value={properties.open}
                disallowEmptySelection
                onValueChange={properties.onChoose}
                xstyle={styles.dockGroup}
            >
                {properties.children}
            </ToggleGroup>
        </div>
    );
}

/** Draw one item of a dock: its icon on its ground, with a dot under it while open. */
export function DockItem(properties: {
    name: string;
    ground: string;
    isOpen: boolean;
    children: JSX.Element;
}) {
    return (
        <ToggleGroupItem
            value={properties.name}
            aria-label={properties.name}
            title={properties.name}
            xstyle={[styles.dockItem, properties.isOpen && styles.dockItemOpen]}
        >
            <span
                {...style.attributes([styles.dockIcon], {
                    "background-color": properties.ground,
                })}
            >
                {properties.children}
            </span>
        </ToggleGroupItem>
    );
}

/** Raise a window: scroll it into view and pulse it, as a dock brings an open app forward. */
function raise(target: HTMLElement, isReduced: boolean): void {
    // scroll to it, at once when the reader asks for less motion
    target.scrollIntoView({ behavior: isReduced ? "instant" : "smooth", block: "nearest" });

    // pulse it once, unless the reader asks for less motion
    if (!isReduced) {
        const frames = [
            { transform: "none" },
            { transform: "scale(1.015)" },
            { transform: "none" },
        ];
        target.animate(frames, { duration: RAISE_DURATION, easing: "ease-out" });
    }
}

/** Draw the line between groups of a dock. */
export function DockDivider() {
    return <span aria-hidden="true" {...style.attrs(styles.dockDivider)} />;
}

/** Draw each assistant as an item of a dock, the terminals apart, the open one marked. */
export function AssistantItems(properties: { open: string }) {
    return (
        <>
            {chatApps.map((name) => (
                <AssistantItem name={name} open={properties.open} />
            ))}
            <DockDivider />
            {terminals.map((name) => (
                <AssistantItem name={name} open={properties.open} />
            ))}
        </>
    );
}

/** Draw an assistant as an item of a dock, marked while open. */
function AssistantItem(properties: { name: Assistant; open: string }) {
    return (
        <DockItem
            name={properties.name}
            ground={groundOf(properties.name)}
            isOpen={properties.open === properties.name}
        >
            <AssistantMark assistant={properties.name} />
        </DockItem>
    );
}

/** The state of the composer's send button: resting empty, ready to send, or stopping a reply. */
type Send = "idle" | "ready" | "stop";

/** Draw the send button's mark: an arrow, or the square that stops the reply. */
function SendMark(properties: { send: Send }) {
    return (
        <>
            {properties.send === "stop" ? (
                <span {...style.attrs(styles.stop)} />
            ) : (
                <Icon icon="arrow-up" size={14} />
            )}
        </>
    );
}

/** Draw Claude's send button, faded while the composer is empty. */
function ClaudeSend(properties: { send: Send }) {
    return (
        <span {...style.attrs(styles.claudeSend, properties.send === "idle" && styles.idle)}>
            <SendMark send={properties.send} />
        </span>
    );
}

/** Draw your message as typed so far into the composer, or else the placeholder. */
export function Typed(properties: { text: string | undefined; placeholder: string }) {
    return (
        <Show
            when={properties.text}
            fallback={<span {...style.attrs(styles.placeholder)}>{properties.placeholder}</span>}
        >
            {(text) => (
                <span {...style.attrs(styles.typed)}>
                    <For each={Array.from(text())} keyed={false}>
                        {(character, index) => (
                            <span
                                style={{ "animation-delay": delayOf(index, CHARACTERS_PER_BEAT) }}
                                {...style.attrs(styles.character)}
                            >
                                {character()}
                            </span>
                        )}
                    </For>
                    <span aria-hidden="true" {...style.attrs(styles.caret)} />
                </span>
            )}
        </Show>
    );
}

/** Draw a reply's words as streamed so far, or all of them once it is done. */
export function Streamed(properties: { text: string; words: number | undefined }) {
    // show the words streamed so far, each beat's words fading in across the beat
    const words = () => {
        const all = properties.text.split(" ");

        return properties.words === undefined ? all : all.slice(0, properties.words);
    };

    return (
        <For each={words()} keyed={false}>
            {(word, index) => (
                <span
                    style={{ "animation-delay": delayOf(index, WORDS_PER_BEAT) }}
                    {...style.attrs(styles.word)}
                >
                    {index > 0 ? ` ${word()}` : word()}
                </span>
            )}
        </For>
    );
}

/** Return how far into its beat a typed character or streamed word appears, by its place. */
function delayOf(index: number, perBeat: number): string {
    return `${((index % perBeat) * BEAT) / perBeat}ms`;
}

/** Draw one assistant's part of the chrome, faded in while that assistant is shown. */
function Layer(properties: { isShown: boolean; children: JSX.Element }) {
    return (
        <span
            aria-hidden={properties.isShown ? undefined : "true"}
            {...style.attrs(styles.layer, properties.isShown && styles.layerShown)}
        >
            {properties.children}
        </span>
    );
}

/** Draw one item of the conversation in its kind's shape. */
function ItemView(properties: {
    item: Item;
    assistant: Assistant;
    isRunning: boolean;
    isDeciding: boolean;
    isPressed: boolean;
    isBuilding: boolean;
    words: number | undefined;
}) {
    return (
        <>
            {/* your message, a tool run, an app made, an approval, or the reply streamed in */}
            {properties.item.kind === "ask" ? (
                <span {...style.attrs(styles.ask)}>{properties.item.text}</span>
            ) : properties.item.kind === "call" ? (
                <ToolCall
                    item={properties.item}
                    assistant={properties.assistant}
                    isRunning={properties.isRunning}
                />
            ) : properties.item.kind === "app" ? (
                <AppCard item={properties.item} isBuilding={properties.isBuilding} />
            ) : properties.item.kind === "approval" ? (
                <ApprovalView
                    item={properties.item}
                    assistant={properties.assistant}
                    isDeciding={properties.isDeciding}
                    isPressed={properties.isPressed}
                />
            ) : (
                <span data-note="answer" {...style.attrs(styles.reply)}>
                    <Streamed text={properties.item.text} words={properties.words} />
                </span>
            )}
        </>
    );
}

/** Draw a request for your approval while you read it, then the request with its outcome. */
function ApprovalView(properties: {
    item: Extract<Item, { kind: "approval" }>;
    assistant: Assistant;
    isDeciding: boolean;
    isPressed: boolean;
}) {
    const locale = useLocale();

    return (
        <span
            data-note="approval"
            {...style.attrs(styles.approval, !properties.isDeciding && styles.approved)}
        >
            {/* the question while you decide, then the question above its outcome */}
            {properties.isDeciding ? (
                <span>{`${properties.assistant} ${properties.item.text}`}</span>
            ) : (
                <span {...style.attrs(styles.decided)}>
                    <span {...style.attrs(styles.asked)}>
                        {`${properties.assistant} ${properties.item.text}`}
                    </span>
                    <span>{properties.item.outcome}</span>
                </span>
            )}
            {properties.isDeciding ? (
                <span {...style.attrs(styles.buttons)}>
                    <span {...style.attrs(styles.button)}>
                        {locale().render(t.context("action")`Deny`)}
                    </span>
                    <span
                        {...style.attrs(
                            styles.button,
                            styles.allow,
                            properties.isPressed && styles.buttonPressed,
                        )}
                    >
                        {locale().render(allowOf(properties.item.grant, properties.assistant))}
                    </span>
                </span>
            ) : undefined}
        </span>
    );
}

/** Draw a tool the assistant ran: its summary line, and its request and response once opened. */
function ToolCall(properties: {
    item: Extract<Item, { kind: "call" }>;
    assistant: Assistant;
    isRunning: boolean;
}) {
    // open the call as its step says
    const locale = useLocale();
    const [isOpen, setIsOpen] = createSignal(properties.item.isExpanded);
    const item = () => properties.item;

    // set each app's step: Gemini's chip, a quiet line in ChatGPT and Grok, Claude's titled row
    const isChip = () => properties.assistant === "Gemini";
    const isQuiet = () => properties.assistant === "ChatGPT" || properties.assistant === "Grok";
    const isSideways = () => isQuiet() && !isOpen();

    return (
        <>
            {/* a tool summary that opens */}
            <span data-note="call" {...style.attrs(styles.tool)}>
                <button
                    type="button"
                    aria-expanded={isOpen() ? "true" : "false"}
                    title="Destack"
                    onClick={() => setIsOpen(!isOpen())}
                    {...style.attrs(styles.toolHead, isChip() && styles.chip)}
                >
                    <img alt="" src={brand.favicon} {...style.attrs(styles.server)} />
                    {properties.isRunning ? (
                        <span {...style.attrs(styles.toolTitle, styles.shimmer)}>
                            {item().running}
                        </span>
                    ) : (
                        <>
                            <span {...style.attrs(styles.toolTitle, isQuiet() && styles.quiet)}>
                                {item().title}
                            </span>
                            <span
                                {...style.attrs(
                                    styles.chevron,
                                    isOpen() && styles.chevronOpen,
                                    isSideways() && styles.chevronSideways,
                                )}
                            >
                                <Icon icon="chevron-down" size={10} />
                            </span>
                        </>
                    )}
                </button>
                {isOpen() && !properties.isRunning ? (
                    <span {...style.attrs(styles.toolBody)}>
                        <span {...style.attrs(styles.fieldLabel)}>
                            {locale().render(t.context("label")`Request`)}
                        </span>
                        <code {...style.attrs(styles.code)}>{item().request}</code>
                        <span {...style.attrs(styles.fieldLabel)}>
                            {locale().render(t.context("label")`Response`)}
                        </span>
                        <code {...style.attrs(styles.code, styles.passed)}>{item().response}</code>
                    </span>
                ) : undefined}
            </span>
        </>
    );
}

/**
 * Draw an app the assistant made inside the chat, live in your space.
 *
 * Its note lands once it is built: who it is shared with, and as whom it acts.
 */
function AppCard(properties: { item: Extract<Item, { kind: "app" }>; isBuilding: boolean }) {
    // read the story the page tells
    const story = useStory();

    return (
        <span data-component="AppCard" {...style.attrs(styles.app)}>
            <span {...style.attrs(styles.appHead)}>
                <b>{properties.item.title}</b>
                <span {...style.attrs(styles.appBadge, styles.appLive)}>
                    <span {...style.attrs(styles.appDot)} />
                    {properties.item.badge}
                </span>
            </span>
            {properties.item.rows(story()).map(([name, asked, state]) => (
                <span {...style.attrs(styles.appRow)}>
                    <span {...style.attrs(styles.appTitle)}>{name}</span>
                    <span {...style.attrs(styles.appMeta, styles.appAsked)}>{asked}</span>
                    <span {...style.attrs(styles.appState)}>{state}</span>
                </span>
            ))}
        </span>
    );
}

/** Return an approval's allow label, by how long it holds and whose chrome shows it. */
function allowOf(grant: Grant, shown: Assistant): Message {
    // hold for the rest of the chat
    if (grant === "chat") {
        return t`Allow for this chat`;
    }

    // hold for this call alone
    return shown === "Claude" ? t.context("action")`Allow once` : t.context("action")`Approve`;
}

/** The colour and shape properties that ease between assistants. */
const EASED = "background-color, color, border-color, border-radius, box-shadow";

/** The conversation settling into a new assistant's type, after a change from Claude or Gemini. */
const settleEven = style.keyframes({
    from: { opacity: 0.4 },
    to: { opacity: 1 },
});

/** The same settle under a second name, so each change of assistant runs it afresh. */
const settleOdd = style.keyframes({
    from: { opacity: 0.35 },
    to: { opacity: 1 },
});

/** A streamed word appearing, in place. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** A typed character landing at once, taking no room until its moment so the caret follows it. */
const land = style.keyframes({
    from: { display: "none" },
    to: { display: "inline" },
});

/** The composer's caret blinking at the end of what you typed. */
const blink = style.keyframes({
    "0%, 50%": { opacity: 1 },
    "50.01%, 100%": { opacity: 0 },
});

/** The light sweeping across a running tool's title. */
const sweep = style.keyframes({
    from: { backgroundPosition: "100% 0" },
    to: { backgroundPosition: "-100% 0" },
});

/** A mark turning while its assistant works. */
const spin = style.keyframes({
    from: { transform: "rotate(0deg)" },
    to: { transform: "rotate(360deg)" },
});

/** Each assistant's conversation, as it ships. */
export const themes = style.create({
    Claude: {},
    ChatGPT: {
        [chat.canvas]: chatgpt.canvas,
        [chat.ink]: chatgpt.ink,
        [chat.muted]: chatgpt.muted,
        [chat.border]: chatgpt.border,
        [chat.field]: chatgpt.field,
        [chat.bubble]: chatgpt.bubble,
        [chat.bubbleRadius]: "18px",
        [chat.bubbleCorner]: "18px",
        [chat.replyFont]: SANS,
        [chat.replySize]: "0.9375rem",
        [chat.replyLine]: "1.7",
    },
    Grok: {
        [chat.canvas]: grok.canvas,
        [chat.ink]: grok.ink,
        [chat.muted]: grok.muted,
        [chat.border]: grok.border,
        [chat.field]: grok.field,
        [chat.bubble]: grok.bubble,
        [chat.bubbleRadius]: "24px",
        [chat.bubbleCorner]: "8px",
        [chat.replyFont]: SANS,
        [chat.replySize]: "0.9375rem",
        [chat.replyLine]: "1.65",
    },
    Muse: {
        [chat.canvas]: muse.canvas,
        [chat.ink]: muse.ink,
        [chat.muted]: muse.muted,
        [chat.border]: muse.border,
        [chat.field]: muse.field,
        [chat.bubble]: muse.bubble,
        [chat.bubbleRadius]: "20px",
        [chat.bubbleCorner]: "20px",
        [chat.replyFont]: SANS,
        [chat.replySize]: "0.9375rem",
        [chat.replyLine]: "1.6",
    },
    Gemini: {
        [chat.canvas]: gemini.canvas,
        [chat.ink]: gemini.ink,
        [chat.muted]: gemini.muted,
        [chat.border]: gemini.border,
        [chat.field]: gemini.field,
        [chat.bubble]: gemini.bubble,
        [chat.bubbleRadius]: "22px",
        [chat.bubbleCorner]: "4px",
        [chat.replyFont]: SANS,
        [chat.replySize]: "0.9375rem",
        [chat.replyLine]: "1.65",
    },
});

/** The assistant styles. */
const styles = style.create({
    // dock
    dock: {
        alignItems: "center",
        backdropFilter: "blur(30px) saturate(1.8)",
        backgroundColor: `light-dark(color-mix(in oklab, white 40%, transparent), color-mix(in oklab, white 8%, transparent))`,
        borderColor: `light-dark(color-mix(in oklab, white 60%, transparent), color-mix(in oklab, white 14%, transparent))`,
        borderRadius: "1.125rem",
        borderStyle: "solid",
        borderWidth: "1px",
        boxShadow: `0 8px 32px color-mix(in oklab, black 18%, transparent)`,
        display: "flex",
        gap: "0.25rem",
        padding: "0.3125rem",
    },
    dockGroup: {
        display: "flex",
        gap: "0.25rem",
    },
    dockDivider: {
        alignSelf: "stretch",
        backgroundColor: `color-mix(in oklab, ${color.foreground} 20%, transparent)`,
        marginBlock: "0.375rem",
        marginInline: "0.25rem",
        width: "1px",
    },
    dockItem: {
        backgroundColor: "transparent",
        borderRadius: 0,
        cursor: "pointer",
        display: "flex",
        flexShrink: 0,
        height: "auto",
        minWidth: 0,
        paddingBlock: 0,
        paddingInline: 0,
        position: "relative",
        transform: {
            default: "none",
            ":hover": { default: null, [media.hover]: "translateY(-4px)" },
            ":active": "scale(0.92)",
        },
        transitionDuration: motion.durationShort,
        transitionProperty: "transform",
        transitionTimingFunction: motion.easingStandard,
        width: "auto",
        // mark an open app with a dot under its icon
        "::after": {
            backgroundColor: "transparent",
            borderRadius: "999px",
            bottom: "-0.25rem",
            content: '""',
            height: "3px",
            left: "calc(50% - 1.5px)",
            position: "absolute",
            width: "3px",
        },
    },
    dockItemOpen: {
        "::after": {
            backgroundColor: color.foreground,
        },
    },
    dockIcon: {
        alignItems: "center",
        borderRadius: "22.5%",
        boxShadow: `inset 0 0 0 1px color-mix(in oklab, black 8%, transparent), 0 1px 2px color-mix(in oklab, black 20%, transparent)`,
        display: "flex",
        flexShrink: 0,
        height: DOCK_ICON,
        justifyContent: "center",
        width: DOCK_ICON,
    },
    // draw the planet a little smaller, on its own tile's colour around it
    planet: {
        backgroundColor: TILE,
        padding: "6%",
    },
    window: {
        backgroundColor: chat.canvas,
        boxShadow: "none",
        color: chat.ink,
        display: "grid",
        fontFamily: SANS,
        gridTemplateRows: "auto minmax(0, 1fr) auto",
        height: "100%",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: EASED,
    },

    // layers
    stack: {
        display: "grid",
    },
    layer: {
        display: "grid",
        gridArea: "1 / 1",
        opacity: 0,
        pointerEvents: "none",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: "opacity",
    },
    layerShown: {
        opacity: 1,
        pointerEvents: "auto",
    },

    // title bars
    bar: {
        alignItems: "center",
        color: chat.muted,
        display: "flex",
        gap: "0.875rem",
        height: "2.625rem",
        paddingInline: "0.875rem",
    },
    conversation: {
        alignItems: "center",
        color: chat.ink,
        display: "inline-flex",
        fontSize: "0.8125rem",
        gap: "0.25rem",
        // set the title on one line in a narrow window, clipped as the apps clip it
        minWidth: 0,
        overflow: "hidden",
        whiteSpace: "nowrap",
    },
    share: {
        borderColor: chat.border,
        borderRadius: "8px",
        borderStyle: "solid",
        borderWidth: "1px",
        color: chat.ink,
        fontSize: "0.75rem",
        paddingBlock: "0.25rem",
        paddingInline: "0.625rem",
    },
    chatgptShare: {
        alignItems: "center",
        borderRadius: "999px",
        display: "inline-flex",
        gap: "0.375rem",
    },
    barEnd: {
        alignItems: "center",
        color: chat.muted,
        display: "inline-flex",
        gap: "0.875rem",
        marginInlineStart: "auto",
    },
    avatar: {
        alignItems: "center",
        backgroundColor: gemini.avatar,
        borderRadius: "50%",
        color: assistant.white,
        display: "inline-flex",
        fontSize: "0.6875rem",
        fontWeight: 600,
        height: "1.5rem",
        justifyContent: "center",
        width: "1.5rem",
    },

    // conversation
    messages: {
        animationDuration: motion.durationMedium,
        animationTimingFunction: motion.easingStandard,
        display: "flex",
        flexDirection: "column",
        gap: "1rem",
        contain: "layout paint",
        justifyContent: "flex-end",
        minHeight: 0,
        overflow: "hidden",
        paddingBlock: "0.5rem",
        paddingInline: "1.5rem",
        position: "relative",
        // fade the oldest messages out under a gradient, cheaper than masking a changing list
        "::before": {
            backgroundImage: `linear-gradient(to bottom, ${chat.canvas}, transparent)`,
            content: '""',
            height: "1.5rem",
            insetInline: 0,
            pointerEvents: "none",
            position: "absolute",
            top: 0,
            zIndex: 1,
        },
    },
    settleEven: {
        animationName: settleEven,
    },
    settleOdd: {
        animationName: settleOdd,
    },
    ask: {
        alignSelf: "flex-end",
        backgroundColor: chat.bubble,
        borderBottomLeftRadius: chat.bubbleRadius,
        borderBottomRightRadius: chat.bubbleRadius,
        borderTopLeftRadius: chat.bubbleRadius,
        borderTopRightRadius: chat.bubbleCorner,
        flexShrink: 0,
        fontSize: "0.875rem",
        lineHeight: 1.5,
        marginTop: "0.75rem",
        maxWidth: "80%",
        paddingBlock: "0.625rem",
        paddingInline: "1rem",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: EASED,
    },
    reply: {
        flexShrink: 0,
        fontFamily: chat.replyFont,
        fontSize: chat.replySize,
        lineHeight: chat.replyLine,
    },
    footer: {
        color: chat.muted,
        flexShrink: 0,
        justifyItems: "start",
        paddingTop: "0.125rem",
    },
    actions: {
        alignItems: "center",
        display: "inline-flex",
        gap: "0.75rem",
        height: "18px",
    },

    // arrival and work
    typed: {
        fontSize: "0.875rem",
        lineHeight: 1.5,
    },
    character: {
        animationDuration: "0s",
        animationFillMode: "backwards",
        animationName: land,
        animationTimingFunction: "linear",
    },
    caret: {
        animationDuration: {
            default: `calc(2 * ${motion.durationLong})`,
            [media.motionReduce]: "0s",
        },
        animationIterationCount: "infinite",
        animationName: blink,
        animationTimingFunction: "linear",
        backgroundColor: "currentColor",
        display: "inline-block",
        height: "1.1em",
        marginInlineStart: "1px",
        verticalAlign: "text-bottom",
        width: "1.5px",
    },
    word: {
        animationDuration: motion.durationMedium,
        animationFillMode: "backwards",
        animationName: appear,
        animationTimingFunction: motion.easingEmphasised,
    },
    shimmer: {
        animationDuration: {
            default: `calc(3 * ${motion.durationLong})`,
            [media.motionReduce]: "0s",
        },
        animationIterationCount: "infinite",
        animationName: sweep,
        animationTimingFunction: "linear",
        backgroundClip: "text",
        backgroundImage: `linear-gradient(90deg, ${chat.muted} 35%, ${chat.ink} 50%, ${chat.muted} 65%)`,
        backgroundSize: "200% 100%",
        color: "transparent",
    },
    spinning: {
        animationDuration: {
            default: `calc(5 * ${motion.durationLong})`,
            [media.motionReduce]: "0s",
        },
        animationIterationCount: "infinite",
        animationName: spin,
        animationTimingFunction: "linear",
        display: "inline-flex",
    },
    stop: {
        backgroundColor: "currentColor",
        borderRadius: "2px",
        height: "10px",
        width: "10px",
    },
    buttonPressed: {
        opacity: 0.7,
        transform: "scale(0.96)",
    },
    geminiSend: {
        alignItems: "center",
        backgroundColor: gemini.send,
        borderRadius: "50%",
        color: gemini.sendInk,
        display: "inline-flex",
        height: "2rem",
        justifyContent: "center",
        width: "2rem",
    },

    // tool calls
    tool: {
        display: "grid",
        flexShrink: 0,
        gap: "0.375rem",
    },
    toolHead: {
        alignItems: "center",
        opacity: { default: null, ":hover": { default: null, [media.hover]: 0.75 } },
        backgroundColor: "transparent",
        borderWidth: 0,
        color: chat.muted,
        cursor: "pointer",
        display: "flex",
        fontFamily: "inherit",
        fontSize: "0.75rem",
        gap: "0.5rem",
        paddingBlock: "0.125rem",
        paddingInline: 0,
        textAlign: "start",
        width: "100%",
    },
    server: {
        borderRadius: "4px",
        flexShrink: 0,
        height: "16px",
        width: "16px",
    },
    toolTitle: {
        color: chat.ink,
        fontWeight: 500,
    },
    quiet: {
        color: chat.muted,
        fontWeight: 400,
    },
    chip: {
        backgroundColor: chat.field,
        borderColor: chat.border,
        borderRadius: "999px",
        borderStyle: "solid",
        borderWidth: "1px",
        paddingBlock: "0.3125rem",
        paddingInline: "0.625rem",
    },
    chevronSideways: {
        transform: "rotate(-90deg)",
    },
    thinking: {
        fontSize: "0.875rem",
    },
    chevron: {
        display: "inline-flex",
        transitionDuration: motion.durationShort,
        transitionProperty: "transform",
        transitionTimingFunction: motion.easingStandard,
    },
    chevronOpen: {
        transform: "rotate(180deg)",
    },
    toolBody: {
        backgroundColor: chat.field,
        borderColor: chat.border,
        borderRadius: "10px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "grid",
        gap: "0.25rem",
        paddingBlock: "0.5rem",
        paddingInline: "0.75rem",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: EASED,
    },
    fieldLabel: {
        color: chat.muted,
        fontSize: "0.625rem",
        fontWeight: 600,
    },
    code: {
        fontFamily: font.code,
        fontSize: "0.6875rem",
        lineHeight: 1.5,
        overflowWrap: "anywhere",
        whiteSpace: "pre-wrap",
    },
    passed: {
        color: assistant.passed,
    },
    failed: {
        color: assistant.failed,
    },

    // files

    // apps
    app: {
        backgroundColor: chat.canvas,
        borderColor: chat.border,
        borderRadius: "12px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "grid",
        flexShrink: 0,
        fontSize: "0.8125rem",
        overflow: "hidden",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: EASED,
    },
    appHead: {
        alignItems: "center",
        borderBottomColor: chat.border,
        borderBottomStyle: "solid",
        borderBottomWidth: "1px",
        display: "flex",
        justifyContent: "space-between",
        paddingBlock: "0.5rem",
        paddingInline: "0.75rem",
    },
    appBadge: {
        alignItems: "center",
        borderColor: chat.border,
        borderRadius: "999px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "inline-flex",
        fontSize: "0.6875rem",
        gap: "0.3125rem",
        opacity: 0.8,
        paddingBlock: "0.0625rem",
        paddingInline: "0.5rem",
    },
    appLive: {
        borderColor: `color-mix(in srgb, ${assistant.passed} 45%, transparent)`,
        color: assistant.passed,
        opacity: 1,
    },
    appDot: {
        backgroundColor: assistant.passed,
        borderRadius: "50%",
        height: "6px",
        width: "6px",
    },
    artifactBar: {
        alignItems: "center",
        borderBottomColor: chat.border,
        borderBottomStyle: "solid",
        borderBottomWidth: "1px",
        display: "flex",
        gap: "0.5rem",
        paddingBlock: "0.5rem",
        paddingInline: "0.625rem",
    },
    artifactMark: {
        alignItems: "center",
        backgroundColor: `color-mix(in srgb, ${chat.ink} 8%, transparent)`,
        borderRadius: "6px",
        display: "inline-flex",
        flexShrink: 0,
        fontSize: "0.6875rem",
        fontWeight: 600,
        height: "1.75rem",
        justifyContent: "center",
        width: "1.75rem",
    },
    artifactName: {
        display: "grid",
        flexGrow: 1,
        minWidth: 0,
    },
    artifactTabs: {
        backgroundColor: `color-mix(in srgb, ${chat.ink} 6%, transparent)`,
        borderRadius: "6px",
        display: "inline-flex",
        flexShrink: 0,
        fontSize: "0.6875rem",
        padding: "2px",
    },
    artifactTab: {
        borderRadius: "4px",
        opacity: 0.6,
        paddingBlock: "1px",
        paddingInline: "0.375rem",
    },
    artifactTabOn: {
        backgroundColor: chat.canvas,
        opacity: 1,
    },
    artifactPublish: {
        backgroundColor: chat.ink,
        borderRadius: "6px",
        color: chat.canvas,
        flexShrink: 0,
        fontSize: "0.6875rem",
        fontWeight: 600,
        paddingBlock: "0.1875rem",
        paddingInline: "0.5rem",
    },
    appRow: {
        alignItems: "center",
        borderBottomColor: chat.border,
        borderBottomStyle: "solid",
        borderBottomWidth: { default: "1px", ":last-of-type": 0 },
        display: "grid",
        gap: "0.5rem",
        gridTemplateColumns: "minmax(0, 7rem) minmax(0, 1fr) auto",
        paddingBlock: "0.375rem",
        paddingInline: "0.75rem",
    },
    appTitle: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    appMeta: {
        fontSize: "0.6875rem",
        opacity: 0.6,
        whiteSpace: "nowrap",
    },
    appAsked: {
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    appState: {
        fontSize: "0.6875rem",
        whiteSpace: "nowrap",
    },

    // approvals
    approval: {
        borderColor: chat.border,
        borderRadius: "12px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "grid",
        flexShrink: 0,
        fontSize: "0.8125rem",
        gap: "0.625rem",
        paddingBlock: "0.75rem",
        paddingInline: "0.875rem",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: EASED,
    },
    decided: {
        display: "grid",
        rowGap: "0.125rem",
    },
    asked: {
        color: color.mutedForeground,
    },
    approved: {
        color: assistant.passed,
    },
    buttons: {
        display: "flex",
        gap: "0.375rem",
        justifyContent: "end",
    },
    button: {
        borderColor: chat.border,
        borderRadius: "8px",
        borderStyle: "solid",
        borderWidth: "1px",
        fontSize: "0.75rem",
        fontWeight: 500,
        paddingBlock: "0.3125rem",
        paddingInline: "0.875rem",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
        transitionProperty: `${EASED}, opacity, transform`,
    },
    allow: {
        backgroundColor: chat.ink,
        borderColor: chat.ink,
        color: chat.canvas,
    },

    // composers
    composers: {
        alignItems: "end",
        paddingBlockEnd: "0.875rem",
        paddingBlockStart: "0.75rem",
        paddingInline: "0.875rem",
    },
    composer: {
        alignItems: "center",
        minWidth: 0,
        color: chat.ink,
        gap: "0.625rem",
        paddingBlock: "0.75rem",
        paddingInline: "0.875rem",
    },
    claudeComposer: {
        backgroundColor: claude.composer,
        borderColor: claude.edge,
        borderRadius: "18px",
        borderStyle: "solid",
        borderWidth: "1px",
        boxShadow: claude.lift,
        display: "grid",
    },
    chatgptComposer: {
        backgroundColor: chatgpt.composer,
        borderRadius: "28px",
        boxShadow: chatgpt.lift,
        color: chat.ink,
        display: "grid",
        paddingBlock: "0.875rem",
        paddingInline: "1rem",
    },
    museComposer: {
        backgroundColor: muse.canvas,
        borderColor: muse.border,
        borderRadius: "22px",
        borderStyle: "solid",
        borderWidth: "1px",
        color: chat.ink,
        display: "grid",
        paddingBlock: "0.875rem",
        paddingInline: "1rem",
    },
    museSend: {
        alignItems: "center",
        backgroundColor: muse.send,
        borderRadius: "50%",
        color: muse.sendInk,
        display: "inline-flex",
        height: "2rem",
        justifyContent: "center",
        width: "2rem",
    },
    grokComposer: {
        backgroundColor: grok.composer,
        borderColor: grok.border,
        borderRadius: "24px",
        borderStyle: "solid",
        borderWidth: "1px",
        color: chat.ink,
        display: "grid",
        paddingBlock: "0.875rem",
        paddingInline: "1rem",
    },
    geminiComposer: {
        backgroundColor: gemini.composer,
        borderRadius: "28px",
        boxShadow: gemini.lift,
        display: "grid",
        paddingBlock: "1rem",
        paddingInline: "1.25rem",
    },
    connectors: {
        alignItems: "center",
        borderColor: chat.border,
        borderRadius: "999px",
        borderStyle: "solid",
        borderWidth: "1px",
        color: chat.muted,
        display: "inline-flex",
        fontSize: "0.75rem",
        gap: "0.5rem",
        paddingBlock: "0.1875rem",
        paddingInlineEnd: "0.5rem",
        paddingInlineStart: "0.25rem",
        whiteSpace: "nowrap",
    },
    logos: {
        display: "inline-flex",
        gap: "0.25rem",
    },
    logo: {
        alignItems: "center",
        backgroundColor: chat.canvas,
        borderColor: chat.border,
        borderRadius: "6px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "inline-flex",
        height: "22px",
        justifyContent: "center",
        width: "22px",
    },
    idle: {
        opacity: 0.5,
    },
    placeholder: {
        color: chat.muted,
        fontSize: "0.875rem",
    },
    composerRow: {
        alignItems: "center",
        color: chat.muted,
        display: "flex",
        gap: "0.625rem",
    },
    hint: {
        alignItems: "center",
        color: chat.muted,
        display: { default: "inline-flex", [media.maxMd]: "none" },
        fontSize: "0.75rem",
        gap: "0.25rem",
        whiteSpace: "nowrap",
    },
    end: {
        marginInlineStart: "auto",
    },
    claudePlus: {
        alignItems: "center",
        borderColor: claude.edge,
        borderRadius: "8px",
        borderStyle: "solid",
        borderWidth: "1px",
        display: "inline-flex",
        height: "1.75rem",
        justifyContent: "center",
        width: "1.75rem",
    },
    claudeSend: {
        alignItems: "center",
        backgroundColor: assistant.clay,
        borderRadius: "8px",
        color: assistant.white,
        display: "inline-flex",
        height: "1.75rem",
        justifyContent: "center",
        width: "1.75rem",
    },
    chatgptSend: {
        alignItems: "center",
        backgroundColor: chatgpt.send,
        borderRadius: "50%",
        color: chatgpt.sendInk,
        display: "inline-flex",
        height: "2rem",
        justifyContent: "center",
        width: "2rem",
    },
    grokSend: {
        alignItems: "center",
        backgroundColor: grok.send,
        borderRadius: "50%",
        color: grok.sendInk,
        display: "inline-flex",
        height: "2rem",
        justifyContent: "center",
        width: "2rem",
    },
    geminiTools: {
        alignItems: "center",
        display: "inline-flex",
        fontSize: "0.75rem",
        gap: "0.375rem",
    },
});
