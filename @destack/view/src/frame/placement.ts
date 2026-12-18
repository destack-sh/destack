import { schema } from "@destack/schema";

/** Where a shell opens an object. */
const framePlacement = schema.enum([
    "here",
    "tab",
    "backgroundTab",
    "beside",
    "besideBackground",
    "window",
]);
/** Where a shell opens an object. */
export type FramePlacement = schema.Infer<typeof framePlacement>;

/** Where a shell opens an object, and where a click asks for it. */
export const FramePlacement = Object.assign(framePlacement, {
    /** Read where a click opens: Command a tab behind, Shift a window, Option beside. */
    of(event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): FramePlacement {
        // a tab, behind unless Shift brings it forward
        if (event.metaKey || event.ctrlKey) {
            return event.shiftKey ? "tab" : "backgroundTab";
        }
        // the pane beside
        else if (event.altKey) {
            return "beside";
        }
        // a window
        else if (event.shiftKey) {
            return "window";
        }
        // the active tab
        else {
            return "here";
        }
    },
});
