import * as style from "@destack/style";
import type { JSX } from "@destack/view";

import { lattice } from "./lattice.stylex";

/** The code point before alpha, so section one is named alpha. */
const LETTER_BASE = 0x3b0;

/** Return a section's star, alpha for the first, as a chart names a constellation's brightest. */
function letterOf(section: number): string {
    return String.fromCodePoint(LETTER_BASE + section);
}

/** Space two sections apart with open sky, its star named for the section below it. */
export function Interval(properties: { section?: number; children?: JSX.Element }) {
    return (
        <div aria-hidden="true" {...style.attrs(lattice.interval)}>
            {properties.section !== undefined && <Cut letter={letterOf(properties.section)} />}
            {properties.children}
        </div>
    );
}

/** Mark a section cut at both rails: a star on the cut line, and its name. */
function Cut(properties: { letter: string }) {
    return (
        <>
            <span {...style.attrs(lattice.cut, lattice.cutStart)}>
                {properties.letter}
                <span {...style.attrs(lattice.cutStroke)} />
            </span>
            <span {...style.attrs(lattice.cut, lattice.cutEnd)}>
                {properties.letter}
                <span {...style.attrs(lattice.cutStroke)} />
            </span>
        </>
    );
}

/** Tick the twelve columns along a sheet's top or bottom edge, as a chart marks its coordinates. */
export function Zones(properties: { isBottom?: boolean }) {
    return (
        <div
            aria-hidden="true"
            {...style.attrs(
                lattice.frame,
                lattice.zones,
                properties.isBottom === true && lattice.zonesBottom,
            )}
        />
    );
}
