import * as style from "@destack/style";
import type { JSX } from "@destack/view";

import { lattice } from "./lattice.stylex";

/** Space two sheets apart with open sky, carrying what the page sets there. */
export function Interval(properties: { children?: JSX.Element }) {
    return (
        <div aria-hidden="true" {...style.attrs(lattice.interval)}>
            {properties.children}
        </div>
    );
}
