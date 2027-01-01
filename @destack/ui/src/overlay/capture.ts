import { ViewError } from "@destack/view/error";
import type { AnnotationArea } from "./area.tsx";

/** The options of a capture that offer the page's own tab first, which browsers may ignore. */
const OWN_TAB = { video: true, audio: false, preferCurrentTab: true };

/** Report whether the browser takes pictures of the screen, which phones do not. */
export function isScreenCapturable(): boolean {
    return "getDisplayMedia" in (navigator.mediaDevices ?? {});
}

/** Take a picture of the screen the person picks, or of an area of the page in it, as a PNG. */
export async function captureScreen(area?: AnnotationArea): Promise<Blob> {
    // open the browser's question which screen to share
    const stream = await navigator.mediaDevices.getDisplayMedia(OWN_TAB).catch((error: unknown) => {
        throw refusalOf(error);
    });
    try {
        // refuse an area of a screen or window, where the page may stand anywhere
        const [track] = stream.getVideoTracks();
        if (area !== undefined && track?.getSettings().displaySurface !== "browser") {
            throw ViewError.of(
                "SCREEN_AREA_UNSUPPORTED",
                "an area of the screen is not supported: the person shares no tab",
            );
        }

        // show its first frame
        const video = document.createElement("video");
        video.srcObject = stream;
        video.muted = true;
        await video.play();

        // draw the area of the frame, in the pixels of the screen
        const scale = video.videoWidth / window.innerWidth;
        const from =
            area === undefined
                ? { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight }
                : {
                      x: area.x * scale,
                      y: area.y * scale,
                      width: area.width * scale,
                      height: area.height * scale,
                  };
        const canvas = new OffscreenCanvas(Math.round(from.width), Math.round(from.height));
        const context = canvas.getContext("2d");
        if (context === null) {
            throw new TypeError("cannot draw the screen: the browser gives no 2d context");
        }
        context.drawImage(
            video,
            from.x,
            from.y,
            from.width,
            from.height,
            0,
            0,
            canvas.width,
            canvas.height,
        );

        return await canvas.convertToBlob({ type: "image/png" });
    } finally {
        // stop the capture
        for (const track of stream.getTracks()) {
            track.stop();
        }
    }
}

/** Read why the browser shares no screen: the person refuses, or the device cannot. */
function refusalOf(error: unknown): unknown {
    const name = error instanceof DOMException ? error.name : undefined;
    const options = { cause: error };
    if (name === "NotAllowedError") {
        const message = "screen is forbidden: the browser cannot share it";

        return ViewError.of("SCREEN_DENIED", message, options);
    } else if (name === "NotSupportedError") {
        const message = "screen is not supported: the browser takes no pictures";

        return ViewError.of("SCREEN_UNSUPPORTED", message, options);
    } else {
        return error;
    }
}
