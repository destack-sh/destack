import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { size } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, For, type JSX, useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { followElement, ScrollArea } from "./index.ts";

/** The styles of the scrolling list. */
const styles = style.create({
    list: { height: `calc(5 * ${size[3]})` },
});

/** The milliseconds after which more lines arrive. */
const ARRIVAL = 100;

/** Keep an element in view as lines arrive above it and in it. */
export const scrollAreaFollow = defineScenario({
    of: ScrollArea,
    interaction: viewInteraction,
    name: "follow",
    parameters: {},
    render: () => <Followed />,
    when: [{ wait: 500 }],
    then: [{ texts: { role: "status" }, is: ["in view"] }],
});

/** Render a list that grows around the element it follows, and whether all of it is in view. */
function Followed(): JSX.Element {
    // follow the element
    const { clock } = useEnvironment();
    const [followed, setFollowed] = createSignal<HTMLElement>();
    const [lines, setLines] = createSignal(1);
    const [isWhole, setWhole] = createSignal(false);
    createEffect(followed, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const stop = followElement(element);
        const views = new IntersectionObserver(
            (entries) => setWhole(entries.at(-1)?.intersectionRatio === 1),
            { threshold: [0, 1] },
        );
        views.observe(element);
        clock
            .sleep(ARRIVAL)
            .then(() => setLines(20))
            .catch(reportError);

        return () => {
            stop();
            views.disconnect();
        };
    });

    return (
        <>
            <ScrollArea xstyle={styles.list}>
                <For each={Array.from({ length: lines() }, (_, index) => index + 1)}>
                    {(line) => <p>{`Line ${line}`}</p>}
                </For>
                <div ref={setFollowed}>
                    <p>Can you book it?</p>
                    <p>{lines() === 1 ? "" : "The hut, not the train"}</p>
                </div>
            </ScrollArea>
            <output>{isWhole() ? "in view" : "out of view"}</output>
        </>
    );
}
