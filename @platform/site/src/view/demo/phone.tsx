import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, shadow } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createUniqueId,
    createSignal,
    PageWindow,
    PageWindowContext,
    untrack,
} from "@destack/view";
import { palette } from "../palette.stylex";
import { Space } from "./browser";
import { Create } from "./create";
import { Demo, DemoContext, useDemo } from "./demo";
import { Search } from "./search";
import { PhoneStatus } from "./status";

/** The points of an iPhone's screen with its bezel of 12 points around. */
const DEVICE = { width: 417, height: 876 } as const;

/** The radius of the screen: its corners less the bezel. */
const SCREEN_RADIUS = "54px";

/** The room of the home indicator, in pixels. */
const INDICATOR = 26;

/** Draw a phone with the same space, which opens what the window beside opens. */
export function Phone() {
    // open the space a second time, on the phone's own screen
    const demo = useDemo();
    const pocket = createMemo(() => {
        const { space, story, backups } = demo();

        return untrack(() => new Demo(space, story, demo().shot(), backups()));
    });
    createEffect(
        () => [pocket(), demo().picked(), demo().shot()] as const,
        ([phone, scene, shot]) =>
            untrack(() => {
                phone.pick(scene);
                phone.play(shot);
            }),
    );
    const anchor = `--window-${createUniqueId().replaceAll(/[^\w-]/gu, "")}`;
    const pageWindow = new PageWindow(
        () => "compact",
        () => INDICATOR,
        { anchor, radius: SCREEN_RADIUS },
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
                <div {...style.attributes([styles.screen], { "anchor-name": anchor })}>
                    {/* Clock, camera and signal */}
                    <PhoneStatus xstyle={text.base} />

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
        borderRadius: SCREEN_RADIUS,
        color: color.foreground,
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: `54px minmax(0, 1fr) ${String(INDICATOR)}px`,
        overflow: "clip",
    },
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
