import { Clock } from "../../clock/clock.ts";

/** Browser clocks. */
export const BrowserClock: { readonly system: Clock } = {
    /** The system's clock, whose timeouts end with their page. */
    system: {
        ...Clock.system,
        timeout: (milliseconds) => {
            // abort on a timer, as WebKit never frees a page with a listener on its own timeout
            const controller = new AbortController();
            setTimeout(() => {
                controller.abort(new DOMException("signal timed out", "TimeoutError"));
            }, milliseconds);

            return controller.signal;
        },
    },
};
