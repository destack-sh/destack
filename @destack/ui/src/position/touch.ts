import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { icon, size, text } from "@destack/theme/tokens.stylex";
import { icons } from "../icon/icons.stylex.ts";

/** The least height of a row under a finger, the 44 points of Apple's guidelines. */
const TOUCH_ROW = "44px";

/** The height of a small control in such a row, which leaves 8 pixels to the next one's. */
const TOUCH_CONTROL = "36px";

/** The size of a control in a bar on touch screens. */
const TOUCH_BAR = "40px";

/** The size of small text under a finger: 14 pixels beside the 16 of a row. */
const TOUCH_SMALL = `calc(${text.baseFontSize} * 0.875)`;

/** The sizes of the rows, controls, icons and text under a finger. */
const styles = style.create({
    touch: {
        // grow the rows and controls
        [size.row]: { default: null, [media.pointerCoarse]: TOUCH_ROW },
        [size[1]]: { default: null, [media.pointerCoarse]: TOUCH_CONTROL },
        [size[2]]: { default: null, [media.pointerCoarse]: TOUCH_ROW },
        [size[3]]: { default: null, [media.pointerCoarse]: TOUCH_ROW },
        // grow the icons with the larger text
        [icon.base]: { default: null, [media.pointerCoarse]: icon.lg },
        [icons.size]: { default: null, [media.pointerCoarse]: icon.lg },
        // set the rows in the text a phone reads
        [text.smFontSize]: { default: null, [media.pointerCoarse]: text.baseFontSize },
        [text.smLineHeight]: { default: null, [media.pointerCoarse]: text.baseLineHeight },
        [text.xsFontSize]: { default: null, [media.pointerCoarse]: TOUCH_SMALL },
        [text.xsLineHeight]: { default: null, [media.pointerCoarse]: text.baseLineHeight },
    },
    // set the lines of a list of values as close as their controls
    lines: {
        [size.row]: { default: null, [media.pointerCoarse]: TOUCH_CONTROL },
    },
    // enlarge controls but not icons
    bar: {
        [size[1]]: { default: null, [media.pointerCoarse]: TOUCH_CONTROL },
        [size[2]]: { default: null, [media.pointerCoarse]: TOUCH_BAR },
        [size[3]]: { default: null, [media.pointerCoarse]: TOUCH_ROW },
    },
});

/** Size the rows and controls inside an element for a finger, where one points. */
export const touch: style.Styles = styles.touch;

/** Set lines of labels and values closer than rows on touch screens, inside `touch`. */
export const touchLines: style.Styles = styles.lines;

/** Enlarge a bar's controls on touch screens. */
export const touchBar: style.Styles = styles.bar;
