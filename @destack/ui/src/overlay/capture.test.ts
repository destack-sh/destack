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

test("take no picture on a phone", () => {
    vi.stubGlobal("navigator", { mediaDevices: {} });

    expect(isScreenCapturable()).toBe(false);
    vi.unstubAllGlobals();
});
