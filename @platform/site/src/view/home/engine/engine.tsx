import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { createEffect, createSignal, Show, untrack } from "@destack/view";
import { createReducedMotion, startViewTransition } from "@destack/view/motion";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";

import { lattice } from "../../layout/lattice.stylex";
import { AssistantContext } from "../figure/agent";
import codeIcon from "@destack/icon/phosphor/code";
import { Icon } from "@destack/ui/icon";
import {
    AgentChat,
    AssistantItems,
    createAssistantTurn,
    createBeat,
    Dock,
    DockDivider,
    DockItem,
} from "../command/chat";
import { Heading, type SectionHeading } from "../heading/heading";
import { scene } from "./scene";
import { LIT_ORDER, Source } from "./source";
import { XRay } from "./xray";

/** The dock item that opens the piano app's code. */
const CODE = "Code";

/** The beats each service stays lit while the code shows: 2.5 seconds, to read its tag and line. */
const LIT_BEATS = 10;

/** The beats the code shows after each chat, long enough to light every service once. */
const CODE_BEATS = LIT_BEATS * LIT_ORDER.length;

/** The ground of the code's dock icon, an editor's dark. */
const CODE_GROUND = "#1f2937";

/** The ink of the code's dock icon, white on the editor's dark. */
const CODE_INK = "#ffffff";

/** The section's heading. */
const heading: SectionHeading = {
    title: "the universal software engine",
    highlight: ["software engine"],
    sentence: "make serious custom apps on one standardised pipeline",
};

/** Show the engine at work: your piano app, its parts x-rayed beside its code. */
export function Engine() {
    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });
    const [destack, setDestack] = createSignal<HTMLElement>();

    // run your agent's chat once, then show the code it wrote and hold there
    const beat = createBeat(
        () => !isReduced() && isShown(),
        () => scene,
    );
    const cycle = scene.length + CODE_BEATS;
    const played = () => Math.min(beat(), cycle - 1);
    const step = () => (isReduced() ? undefined : played());
    const moment = () =>
        scene.at(step() === undefined ? undefined : Math.min(step() ?? 0, scene.length - 1));
    const { look, choose } = createAssistantTurn("ChatGPT", played, () => cycle);

    // want the pane the reader opened, or else the code once the chat is done
    const [pinned, setPinned] = createSignal<"chat" | "code" | undefined>(undefined);
    const isCodeWanted = () => {
        const pane = pinned();

        return pane === undefined ? (step() ?? 0) >= scene.length : pane === "code";
    };

    // show the wanted pane, morphing the split between the two cells
    const [key, setKey] = createSignal<HTMLElement>();
    const [stage, setStage] = createSignal<HTMLElement>();
    const [isCode, setIsCode] = createSignal(untrack(isCodeWanted));
    createEffect(
        () => ({
            isWanted: isCodeWanted(),
            isCodeShown: isCode(),
            scope: section(),
            cells: [key(), stage()].filter((cell) => cell !== undefined),
        }),
        ({ isWanted, isCodeShown, scope, cells }) => {
            // morph to it on the page
            if (isWanted !== isCodeShown && scope !== undefined) {
                startViewTransition(scope, () => setIsCode(isWanted), cells).catch(
                    (error: unknown) => globalThis.reportError(error),
                );
            }
            // switch at once before the page draws
            else if (isWanted !== isCodeShown) {
                setIsCode(isWanted);
            }
        },
    );
    const open = (name: string) => {
        // open the code
        if (name === CODE) {
            setPinned("code");
        }
        // open an assistant's chat
        else {
            choose(name);
            setPinned("chat");
        }
    };

    // light the service pointed at, or else the next one every few beats while the code shows
    const [pointed, setPointed] = createSignal<number | undefined>(undefined);
    const lit = () =>
        pointed() ??
        (isCode() && !isReduced()
            ? LIT_ORDER[Math.floor(beat() / LIT_BEATS) % LIT_ORDER.length]
            : undefined);

    return (
        <section
            ref={setSection}
            {...style.attrs(lattice.span, lattice.ruled, lattice.section, lattice.docked)}
        >
            <AssistantContext value={look}>
                <Heading heading={heading} />
                <div
                    ref={setKey}
                    {...style.attrs(
                        lattice.cell,
                        lattice.figureCell,
                        styles.key,
                        isCode() && styles.keyWide,
                    )}
                >
                    <Show
                        when={isCode()}
                        fallback={<AgentChat title="Piano app" moment={moment()} />}
                    >
                        <Source lit={lit()} onLight={setPointed} />
                    </Show>
                </div>
                <div
                    ref={setStage}
                    {...style.attrs(
                        lattice.cell,
                        lattice.figureCell,
                        styles.stage,
                        isCode() && styles.stageNarrow,
                    )}
                >
                    <div ref={setDestack} {...style.attrs(styles.window)}>
                        <XRay lit={lit()} onLight={setPointed} />
                    </div>
                </div>
                <div {...style.attrs(lattice.cell, lattice.dock)}>
                    <Dock open={isCode() ? CODE : look()} destack={destack()} onChoose={open}>
                        <DockItem name={CODE} ground={CODE_GROUND} isOpen={isCode()}>
                            <span {...style.attributes([styles.codeMark], { color: CODE_INK })}>
                                <Icon icon={codeIcon} xstyle={styles.codeIcon} />
                            </span>
                        </DockItem>
                        <DockDivider />
                        <AssistantItems open={isCode() ? CODE : look()} />
                    </Dock>
                </div>
            </AssistantContext>
        </section>
    );
}

/** The engine section styles. */
const styles = style.create({
    codeMark: {
        display: "flex",
        height: "50%",
        width: "50%",
    },
    codeIcon: {
        height: "100%",
        width: "100%",
    },
    stage: {
        containerType: "inline-size",
        gridColumn: { default: "6 / -1", [media.maxLg]: "1 / -1" },
        gridTemplateRows: "minmax(0, 1fr)",
    },
    key: {
        gridColumn: { default: "1 / 6", [media.maxLg]: "1 / -1" },
        gridTemplateRows: {
            default: "minmax(0, 1fr)",
            [media.maxLg]: "34rem",
            [media.maxMd]: "36rem",
        },
    },
    keyWide: {
        gridColumn: { default: "1 / 7", [media.maxLg]: "1 / -1" },
    },
    stageNarrow: {
        gridColumn: { default: "7 / -1", [media.maxLg]: "1 / -1" },
    },
    window: {
        minHeight: 0,
        height: { default: "100%", [media.maxLg]: "34rem", [media.maxMd]: "36rem" },
    },
});
