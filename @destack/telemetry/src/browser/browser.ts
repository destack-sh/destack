import type { Environment } from "@destack/environment";
import { BrowserContext } from "@destack/environment/browser";
import { type CaptureScope, Telemetry, type TelemetryOptions } from "../sdk/index.ts";

/** The window whose uncaught failures a page captures, and whose hiding exports them. */
export type CaptureWindow = Pick<Window, "addEventListener"> & {
    /** The page's document, read for its visibility. */
    readonly document: Pick<Document, "visibilityState">;
};

/** Start browser telemetry that captures a window's uncaught failures. */
export function startTelemetry(
    options: TelemetryOptions,
    environment: Pick<Environment, "clock" | "random">,
    target: CaptureWindow,
): Promise<Telemetry> {
    return Telemetry.start(options, BrowserContext.install(), {}, environment, (telemetry) =>
        captureWindow(telemetry, target),
    );
}

/** Start a worker's telemetry that captures its uncaught failures. */
export function startWorkerTelemetry(
    options: TelemetryOptions,
    environment: Pick<Environment, "clock" | "random">,
    target: CaptureScope,
): Promise<Telemetry> {
    return Telemetry.start(options, BrowserContext.install(), {}, environment, (telemetry) =>
        telemetry.captureFailures(target),
    );
}

/** Record a window's session with its uncaught errors and unhandled rejections. */
export function captureWindow(telemetry: Telemetry, target: CaptureWindow): () => void {
    // run the page's session from now until it hides, capturing its failures
    telemetry.startSession();
    const stopFailures = telemetry.captureFailures(target);

    // end the session as the page goes away, exporting it
    const onHide = () => {
        telemetry.endSession();
        void telemetry.flush().catch(telemetry.report);
    };

    // export before the page hides, the last moment it reliably runs
    const onVisibility = () => {
        if (target.document.visibilityState === "hidden") {
            void telemetry.flush().catch(telemetry.report);
        }
    };

    // listen for hiding until the telemetry shuts down
    const listening = new AbortController();
    const { signal } = listening;
    target.addEventListener("pagehide", onHide, { signal });
    target.addEventListener("visibilitychange", onVisibility, { signal });

    return () => {
        listening.abort();
        stopFailures();
    };
}
