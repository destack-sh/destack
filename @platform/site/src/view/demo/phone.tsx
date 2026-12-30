import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, shadow, weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import {
    createEffect,
    createMemo,
    createSignal,
    PageWindow,
    PageWindowContext,
    untrack,
    useLocale,
} from "@destack/view";
import { palette } from "../palette.stylex";
import { Space } from "./browser";
import { Create } from "./create";
import { Demo, DemoContext, useDemo } from "./demo";
import { Search } from "./search";

/** The points of an iPhone's screen with its bezel of 12 points around. */
const DEVICE = { width: 417, height: 876 } as const;

/** Draw a phone with the same space, which opens what the window beside opens. */
export function Phone() {
    // open the space a second time, on the phone's own screen
    const demo = useDemo();
    const locale = useLocale();
    const pocket = createMemo(() => {
        const { space, story, backups } = demo();

        return untrack(() => new Demo(space, story, demo().shot(), backups()));
    });
    createEffect(
        () => [pocket(), demo().shot()] as const,
        ([phone, shot]) => untrack(() => phone.play(shot)),
    );
    const pageWindow = new PageWindow(
        () => "compact",
        () => 0,
    );

    // shrink the phone to the room around
    const [room, setRoom] = createSignal<HTMLElement>();
    const [scale, setScale] = createSignal(0.75, { ownedWrite: true });
    createEffect(room, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const observer = new ResizeObserver(() =>
            setScale(
                Math.min(
                    1,
                    element.clientHeight / DEVICE.height,
                    element.clientWidth / DEVICE.width,
                ),
            ),
        );
        observer.observe(element);

        return () => observer.disconnect();
    });

    // write the time as the phone's clock shows it
    const time = () =>
        locale().date(demo().story.now, {
            hour: "numeric",
            minute: "2-digit",
            hourCycle: "h23",
            timeZone: demo().story.zone,
        });

    return (
        <div ref={setRoom} {...style.attrs(styles.room)}>
            <div
                data-component="Phone"
                {...style.attributes([styles.phone], { zoom: String(scale()) })}
            >
                {/* Buttons on the sides */}
                <span {...style.attrs(styles.button, styles.volume)} />
                <span {...style.attrs(styles.button, styles.power)} />

                {/* Screen */}
                <div {...style.attrs(styles.screen)}>
                    {/* Clock, camera and signal */}
                    <div {...style.attrs(text.base, styles.status)}>
                        <span>{time()}</span>
                        <span {...style.attrs(styles.camera)} />
                        <span data-note="signal" {...style.attrs(styles.signal)}>
                            <Icon icon="signal" size={18} />
                            <Icon icon="wifi" size={18} />
                            <Icon icon="battery-full" size={22} />
                        </span>
                    </div>

                    {/* App */}
                    <div data-component="SitePage" {...style.attrs(styles.app)}>
                        <PageWindowContext value={pageWindow}>
                            <DemoContext value={pocket}>
                                <Space />
                                <Search />
                                <Create />
                            </DemoContext>
                        </PageWindowContext>
                    </div>

                    {/* Home indicator */}
                    <span {...style.attrs(styles.indicator)} />
                </div>
            </div>
        </div>
    );
}

/** The styles of the phone. */
const styles = style.create({
    room: {
        display: "grid",
        minBlockSize: 0,
        minInlineSize: 0,
        overflow: "clip",
        overflowClipMargin: "8px",
        placeItems: "center",
    },
    // draw the frame as a band of metal around a black bezel
    phone: {
        backgroundColor: palette.bezel,
        blockSize: `${String(DEVICE.height)}px`,
        borderRadius: "66px",
        boxShadow: `0 0 0 3px ${palette.metal}, 0 0 0 4px ${palette.bezel}, ${shadow.overlay}`,
        boxSizing: "border-box",
        flexShrink: 0,
        inlineSize: `${String(DEVICE.width)}px`,
        padding: "12px",
        position: "relative",
    },
    button: {
        backgroundColor: palette.metal,
        borderRadius: "2px",
        inlineSize: "4px",
        position: "absolute",
    },
    volume: {
        blockSize: "62px",
        boxShadow: `0 78px 0 ${palette.metal}`,
        insetBlockStart: "190px",
        insetInlineStart: "-6px",
    },
    power: { blockSize: "100px", insetBlockStart: "220px", insetInlineEnd: "-6px" },
    screen: {
        backgroundColor: color.background,
        blockSize: "100%",
        borderRadius: "54px",
        color: color.foreground,
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "54px minmax(0, 1fr) 26px",
        overflow: "clip",
    },
    status: {
        alignItems: "center",
        display: "grid",
        fontWeight: weight.semibold,
        gridTemplateColumns: "1fr auto 1fr",
        paddingBlockStart: "10px",
        textAlign: "center",
    },
    camera: {
        backgroundColor: palette.bezel,
        blockSize: "35px",
        borderRadius: "999px",
        inlineSize: "122px",
    },
    signal: { display: "inline-flex", gap: "5px", justifySelf: "center" },
    app: {
        containerType: "size",
        minBlockSize: 0,
        overflow: "clip",
        position: "relative",
    },
    indicator: {
        alignSelf: "center",
        backgroundColor: color.foreground,
        blockSize: "5px",
        borderRadius: "999px",
        inlineSize: "139px",
        justifySelf: "center",
    },
});
