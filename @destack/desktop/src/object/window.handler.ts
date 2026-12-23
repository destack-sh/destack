import { defineHandler } from "@destack/object";
import { window } from "./window.ts";

/** Open, focus and close windows. */
export default defineHandler(window, {
    focus: (call) => call.update({ focuses: call.target.focuses + 1 }),
});
