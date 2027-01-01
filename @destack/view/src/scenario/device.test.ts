import { expect, test } from "@destack/test";
import { DeviceScreen } from "./device.ts";

test("read a device's screen, turned and under a scenario's own values", () => {
    expect({
        absent: DeviceScreen.of({}),
        phone: DeviceScreen.of({ device: "phone" }),
        turned: DeviceScreen.of({ device: "phone", orientation: "landscape" }),
        dense: DeviceScreen.of({ device: "phone", density: "device" }),
        window: DeviceScreen.of({ device: "tablet", width: 390, pointer: "mouse" }),
    }).toEqual({
        absent: {
            width: 1280,
            height: 800,
            density: 1,
            pointer: "mouse",
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        phone: {
            width: 393,
            height: 852,
            density: 1,
            pointer: "touch",
            insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        turned: {
            width: 852,
            height: 393,
            density: 1,
            pointer: "touch",
            insets: { top: 0, right: 59, bottom: 21, left: 59 },
        },
        dense: {
            width: 393,
            height: 852,
            density: 3,
            pointer: "touch",
            insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        window: {
            width: 390,
            height: 1180,
            density: 1,
            pointer: "mouse",
            insets: { top: 24, right: 0, bottom: 20, left: 0 },
        },
    });
});
