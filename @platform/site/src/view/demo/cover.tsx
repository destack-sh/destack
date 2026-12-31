import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { shadow } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { palette } from "../palette.stylex";
import type { Art, Book } from "./object";

/** The drawing on each cover, in a box of 120 by 120 under the title. */
const ARTS: Readonly<Record<Art, () => JSX.Element>> = {
    // a sun over two dunes, their far sides in the shade
    dune: () => (
        <>
            <circle cx="84" cy="34" r="19" fill={palette.cream} />
            <path d="M-4 78C24 46 48 44 66 60S104 82 124 66V124H-4Z" fill={swatches.yellow.seed} />
            <path d="M-4 104C20 96 40 62 58 62C52 82 66 98 124 100V124H-4Z" fill={palette.ember} />
            <path d="M58 62C52 82 66 98 124 100V124H40C62 106 40 88 58 62Z" fill={palette.ink} />
        </>
    ),
    // a door that does not say push or pull
    door: () => (
        <>
            <path d="M-4 108H124" />
            <rect x="38" y="30" width="44" height="78" rx="3" fill={palette.cream} />
            <rect x="46" y="39" width="28" height="24" rx="2" fill={swatches.blue.seed} />
            <circle cx="73" cy="76" r="4.5" fill={palette.ember} />
            <path d="M16 74H28M22 68L28 74L22 80M104 74H92M98 68L92 74L98 80" />
        </>
    ),
    // a planet of ice, its night side dark, over a sledge's track
    ice: () => (
        <>
            <circle cx="60" cy="50" r="34" fill={palette.cream} />
            <path d="M60 16A34 34 0 0 1 60 84C74 66 74 34 60 16Z" fill={palette.ink} />
            <path d="M32 40L42 48L38 58L50 66" />
            <path d="M-4 98L24 82L44 98L70 78L98 100L124 86V124H-4Z" fill={palette.cream} />
            <path d="M24 82L30 98M70 78L78 98" />
        </>
    ),
    // a page of panels
    panels: () => (
        <>
            <rect x="12" y="6" width="58" height="42" fill={palette.cream} />
            <rect x="78" y="6" width="30" height="42" fill={swatches.yellow.seed} />
            <rect x="12" y="56" width="30" height="50" fill={swatches.cyan.seed} />
            <rect x="50" y="56" width="58" height="50" fill={palette.cream} />
            <circle cx="41" cy="27" r="12" fill={palette.ember} />
            <path d="M97 12L88 28H97L90 42M20 92C24 76 30 76 34 92M60 72H98M60 82H98M60 92H82" />
        </>
    ),
    // towers on stilts
    cities: () => (
        <>
            <path d="M22 60V124M38 60V124M56 42V124M76 42V124M92 70V124M104 70V124" />
            <path d="M16 60V34L30 18L44 34V60Z" fill={palette.cream} />
            <path d="M50 42V16A16 16 0 0 1 82 16V42Z" fill={swatches.yellow.seed} />
            <path d="M86 70V46H110V70Z" fill={palette.ember} />
            <path d="M30 60V46M66 42V24M98 70V58" />
        </>
    ),
    // a month of days, most crossed out
    month: () => (
        <>
            <rect x="14" y="12" width="92" height="90" rx="5" fill={palette.cream} />
            <path d="M14 34H106M36 4V20M84 4V20" />
            <path d="M26 46L36 56M36 46L26 56M50 46L60 56M60 46L50 56M74 46L84 56M84 46L74 56M26 66L36 76M36 66L26 76M50 66L60 76M60 66L50 76" />
            <circle cx="79" cy="71" r="6" fill={palette.ember} />
        </>
    ),
    // a round door in a hill
    hill: () => (
        <>
            <circle cx="98" cy="20" r="11" fill={swatches.yellow.seed} />
            <path d="M-4 124V86C14 34 104 34 124 86V124Z" fill={palette.cream} />
            <circle cx="60" cy="90" r="25" fill={swatches.yellow.seed} />
            <path d="M60 65V115M35 90H85" />
            <circle cx="69" cy="82" r="3" fill={palette.ink} />
        </>
    ),
    // three rings, each through the next
    rings: () => (
        <>
            <circle cx="60" cy="38" r="26" stroke={palette.cream} stroke-width="9" />
            <circle cx="42" cy="70" r="26" stroke={swatches.yellow.seed} stroke-width="9" />
            <circle cx="78" cy="70" r="26" stroke={palette.ember} stroke-width="9" />
            <path d="M42 57A26 26 0 0 0 60 64" stroke={palette.cream} stroke-width="9" />
        </>
    ),
    // a planet among the stars
    stars: () => (
        <>
            <rect x="-4" y="-80" width="128" height="204" fill={palette.night} stroke="none" />
            <circle cx="60" cy="62" r="27" fill={palette.ember} />
            <path d="M34 72C10 90 12 98 36 88S104 48 108 36S96 34 84 48" stroke={palette.cream} />
            <path
                d="M18 20V20.1M100 88V88.1M88 8V8.1M24 48V48.1M104 12V12.1M46 108V108.1M80 104V104.1"
                stroke={palette.cream}
            />
        </>
    ),
    // a white whale over the waves
    whale: () => (
        <>
            <path
                d="M14 58C16 30 44 18 70 26C92 32 98 50 106 44C104 36 100 32 94 26C104 24 110 28 112 34C116 28 122 28 126 30C124 48 116 62 100 68C70 82 18 86 14 58Z"
                fill={palette.cream}
            />
            <path d="M34 50V50.1M16 62C28 68 40 66 48 60M48 18C46 8 40 6 34 8M48 18C52 8 58 6 64 10" />
            <path
                d="M-4 90Q8 80 20 90T44 90T68 90T92 90T116 90T140 90V124H-4Z"
                fill={swatches.blue.seed}
            />
            <path d="M8 106Q16 100 24 106M54 108Q62 102 70 108M92 106Q100 100 108 106" />
        </>
    ),
    // a square, a triangle and a line, and the sphere that visits them
    shapes: () => (
        <>
            <path d="M-4 96H124" />
            <rect x="12" y="62" width="34" height="34" fill={swatches.yellow.seed} />
            <path d="M54 96L72 64L90 96Z" fill={palette.cream} />
            <path d="M100 96V70" />
            <circle cx="64" cy="28" r="20" fill={palette.ember} />
            <path d="M44 28C52 36 76 36 84 28M22 74V74.1M34 74V74.1M66 84V84.1M76 84V84.1" />
        </>
    ),
    // a dial whose hand runs far past twelve
    dial: () => (
        <>
            <circle cx="60" cy="56" r="44" fill={palette.cream} />
            <path d="M60 18V26M60 86V94M22 56H30M90 56H98M33 29L38 34M87 29L82 34M33 83L38 78M87 83L82 78" />
            <path d="M60 56L60 32M60 56L78 66" stroke-width="5" />
            <circle cx="60" cy="56" r="5" fill={palette.ember} />
            <path
                d="M96 106C110 98 118 84 118 68M112 74L118 66L124 74"
                stroke={palette.ember}
                stroke-width="5"
            />
        </>
    ),
    // a porthole with an arm of the squid outside
    porthole: () => (
        <g transform="translate(13 24) scale(0.78)">
            <circle cx="60" cy="54" r="50" fill={swatches.yellow.seed} />
            <circle cx="60" cy="54" r="36" fill={swatches.blue.seed} />
            <path
                d="M42 85C34 62 48 52 60 56C70 60 66 70 60 68M42 85C54 91 68 91 80 84C84 58 78 34 56 36C42 38 40 48 44 54"
                stroke={palette.ember}
                stroke-width="8"
            />
            <path
                d="M60 10V10.1M60 98V98.1M16 54V54.1M104 54V54.1M29 23V23.1M91 23V23.1M29 85V85.1M91 85V85.1"
                stroke-width="5"
            />
        </g>
    ),
    // a machine on three legs, its beam over the houses
    tripod: () => (
        <>
            <path d="M34 36L-6 84V104L30 44Z" fill={swatches.yellow.seed} />
            <path
                d="M58 42C48 64 44 90 40 124M66 44V124M74 42C86 62 92 90 94 124"
                stroke-width="4"
            />
            <ellipse cx="66" cy="30" rx="36" ry="16" fill={palette.cream} />
            <path d="M44 20C48 4 84 4 88 20" fill={palette.ink} />
            <circle cx="40" cy="32" r="5" fill={palette.ember} />
            <path
                d="M-4 124V106L10 94L24 106V124M100 124V104L112 92L124 104V124"
                fill={palette.cream}
            />
        </>
    ),
    // a leaf, for the books you add
    leaf: () => (
        <>
            <path d="M60 104C16 76 26 26 60 8C94 26 104 76 60 104Z" fill={palette.cream} />
            <path d="M60 28V118M60 60L42 46M60 60L78 46M60 82L44 70M60 82L76 70" />
        </>
    ),
};

