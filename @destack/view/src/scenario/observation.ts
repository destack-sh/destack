import { schema } from "@destack/schema";
import { Locator } from "./locator.ts";

/** The ARIA states an observation reads. */
export const OBSERVED_STATES = ["checked", "disabled", "expanded", "pressed", "selected"] as const;

/** What a UI driver reads after a step, as a JSON value. */
export const Observation = schema.union([
    schema.object({
        /** The accessible name of the focused element, none when nothing has the focus. */
        focused: schema.object({}),
    }),
    schema.object({
        /** The accessible name of the element. */
        name: Locator,
    }),
    schema.object({
        /** The accessible name of each matching element, in document order. */
        names: Locator,
    }),
    schema.object({
        /** The text of the element. */
        text: Locator,
    }),
    schema.object({
        /** The text of each matching element, in document order. */
        texts: Locator,
    }),
    schema.object({
        /** The value of the field. */
        value: Locator,
    }),
    schema.object({
        /** An attribute by its name, none when the element lacks it. */
        attribute: schema.string().min(1),
        /** The element. */
        of: Locator,
    }),
    schema.object({
        /** Whether the element is in an ARIA state. */
        state: schema.enum(OBSERVED_STATES),
        /** The element. */
        of: Locator,
    }),
    schema.object({
        /** Whether an element matches and shows. */
        visible: Locator,
    }),
    schema.object({
        /** The number of matching elements. */
        count: Locator,
    }),
]);
/** What a UI driver reads after a step. */
export type Observation = schema.Infer<typeof Observation>;
