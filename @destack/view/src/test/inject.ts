import { BrowserEnvironment } from "@destack/environment/browser";
import { SCREEN, Screen } from "../example/screen.ts";

/** The page's own effects: its frames and its clock. */
const { display, clock } = BrowserEnvironment.system;

/** Wait for two frames, after which a page has drawn what the last input changed. */
async function idle(): Promise<void> {
    await display.frame();
    await display.frame();
}

/** Expose the whole document's screen, which a reality driver's steps act on. */
function expose(): void {
    Reflect.set(globalThis, SCREEN, new Screen(document.documentElement, idle, clock));
}

// expose the screen once the document is parsed, as an init script runs before it is
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", expose, { once: true });
} else {
    expose();
}
