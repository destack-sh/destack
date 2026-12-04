import * as style from "@destack/style";
import { color, motion, radius } from "@destack/theme/tokens.stylex";

/** The look of everything pressable on the site: a soft lift that settles when pressed. */
export const press = style.create({
    key: {
        borderRadius: radius["3"],
        boxShadow: {
            default: `0 1px 2px color-mix(in srgb, ${color.foreground} 10%, transparent), 0 4px 12px -6px color-mix(in srgb, ${color.foreground} 18%, transparent)`,
            ":active": `0 1px 1px color-mix(in srgb, ${color.foreground} 10%, transparent)`,
        },
        transform: { default: "none", ":active": "translateY(1px)" },
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color, box-shadow, color, transform",
        transitionTimingFunction: motion.easingStandard,
    },
});