/** Draw the cover of a book: its title over a drawing, its author below. */
export function Cover(properties: { readonly book: Book }) {
    const isDark = () => properties.book.art === "stars";

    return (
        <span
            {...style.attrs(
                styles.cover(swatches[properties.book.cover].seed),
                isDark() && styles.dark,
            )}
        >
            <svg
                viewBox="0 0 120 120"
                preserveAspectRatio="xMidYMax slice"
                fill="none"
                stroke={palette.ink}
                stroke-width="3"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                {...style.attrs(styles.art)}
            >
                {ARTS[properties.book.art]()}
            </svg>
            <span {...style.attrs(styles.head)}>
                <span {...style.attrs(text.title, styles.title)}>{properties.book.title}</span>
                <span {...style.attrs(styles.author)}>{properties.book.author}</span>
            </span>
        </span>
    );
}

/** The styles of a cover, sized by its width. */
const styles = style.create({
    // round the side that opens, and crease the spine
    cover: (backgroundColor: string) => ({
        aspectRatio: "2 / 3",
        backgroundColor,
        borderEndEndRadius: 6,
        borderEndStartRadius: 2,
        borderStartEndRadius: 6,
        borderStartStartRadius: 2,
        boxShadow: shadow.raised,
        color: palette.ink,
        containerType: "inline-size",
        display: "block",
        flexShrink: 0,
        inlineSize: "100%",
        overflow: "hidden",
        position: "relative",
        textAlign: "start",
    }),
    dark: { color: palette.cream },
    art: {
        blockSize: "66.7%",
        inlineSize: "100%",
        insetBlockEnd: 0,
        insetInlineStart: 0,
        overflow: "visible",
        position: "absolute",
    },
    head: {
        display: "grid",
        gap: "2cqi",
        insetBlockStart: "7cqi",
        insetInline: "8cqi",
        position: "absolute",
    },
    title: { fontSize: "12cqi", lineHeight: 1.1, textWrap: "balance" },
    author: { fontSize: "8cqi", lineHeight: 1.2 },
});
