import { media } from "@destack/style/media.stylex";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { createSignal } from "@destack/view";
import { createTimer } from "@destack/view/primitives/timer";
import { createReducedMotion } from "@destack/view/motion";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";

import { lattice } from "../../layout/lattice.stylex";
import { Entry, type Form } from "../entry/entry";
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
import { type App, appOf, apps, SpaceBrowser } from "./space";
import { tagline } from "../../content/site";

/** The apps the browser turns through on its own: all but Piano, which the next section x-rays. */
const TOUR = apps.filter((app) => app.name !== "Piano");

/** The milliseconds each app holds before the browser turns to the next. */
const PAGE_TIME = 5200;

/** The verb, which titles the page. */
export const verb: Form = {
    syllables: ["de", "stack"],
    pronunciation: "dee-stack",
    partOfSpeech: "verb",
    sense: {
        definition: "to own your stack",
        highlight: ["own"],
        sentence: tagline,
    },
};

/** Open the page with the verb: your stack, by your apps in a browser and your agent beside. */
export function Stack() {
    // hold the app the reader chose, and the app the browser turns to on its own
    const [chosen, setChosen] = createSignal<App | undefined>(undefined);
    const [turned, setTurned] = createSignal(0);

    // follow the motion the section shows, and whether it is on screen
    const [section, setSection] = createSignal<HTMLElement>();
    const isReduced = createReducedMotion(section);
    const isShown = createVisibilityObserver(section, { initialValue: true });

    // run your agent's chat beside the browser while it shows
    const beat = createBeat(
        () => !isReduced() && isShown(),
        () => scene,
    );
    const moment = () => scene.at(isReduced() ? undefined : beat() % scene.length);
    const { look, choose } = createAssistantTurn("Claude", beat, () => scene.length);

    // show the app the reader chose, Mail once you ask your agent, or the app turned to
    const isAsked = () => moment().items.some((item) => item.kind === "ask");
    const isChanged = () => moment().items.some((item) => item.kind === "app");
    const shown = () =>
        chosen() ??
        (isAsked() ? appOf("Mail") : present(TOUR[turned() % TOUR.length], "turned app"));

    // turn to the next app every page time, held once the reader chose one or while off screen
    createTimer(
        () => setTurned((count) => count + 1),
        () => (isReduced() || chosen() !== undefined || !isShown() ? false : PAGE_TIME),
        "interval",
    );

    return (
        <section
            ref={setSection}
            {...style.attrs(lattice.span, lattice.ruled, lattice.section, lattice.docked)}
        >
            <AssistantContext value={look}>
                <Entry form={verb} />
                <div {...style.attrs(lattice.cell, lattice.figureCell, styles.stage)}>
                    <SpaceBrowser shown={shown()} isChanged={isChanged()} onShow={setChosen} />
                </div>
                <div {...style.attrs(lattice.cell, lattice.figureCell, styles.key)}>
                    <AgentChat title="Notes in my mail" moment={moment()} />
                </div>
                <div {...style.attrs(lattice.cell, lattice.dock)}>
                    <Dock open={look()} onChoose={choose}>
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
