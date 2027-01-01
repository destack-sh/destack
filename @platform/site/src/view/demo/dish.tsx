import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import type { JSX } from "@destack/view";
import { palette } from "../palette.stylex";
import type { Dish, Recipe } from "./object";

/** The drawing of each dish, in a box of 120 by 120. */
const DISHES: Readonly<Record<Dish, () => JSX.Element>> = {
    // a bowl of red soup from above, a swirl of cream and two leaves on it
    soup: () => (
        <>
            <circle cx="60" cy="60" r="46" fill={palette.cream} />
            <circle cx="60" cy="60" r="35" fill={swatches.red.seed} />
            <path
                d="M42 62C42 48 60 42 70 50S76 74 62 74S50 62 60 60"
                stroke={palette.cream}
                stroke-width="6"
            />
            <path d="M70 40C72 30 82 30 86 34C84 42 76 46 70 40Z" fill={swatches.green.seed} />
            <path d="M68 42C60 36 52 38 50 42C54 48 62 50 68 42Z" fill={swatches.green.seed} />
        </>
    ),
    // a pizza, one slice pulled out
    pizza: () => (
        <>
            <path d="M60 62L60 14A48 48 0 1 0 104 82Z" fill={swatches.yellow.seed} />
            <path d="M60 62V24A38 38 0 1 0 95 78Z" fill={swatches.red.seed} />
            <path d="M70 54V8A48 48 0 0 1 112 74Z" fill={swatches.yellow.seed} />
            <path d="M70 54V18A38 38 0 0 1 103 70Z" fill={swatches.red.seed} />
            <circle cx="40" cy="48" r="8" fill={palette.cream} />
            <circle cx="50" cy="82" r="9" fill={palette.cream} />
            <circle cx="84" cy="42" r="7" fill={palette.cream} />
            <path d="M28 66C34 60 42 62 44 68C38 74 30 74 28 66Z" fill={swatches.green.seed} />
            <path d="M66 76C72 70 80 72 82 78C76 84 68 84 66 76Z" fill={swatches.green.seed} />
        </>
    ),
    // a pot of cheese over a flame, a fork with bread in it
    fondue: () => (
        <>
            <path d="M96 10L70 48" stroke-width="5" />
            <path d="M26 58H8M94 58H112" stroke-width="6" />
            <path d="M22 48H98C98 76 84 88 60 88S22 76 22 48Z" fill={palette.cream} />
            <path
                d="M22 48C22 38 98 38 98 48V54C92 62 86 54 80 56V66C80 72 70 72 70 66V58C60 54 50 62 40 56C32 52 26 60 22 54Z"
                fill={swatches.yellow.seed}
            />
            <rect x="62" y="28" width="18" height="16" rx="4" fill={swatches.brown.seed} />
            <path d="M34 106H86M42 88L34 106M78 88L86 106" />
            <path d="M60 92C68 98 66 106 60 106S52 98 60 92Z" fill={palette.ember} />
        </>
    ),
    // a plate of rice with mushrooms on it
    risotto: () => (
        <>
            <circle cx="60" cy="60" r="48" fill={palette.cream} />
            <path
                d="M30 58C28 38 46 28 62 30C82 30 94 44 90 62C90 82 72 92 54 88C38 86 30 74 30 58Z"
                fill={swatches.yellow.seed}
            />
            <path d="M40 58C40 44 64 44 64 58Z" fill={swatches.brown.seed} />
            <path d="M48 58V68H56V58" fill={palette.cream} />
            <path d="M62 78C62 64 86 64 86 78Z" fill={swatches.brown.seed} />
            <path d="M70 78V86H78V78" fill={palette.cream} />
            <path d="M70 42L74 46M80 50L76 54M44 76L48 80M42 44V44.1M68 60L72 58" />
        </>
    ),
    // a bowl half curry, half rice
    curry: () => (
        <>
            <circle cx="60" cy="60" r="48" fill={palette.ink} />
            <circle cx="60" cy="60" r="38" fill={palette.cream} />
            <path
                d="M60 22C46 34 74 46 60 60S46 84 60 98A38 38 0 0 0 60 22Z"
                fill={palette.ember}
            />
            <circle cx="78" cy="48" r="6" fill={swatches.yellow.seed} />
            <circle cx="74" cy="68" r="6" fill={swatches.yellow.seed} />
            <circle cx="86" cy="62" r="5" fill={swatches.yellow.seed} />
            <path d="M36 48L40 52M44 40L48 38M34 64L38 62M44 74L48 78M42 58V58.1M50 52L52 48" />
            <path d="M62 82C66 76 74 78 76 82C72 88 64 88 62 82Z" fill={swatches.green.seed} />
        </>
    ),
    // a bowl of salad from the side
    salad: () => (
        <>
            <path
                d="M16 58C10 42 24 34 32 40C34 24 52 20 58 32C66 18 84 24 84 38C98 34 110 44 104 58Z"
                fill={swatches.green.seed}
            />
            <circle cx="40" cy="48" r="11" fill={swatches.red.seed} />
            <rect
                x="56"
                y="36"
                width="18"
                height="18"
                rx="2"
                transform="rotate(14 65 45)"
                fill={palette.cream}
            />
            <circle cx="88" cy="52" r="9" fill={swatches.red.seed} />
            <path d="M8 58H112C112 86 92 104 60 104S8 86 8 58Z" fill={palette.cream} />
            <path d="M20 74C40 82 80 82 100 74" stroke={swatches.blue.seed} stroke-width="6" />
        </>
    ),
    // a stack of pancakes, butter and syrup on top
    pancakes: () => (
        <>
            <ellipse cx="60" cy="98" rx="52" ry="10" fill={palette.cream} />
            <rect x="20" y="78" width="80" height="18" rx="9" fill={swatches.yellow.seed} />
            <rect x="24" y="62" width="76" height="18" rx="9" fill={swatches.yellow.seed} />
            <rect x="18" y="46" width="80" height="18" rx="9" fill={swatches.yellow.seed} />
            <path
                d="M24 44C26 32 94 32 96 44C96 52 90 48 88 54V68C88 74 80 74 80 68V58C68 54 52 60 42 56V76C42 82 34 82 34 76V54C28 54 24 50 24 44Z"
                fill={swatches.brown.seed}
            />
            <path d="M50 30L64 24L74 30L60 38Z" fill={palette.cream} />
            <path d="M50 30V36L60 44L74 36V30" fill={palette.cream} />
            <path d="M60 38V44" />
        </>
    ),
    // a pie under a lattice
    pie: () => (
        <>
            <circle cx="60" cy="60" r="48" fill={swatches.yellow.seed} />
            <circle cx="60" cy="60" r="37" fill={swatches.brown.seed} />
            <path
                d="M42 29V91M60 24V96M78 29V91M29 42H91M24 60H96M29 78H91"
                stroke={palette.ink}
                stroke-width="13"
            />
            <path
                d="M42 29V91M60 24V96M78 29V91M29 42H91M24 60H96M29 78H91"
                stroke={palette.cream}
                stroke-width="7"
            />
            <path d="M60 12V18M60 102V108M12 60H18M102 60H108M26 26L30 30M94 26L90 30M26 94L30 90M94 94L90 90" />
        </>
    ),
};

/** Draw the picture of a recipe on its hue. */
export function DishPicture(properties: { readonly recipe: Recipe }) {
    return (
        <span {...style.attrs(styles.plate(swatches[properties.recipe.hue].seed))}>
            <svg
                viewBox="0 0 120 120"
                fill="none"
                stroke={palette.ink}
                stroke-width="3"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                {...style.attrs(styles.art)}
            >
                {DISHES[properties.recipe.dish]()}
            </svg>
        </span>
    );
}

/** The styles of a picture, sized by its place. */
const styles = style.create({
    plate: (backgroundColor: string) => ({
        backgroundColor,
        blockSize: "100%",
        display: "grid",
        inlineSize: "100%",
        placeItems: "center",
    }),
    art: { blockSize: "82%", display: "block", inlineSize: "82%", overflow: "visible" },
});
