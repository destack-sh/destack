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

/** A page whose scripts run, which draws each underline in once its entry shows. */
const SCRIPTED = "@media (scripting: enabled)";

/** The bottom band of the screen an entry rises past before its underline draws. */
const SEEN_MARGIN = "0px 0px -20% 0px";

/** One sense of a form: its definition, the passages underlined in it, and the phrase under it. */
type Sense = {
    /** The definition. */
    definition: string;
    /** The passages of the definition drawn underlined, in order. */
    highlight: readonly string[];
    /** The plain phrase under the definition that says what it means. */
    sentence: JSX.Element;
};

/** One dictionary form of the word: its syllables, pronunciation, part of speech and sense. */
export type Form = {
    /** The headword's syllables, set with the dictionary dot between them. */
    syllables: readonly string[];
    /** The pronunciation, respelled in plain English syllables, such as "dee-stack". */
    pronunciation: string;
    /** The part of speech, such as verb or noun. */
    partOfSpeech: string;
    /** The sense this section shows. */
    sense: Sense;
};

/** Set a headword's syllables with the dictionary dot between them. */
function Syllables(properties: { syllables: readonly string[] }) {
    return (
        <>
            {properties.syllables.map((syllable, index) => (
                <>
                    {index > 0 && <span aria-hidden="true">·</span>}
                    {syllable}
                </>
            ))}
        </>
    );
}

/** Head a section with a dictionary entry, anchored by its part of speech, another id or none. */
export function Entry(properties: { form: Form; isTitle?: boolean; anchor?: string | null }) {
    // draw the definition's underline once, the first time the entry rises past the screen's bottom fifth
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
            throw new TypeError("the entry rendered without its header");
        }
        sight.add(header);
    });

    return (
        <header
            ref={header}
            id={
                properties.anchor === undefined
                    ? anchorOf(properties.form)
                    : (properties.anchor ?? undefined)
            }
            data-part-of-speech={properties.form.partOfSpeech}
            {...style.attrs(lattice.cell, lattice.divided, styles.entry)}
        >
            {/* the word: its headword at the definition's size, its pronunciation under it */}
            <p {...style.attrs(styles.word)}>
                <b {...style.attrs(typography.display, styles.headword)}>
                    <Syllables syllables={properties.form.syllables} />
                </b>
                <span {...style.attrs(styles.meta)}>{properties.form.pronunciation}</span>
            </p>

            {/* the meaning: its definition and the sentence under it */}
            {properties.isTitle === true ? (
                <h1 {...style.attrs(typography.display, styles.definition)}>
                    <Definition sense={properties.form.sense} isDrawn={isSeen()} />
                </h1>
            ) : (
                <h2 {...style.attrs(typography.display, styles.definition)}>
                    <Definition sense={properties.form.sense} isDrawn={isSeen()} />
                </h2>
            )}
            <p {...style.attrs(typography.lead, styles.sentence)}>
                {properties.form.sense.sentence}
            </p>
        </header>
    );
}

/** Return the anchor of a form's section: its part of speech, such as verb or past-participle. */
function anchorOf(form: Form): string {
    return form.partOfSpeech.replaceAll(" ", "-");
}

/** Label the figure under an entry with a usage example, as a dictionary does. */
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
            <span {...style.attrs(styles.title)}>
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

/** Set a definition with its highlighted passages underlined, drawn in from the left once shown. */
function Definition(properties: { sense: Sense; isDrawn: boolean }) {
    // cut the definition into plain and underlined runs
    const runs = () => {
        // walk the passages in order
        const result: { text: string; isHighlighted: boolean }[] = [];
        let rest = properties.sense.definition;
        for (const passage of properties.sense.highlight) {
            // find the passage, or refuse a definition that lacks it
            const at = rest.indexOf(passage);
            if (at === -1) {
                throw new Error(`'${passage}' is not in '${properties.sense.definition}'`);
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

/** The entry styles. */
const styles = style.create({
    entry: {
        display: "grid",
        alignContent: "start",
        gridColumn: "1 / -1",
        boxSizing: "border-box",
        // give the head a little more air than the cells' inset
        paddingBlockEnd: `calc(${measure.inset} + 0.5rem)`,
        paddingBlockStart: { default: "1.5rem", [media.maxLg]: `calc(${measure.inset} + 0.5rem)` },
        paddingInline: measure.inset,
        alignItems: "baseline",
        columnGap: { default: "2rem", [media.maxLg]: "0.75rem" },
        gridTemplateAreas: {
            default: `"headword title" "pronunciation sentence"`,
            [media.maxLg]: `"word" "title" "sentence"`,
        },
        gridTemplateColumns: {
            default: `${measure.word} minmax(0, 1fr)`,
            [media.maxLg]: "minmax(0, 1fr)",
        },
        rowGap: { default: "0.875rem", [media.maxLg]: "0.5rem" },
        scrollMarginTop: measure.bar,
    },
    title: {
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
    word: {
        alignItems: "baseline",
        columnGap: "0.75rem",
        // lay the headword and its pronunciation on the title's and the sentence's rows, sharing their baselines
        display: { default: "contents", [media.maxLg]: "flex" },
        flexWrap: "wrap",
        gridArea: { default: "auto", [media.maxLg]: "word" },
        justifyItems: { default: "end", [media.maxLg]: "start" },
        margin: 0,
        rowGap: "0.5rem",
        textAlign: { default: "end", [media.maxLg]: "start" },
    },
    meta: {
        color: ink.quiet,
        fontSize: { default: typeScale.lead, [media.maxLg]: typeScale.body },
        gridArea: { default: "pronunciation", [media.maxLg]: "auto" },
        justifySelf: { default: "end", [media.maxLg]: "auto" },
        lineHeight: 1.45,
    },
    headword: {
        color: swatch.accentSolid,
        gridArea: { default: "headword", [media.maxLg]: "auto" },
        justifySelf: { default: "end", [media.maxLg]: "auto" },
        fontSize: { default: typeScale.display, [media.maxLg]: typeScale.headword },
        whiteSpace: "nowrap",
    },
    definition: {
        gridArea: "title",
        margin: 0,
        textWrap: "balance",
    },
    sentence: {
        color: ink.quiet,
        gridArea: "sentence",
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
