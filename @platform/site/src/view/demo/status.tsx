import * as style from "@destack/style";
import { weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { Show, useLocale } from "@destack/view";
import { palette } from "../palette.stylex";
import { useDemo } from "./demo";
import type { DeviceName } from "./device";

/** Draw the status bar of a device: its clock, its camera and its signals. */
export function StatusBar(properties: {
    /** The device, a phone with its camera in the bar. */
    readonly device: DeviceName;
    /** The styles of the place it stands in. */
    readonly xstyle?: style.Styles;
}) {
    // write the time as the phone's clock shows it
    const demo = useDemo();
    const locale = useLocale();
    const time = () =>
        locale().date(demo().story.now, {
            hour: "numeric",
            minute: "2-digit",
            hourCycle: "h23",
            timeZone: demo().story.zone,
        });

    return (
        <div
            {...style.attrs(
                styles.status,
                properties.device === "tablet" && styles.tablet,
                properties.xstyle,
            )}
        >
            <span>{time()}</span>
            <Show when={properties.device === "phone"}>
                <span {...style.attrs(styles.camera)} />
            </Show>
            <span data-note="signal" {...style.attrs(styles.signal)}>
                <Icon icon="signal" size={18} />
                <Icon icon="wifi" size={18} />
                <Icon icon="battery-full" size={22} />
            </span>
        </div>
    );
}

/** The styles of the status bar. */
const styles = style.create({
    status: {
        alignItems: "center",
        display: "grid",
        fontWeight: weight.semibold,
        gridTemplateColumns: "1fr auto 1fr",
        paddingBlockStart: "10px",
        textAlign: "center",
    },
    // spread the clock and the signals to the corners
    tablet: {
        display: "flex",
        justifyContent: "space-between",
        paddingBlockStart: "4px",
        paddingInline: "24px",
    },
    camera: {
        backgroundColor: palette.bezel,
        blockSize: "1.9em",
        borderRadius: "999px",
        inlineSize: "6.5em",
    },
    signal: { display: "inline-flex", gap: "5px", justifySelf: "center" },
});
