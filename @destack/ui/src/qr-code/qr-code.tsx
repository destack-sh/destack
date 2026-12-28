import * as style from "@destack/style";
import { radius, space } from "@destack/theme/tokens.stylex";
import { createMemo, type JSX } from "@destack/view";
import { QrMatrix } from "./matrix.ts";

/** The light modules around a code, which a scanner needs to find it (ISO/IEC 18004). */
const QUIET_MODULES = 4;

/** The styles of a QR code, dark on light in either scheme as scanners read it. */
const styles = style.create({
    code: {
        inlineSize: `calc(12 * ${space[4]})`,
        blockSize: `calc(12 * ${space[4]})`,
        borderRadius: radius[3],
        backgroundColor: "white",
        color: "black",
    },
});

/** The properties of a QR code. */
export interface QrCodeProperties {
    /** The text it carries, such as a link. */
    readonly value: string;
    /** What it is for, told to assistive technology. */
    readonly label: string;
}

/** Render a text as a QR code that a phone scans. */
export function QrCode(properties: QrCodeProperties): JSX.Element {
    // draw each dark module as a square of one path
    const matrix = createMemo(() => QrMatrix.encode(properties.value));
    const side = () => matrix().size + 2 * QUIET_MODULES;
    const path = () => {
        const modules = Array.from({ length: matrix().size }, (_, index) => index);

        return modules
            .flatMap((y) =>
                modules
                    .filter((x) => matrix().isDark(x, y))
                    .map((x) => `M${x + QUIET_MODULES} ${y + QUIET_MODULES}h1v1h-1z`),
            )
            .join("");
    };

    return (
        <svg
            role="img"
            aria-label={properties.label}
            viewBox={`0 0 ${side()} ${side()}`}
            shape-rendering="crispEdges"
            {...style.attrs(styles.code)}
        >
            <path d={path()} fill="currentColor" />
        </svg>
    );
}
