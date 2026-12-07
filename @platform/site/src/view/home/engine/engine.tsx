import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { createSignal, Show } from "@destack/view";
import { createReducedMotion } from "@destack/view/motion";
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
import { Entry, type Form } from "../entry/entry";
import { scene } from "./scene";
import { LIT_ORDER, Source } from "./source";
import { XRay } from "./xray";

/** The dock item that opens the piano app's code. */
const CODE = "Code";

/** The beats each service stays lit while the code shows: a second, at 250 milliseconds a beat. */
const LIT_BEATS = 4;

/** The beats the code shows after each chat, long enough to light every service once. */
const CODE_BEATS = LIT_BEATS * LIT_ORDER.length;

/** The ground of the code's dock icon, an editor's dark. */
const CODE_GROUND = "#1f2937";

/** The ink of the code's dock icon, white on the editor's dark. */
const CODE_INK = "#ffffff";

/** The noun. */
export const noun: Form = {
    syllables: ["De", "stack"],
    pronunciation: "dee-stack",
    partOfSpeech: "noun",
    sense: {
        definition: "a universal software engine",
        highlight: ["software engine"],
        sentence: "make serious custom apps on one standardised pipeline",
    },
};

/** Show the noun at work: your piano app built on one engine, its parts x-rayed beside its code. */
export function Engine() {
    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });

    // run your agent's chat, then show the code it wrote, then the next assistant
    const beat = createBeat(
        () => !isReduced() && isShown(),
        () => scene,
    );
    const cycle = scene.length + CODE_BEATS;
    const step = () => (isReduced() ? undefined : beat() % cycle);
    const moment = () =>
        scene.at(step() === undefined ? undefined : Math.min(step() ?? 0, scene.length - 1));
    const { look, choose } = createAssistantTurn("ChatGPT", beat, () => cycle);

    // show the pane the reader opened, or else the code once the chat is done
    const [pinned, setPinned] = createSignal<"chat" | "code" | undefined>(undefined);
    const isCode = () => {
        const pane = pinned();

        return pane === undefined ? (step() ?? 0) >= scene.length : pane === "code";
    };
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

    // light the service pointed at, or else the next one each second while the code shows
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
                <Entry form={noun} isTitle />
                <div {...style.attrs(lattice.cell, lattice.figureCell, styles.key)}>
                    <Show
                        when={isCode()}
                        fallback={<AgentChat title="Piano app" moment={moment()} />}
                    >
                        <Source lit={lit()} onLight={setPointed} />
                    </Show>
                </div>
                <div {...style.attrs(lattice.cell, lattice.figureCell, styles.stage)}>
                    <div {...style.attrs(styles.window)}>
                        <XRay lit={lit()} onLight={setPointed} />
                    </div>
                </div>
                <div {...style.attrs(lattice.cell, lattice.dock)}>
                    <Dock open={isCode() ? CODE : look()} onChoose={open}>
                        <AssistantItems open={isCode() ? CODE : look()} />
                        <DockDivider />
                        <DockItem name={CODE} ground={CODE_GROUND} isOpen={isCode()}>
                            <span {...style.attributes([], { color: CODE_INK })}>
                                <Icon icon={codeIcon} xstyle={styles.codeIcon} />
                            </span>
                        </DockItem>
                    </Dock>
                </div>
            </AssistantContext>
        </section>
    );
}

/** The engine section styles. */
const styles = style.create({
    codeIcon: {
        height: "1.5rem",
        width: "1.5rem",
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
    window: {
        minHeight: 0,
        height: { default: "100%", [media.maxLg]: "34rem", [media.maxMd]: "36rem" },
    },
});
