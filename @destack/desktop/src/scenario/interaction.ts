import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A step of a desktop world: the desktop starting on a person's laptop, and quitting. */
export const DesktopStep = schema.union([
    schema.object({
        /** Launch the desktop until it opens its first window or the browser. */
        launch: schema.object({}),
    }),
    schema.object({
        /** Quit the desktop until it ends. */
        quit: schema.object({}),
    }),
]);
/** A step of a desktop world. */
export type DesktopStep = schema.Infer<typeof DesktopStep>;

/** An observation of a desktop world: the windows or browser pages the desktop opened. */
export const DesktopObservation = schema.object({
    /** Count the windows or the browser pages the desktop opened. */
    count: schema.enum(["window", "browser"]),
});
/** An observation of a desktop world. */
export type DesktopObservation = schema.Infer<typeof DesktopObservation>;

/** The interaction of desktop worlds, which the desktop's driver plays. */
export const desktopInteraction = defineInteraction<
    DesktopStep,
    DesktopObservation,
    Record<never, never>
>({
    name: "desktop",
    step: DesktopStep,
    observation: DesktopObservation,
    globals: schema.object({}),
    runtime: "any",
});
