import { expect, refusal, test, vi } from "@destack/test";
import { captureScreen, isScreenCapturable } from "./capture.ts";

test("refuse a screen the person does not share", async () => {
    // refuse in the browser's question
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getDisplayMedia: () =>
                Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
        },
    });

    expect([isScreenCapturable(), await refusal(() => captureScreen())]).toEqual([
        true,
        ["FORBIDDEN", "SCREEN_DENIED", "screen is forbidden: the browser cannot share it"],
    ]);
    vi.unstubAllGlobals();
});

test("refuse a picture on a device without one", async () => {
    vi.stubGlobal("navigator", {
        mediaDevices: {
            getDisplayMedia: () =>
                Promise.reject(new DOMException("Not supported", "NotSupportedError")),
        },
    });

    expect(await refusal(() => captureScreen())).toEqual([
        "NOT_IMPLEMENTED",
        "SCREEN_UNSUPPORTED",
        "screen is not supported: the browser takes no pictures",
    ]);
    vi.unstubAllGlobals();
});

test("take no picture on a phone", () => {
    vi.stubGlobal("navigator", { mediaDevices: {} });

    expect(isScreenCapturable()).toBe(false);
    vi.unstubAllGlobals();
});
