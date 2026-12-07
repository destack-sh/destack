import * as style from "@destack/style";

import { palette } from "../palette.stylex";

/** A drawn window narrower than a phone, where its lights give way to its content. */
const NARROW = "@container (max-width: 479px)";

/** Draw a window's close, minimize and zoom buttons, as a desktop window shows them. */
export function TrafficLights() {
    return <span aria-hidden="true" {...style.attrs(styles.lights)} />;
}

/** The window styles. */
const styles = style.create({
    lights: {
        alignSelf: "stretch",
        backgroundImage: `radial-gradient(circle at 6px 50%, ${palette.windowClose} 5.5px, transparent 6px), radial-gradient(circle at 26px 50%, ${palette.windowMinimize} 5.5px, transparent 6px), radial-gradient(circle at 46px 50%, ${palette.windowZoom} 5.5px, transparent 6px)`,
        backgroundRepeat: "no-repeat",
        display: { default: "block", [NARROW]: "none" },
        flexShrink: 0,
        width: "52px",
    },
});
