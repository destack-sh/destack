import { measure } from "../../layout/measure.stylex";
import { motion, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { createSignal, type JSX, onSettled, Show } from "@destack/view";
import { makeIntersectionObserver } from "@destack/view/primitives/intersection-observer";

import { ink, lattice } from "../../layout/lattice.stylex";
import { typography } from "../../layout/type";

/** A page whose scripts run, which draws each underline in once its heading shows. */
const SCRIPTED = "@media (scripting: enabled)";

/** The bottom band of the screen a heading rises past before its underline draws. */
const SEEN_MARGIN = "0px 0px -20% 0px";

/** A section's heading: its title and the passages underlined in it. */
export type SectionHeading = {
    /** The title. */
    title: string;
    /** The passages of the title drawn underlined, in order. */
    highlight: readonly string[];
};

/** Head a section with its title and what stands under it, anchored by an id when given. */
export function Heading(properties: {
    heading: SectionHeading;
    isTitle?: boolean;
    anchor?: string;
    children?: JSX.Element;
}) {
    // draw the title's underline once, the first time the heading rises past the screen's bottom fifth
    let header: HTMLElement | undefined;
    const [isSeen, setIsSeen] = createSignal(false);
    const sight = makeIntersectionObserver(
        [],
        (entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                setIsSeen(true);
                sight.stop();
            }
        },
        { rootMargin: SEEN_MARGIN },
    );
    onSettled(() => {
        // require the rendered header
        if (!header) {
            throw new TypeError("the heading rendered without its header");
        }
        sight.add(header);
    });

    return (
        <header ref={header} id={properties.anchor} {...style.attrs(lattice.cell, styles.heading)}>
            {/* the title and the sentence under it */}
            {properties.isTitle === true ? (
                <h1 {...style.attrs(typography.display, styles.title)}>
                    <Title heading={properties.heading} isDrawn={isSeen()} />
                </h1>
            ) : (
                <h2 {...style.attrs(typography.display, styles.title)}>
                    <Title heading={properties.heading} isDrawn={isSeen()} />
                </h2>
            )}
            <Show when={properties.children}>
                {(sentence) => (
                    <div {...style.attrs(typography.lead, styles.sentence)}>{sentence()}</div>
                )}
            </Show>
        </header>
    );
}

/** Set a title with its highlighted passages underlined, drawn in from the left once shown. */
function Title(properties: { heading: SectionHeading; isDrawn: boolean }) {
    // cut the title into plain and underlined runs
    const runs = () => {
        // walk the passages in order
        const result: { text: string; isHighlighted: boolean }[] = [];
        let rest = properties.heading.title;
        for (const passage of properties.heading.highlight) {
            // find the passage, or refuse a title that lacks it
            const at = rest.indexOf(passage);
            if (at === -1) {
                throw new Error(`'${passage}' is not in '${properties.heading.title}'`);
            }
            result.push({ text: rest.slice(0, at), isHighlighted: false });
            result.push({ text: passage, isHighlighted: true });
            rest = rest.slice(at + passage.length);
        }
        result.push({ text: rest, isHighlighted: false });

        return result;
    };

    return (
        <span>
            {runs().map((run) =>
                run.isHighlighted ? (
                    <span
                        {...style.attrs(
                            styles.highlight,
                            properties.isDrawn && styles.highlightDrawn,
                        )}
                    >
                        {run.text}
                    </span>
                ) : (
                    run.text
                ),
            )}
        </span>
    );
}

/** The heading styles. */
const styles = style.create({
    heading: {
        alignContent: "start",
        boxSizing: "border-box",
        display: "grid",
        rowGap: "0.75rem",
        scrollMarginTop: measure.bar,
    },
    title: {
        margin: 0,
        textWrap: "balance",
    },
    sentence: {
        color: ink.quiet,
        margin: 0,
        maxWidth: "64rem",
        textWrap: "pretty",
    },
    highlight: {
        backgroundImage: `linear-gradient(${swatch.accentSolid}, ${swatch.accentSolid})`,
        backgroundPosition: "left 0 bottom 0.04em",
        backgroundRepeat: "no-repeat",
        backgroundSize: { default: "100% 0.12em", [SCRIPTED]: "0% 0.12em" },
        transitionDuration: motion.durationLong,
        transitionProperty: "background-size",
        transitionTimingFunction: motion.easingEmphasised,
    },
    highlightDrawn: {
        backgroundSize: "100% 0.12em",
    },
});
