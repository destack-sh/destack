import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, shadow } from "@destack/theme/tokens.stylex";
import { safeArea } from "@destack/ui/shell.stylex";
import {
    createEffect,
    createMemo,
    createUniqueId,
    createSignal,
    PageWindow,
    PageWindowContext,
    Show,
    untrack,
    type WindowSize,
} from "@destack/view";
import { palette } from "../palette.stylex";
import { Space } from "./browser";
import { Create } from "./create";
import { Demo, DemoContext, useDemo } from "./demo";
import { Search } from "./search";
import { StatusBar } from "./status";

/** The frame of a device: its size with the bezel around in points, its corners, and its window. */
type Frame = {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
    /** The bezel around the screen. */
    readonly bezel: number;
    /** The radius of the frame. */
    readonly radius: number;
    /** The height of the status bar. */
    readonly status: number;
    /** The size class of the window. */
    readonly size: WindowSize;
};

/** An iPhone of 393 by 852 points, and an iPad of 744 by 1133 points. */
const DEVICES = {
    phone: { width: 417, height: 876, bezel: 12, radius: 66, status: 54, size: "compact" },
    tablet: { width: 784, height: 1173, bezel: 20, radius: 44, status: 30, size: "medium" },
} as const satisfies Readonly<Record<string, Frame>>;

/** The name of a device. */
export type DeviceName = keyof typeof DEVICES;

/** The room of the home indicator, in pixels. */
const INDICATOR = 26;

/** Draw a device with the same space, which opens what the window beside opens. */
export function Device(properties: { readonly name: DeviceName }) {
    // read the frame
    const frame = () => DEVICES[properties.name];

    // open the space a second time, on the device's own screen
    const demo = useDemo();
    const pocket = createMemo(() => {
        const { space, story, backups } = demo();

        return untrack(() => new Demo(space, story, demo().shot(), backups()));
    });
    createEffect(
        () => [pocket(), demo().scene(), demo().shot()] as const,
        ([phone, scene, shot]) =>
            untrack(() => {
                phone.pick(scene);
                phone.play(shot);
            }),
    );
    const anchor = `--window-${createUniqueId().replaceAll(/[^\w-]/gu, "")}`;
    const corner = () => `${String(frame().radius - frame().bezel)}px`;
    const pageWindow = new PageWindow(
        () => frame().size,
        () => INDICATOR,
        { anchor, radius: untrack(corner) },
    );

    // shrink the device to the room around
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
                    element.clientHeight / frame().height,
                    element.clientWidth / frame().width,
                ),
            ),
        );
        observer.observe(element);

        return () => observer.disconnect();
    });

    return (
        <div ref={setRoom} {...style.attrs(styles.room)}>
            <div
                data-component={properties.name === "phone" ? "Phone" : "Tablet"}
                {...style.attributes([styles.device, styles.frame(frame())], {
                    zoom: String(scale()),
                })}
            >
                {/* Buttons on the sides */}
                <Show when={properties.name === "phone"}>
                    <span {...style.attrs(styles.button, styles.volume)} />
                    <span {...style.attrs(styles.button, styles.power)} />
                </Show>

                {/* Screen */}
                <div
                    {...style.attributes([styles.screen, styles.glass(corner(), frame().status)], {
                        "anchor-name": anchor,
                    })}
                >
                    {/* Clock, camera and signal */}
                    <StatusBar device={properties.name} xstyle={text.base} />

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

/** The styles of a device. */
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
    device: {
        backgroundColor: palette.bezel,
        boxShadow: `0 0 0 3px ${palette.metal}, 0 0 0 4px ${palette.bezel}, ${shadow.overlay}`,
        boxSizing: "border-box",
        flexShrink: 0,
        position: "relative",
    },
    frame: (device: Frame) => ({
        blockSize: `${String(device.height)}px`,
        borderRadius: `${String(device.radius)}px`,
        inlineSize: `${String(device.width)}px`,
        padding: `${String(device.bezel)}px`,
    }),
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
        color: color.foreground,
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        overflow: "clip",
    },
    glass: (corner: string, status: number) => ({
        borderRadius: corner,
        gridTemplateRows: `${String(status)}px minmax(0, 1fr) ${String(INDICATOR)}px`,
    }),
    app: {
        // leave the room of the real screen's notch to the page around
        [safeArea.top]: "0px",
        [safeArea.right]: "0px",
        [safeArea.bottom]: "0px",
        [safeArea.left]: "0px",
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
