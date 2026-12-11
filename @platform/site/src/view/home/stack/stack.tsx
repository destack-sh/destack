import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { createSignal } from "@destack/view";
import { createReducedMotion } from "@destack/view/motion";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";

import { lattice } from "../../layout/lattice.stylex";
import { Heading, type SectionHeading } from "../heading/heading";
import { AssistantContext } from "../figure/agent";
import {
    AgentChat,
    AssistantItems,
    createAssistantTurn,
    createBeat,
    Dock,
    DockDivider,
} from "../command/chat";
import { scene } from "./scene";
import { type App, appOf, SpaceBrowser } from "./space";
import { tagline } from "../../content/site";

/** The section's heading. */
const heading: SectionHeading = {
    title: "own your stack",
    highlight: ["own"],
    sentence: tagline,
};

/** Open the page: your stack, by your apps in a browser and your agent beside. */
export function Stack() {
    // hold the app the reader chose
    const [chosen, setChosen] = createSignal<App | undefined>(undefined);

    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });
    const [stage, setStage] = createSignal<HTMLElement>();

    // run your agent's chat beside the browser once while it shows, then hold its end
    const beat = createBeat(
        () => !isReduced() && isShown(),
        () => scene,
    );
    const played = () => Math.min(beat(), scene.length - 1);
    const moment = () => scene.at(isReduced() ? undefined : played());
    const { look, choose } = createAssistantTurn("Claude", played, () => scene.length);

    // show the app the reader chose, else Pages, and the cancellations in Mail once they come
    const isChanged = () => moment().items.some((item) => item.kind === "app");
    const shown = () => chosen() ?? appOf("Pages");

    return (
        <section
            ref={setSection}
            {...style.attrs(lattice.span, lattice.ruled, lattice.section, lattice.docked)}
        >
            <AssistantContext value={look}>
                <Heading heading={heading} isTitle />
                <div
                    ref={setStage}
                    {...style.attrs(lattice.cell, lattice.figureCell, styles.stage)}
                >
                    <SpaceBrowser shown={shown()} isChanged={isChanged()} onShow={setChosen} />
                </div>
                <div {...style.attrs(lattice.cell, lattice.figureCell, styles.key)}>
                    <AgentChat title="Cancel what I moved off" moment={moment()} />
                </div>
                <div {...style.attrs(lattice.cell, lattice.dock)}>
                    <Dock open={look()} destack={stage()} onChoose={choose}>
                        <DockDivider />
                        <AssistantItems open={look()} />
                    </Dock>
                </div>
            </AssistantContext>
        </section>
    );
}

/** The stack section styles. */
const styles = style.create({
    stage: {
        containerType: "inline-size",
        gridColumn: { default: "1 / 8", [media.maxLg]: "1 / -1" },
        gridTemplateRows: { default: "minmax(0, 1fr)", [media.maxLg]: "30rem" },
    },
    key: {
        gridColumn: { default: "8 / -1", [media.maxLg]: "1 / -1" },
        position: "relative",
        gridTemplateRows: { default: "minmax(0, 1fr)", [media.maxLg]: "30rem" },
    },
});
