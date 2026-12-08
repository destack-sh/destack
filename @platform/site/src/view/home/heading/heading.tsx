import { measure } from "../../layout/measure.stylex";
import { motion, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { Crossfade } from "../figure/crossfade";
import { createSignal, type JSX, onSettled } from "@destack/view";
import { makeIntersectionObserver } from "@destack/view/primitives/intersection-observer";

import { ink, lattice } from "../../layout/lattice.stylex";
import { media } from "@destack/style/media.stylex";
import { typeScale } from "../../layout/type.stylex";
import { typography } from "../../layout/type";

/** How far beyond the screen a figure starts rendering: one screen, a quick flick's travel. */
const NEAR_MARGIN = "100% 0px";

/** A page whose scripts run, which draws each underline in once its heading shows. */
const SCRIPTED = "@media (scripting: enabled)";

/** The bottom band of the screen a heading rises past before its underline draws. */
const SEEN_MARGIN = "0px 0px -20% 0px";

/** A section's heading: its title, the passages underlined in it, and the sentence under it. */
export type SectionHeading = {
    /** The title. */
    title: string;
    /** The passages of the title drawn underlined, in order. */
    highlight: readonly string[];
    /** The plain sentence under the title that says what it means. */
    sentence: JSX.Element;
};

/** Head a section with its title and the sentence under it, anchored by an id when given. */
export function Heading(properties: {
    heading: SectionHeading;
    isTitle?: boolean;
    anchor?: string;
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
            <p {...style.attrs(typography.lead, styles.sentence)}>{properties.heading.sentence}</p>
        </header>
    );
}

/** Label the figure under a heading, fading between its stacked and destacked captions. */
export function FigureLabel(properties: {
    isOpen: boolean;
    stacked: string;
    destacked: string;
    children?: JSX.Element;
}) {
    // put the figure's section to sleep while it is off screen, so a switch applies there without motion
    let label: HTMLDivElement | undefined;
    const sight = makeIntersectionObserver([], (entries) => {
        for (const entry of entries) {
            entry.target.toggleAttribute("data-asleep", !entry.isIntersecting);
        }
    });

    // render the figure's cells from a screen away, before they scroll in, since Safari renders them only once in view
    const nearness = makeIntersectionObserver(
        [],
        (entries) => {
            for (const entry of entries) {
                entry.target.toggleAttribute("data-near", entry.isIntersecting);
            }
        },
        { rootMargin: NEAR_MARGIN },
    );
    onSettled(() => {
        // require the rendered label inside its section
        const section = label?.parentElement;
        if (!section) {
            throw new TypeError("the figure label rendered outside a section");
        }
        sight.add(section);
        nearness.add(section);
    });

    return (
        <div ref={label} data-figure-label {...style.attrs(lattice.cell, styles.label)}>
            <span {...style.attrs(styles.labelTitle)}>
                <Crossfade
                    isOpen={properties.isOpen}
                    stacked={properties.stacked}
                    destacked={properties.destacked}
                />
            </span>
            <span {...style.attrs(styles.labelControl)}>{properties.children}</span>
        </div>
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
        gridColumn: "1 / -1",
        justifyItems: "center",
        // give the head a little more air than the cells' inset
        paddingBlockEnd: `calc(${measure.inset} + 0.5rem)`,
        paddingBlockStart: { default: "1.5rem", [media.maxLg]: `calc(${measure.inset} + 0.5rem)` },
        paddingInline: measure.inset,
        rowGap: { default: "0.75rem", [media.maxLg]: "0.5rem" },
        scrollMarginTop: measure.bar,
        textAlign: "center",
    },
    labelTitle: {
        display: "inline-block",
    },
    label: {
        alignItems: "baseline",
        display: "flex",
        flexWrap: "wrap",
        fontSize: typeScale.body,
        fontWeight: 600,
        gap: "1rem",
        gridColumn: "1 / -1",
        margin: 0,
        paddingBlock: "0.875rem",
        paddingInline: measure.inset,
    },
    labelControl: {
        marginLeft: "auto",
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
