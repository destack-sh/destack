import { BrowserEnvironment } from "@destack/environment/browser";
import { Screen, TestGlobal } from "../scenario/page/screen.ts";
import { INTERACTIVE_MARK } from "../static/mark.ts";

/** The page's own effects: its frames and its clock. */
const { display, clock } = BrowserEnvironment.system;

/** Wait for two frames, after which a page has drawn what the last input changed. */
async function idle(): Promise<void> {
    await display.frame();
    await display.frame();
}

/** Expose the whole document's screen, which a driver's steps act on in a universe. */
function expose(): void {
    TestGlobal.expose("screen", new Screen(document.documentElement, idle, clock));
}

/** Expose the screen once a list of marks says the page is interactive. */
function exposeInteractive(
    entries: PerformanceObserverEntryList,
    observer: PerformanceObserver,
): void {
    if (entries.getEntriesByName(INTERACTIVE_MARK).length > 0) {
        observer.disconnect();
        expose();
    }
}

// expose the screen once the page is interactive, which it marks after the init script runs
new PerformanceObserver(exposeInteractive).observe({ type: "mark", buffered: true });
