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
        /** The text of the element, without what a picture in it draws. */
        text: Locator,
    }),
    schema.object({
        /** The text of each matching element, in document order, without what pictures draw. */
        texts: Locator,
    }),
    schema.object({
        /** The value of the field as a person reads it. */
        value: Locator,
    }),
    schema.object({
        /** An attribute by its name, none when the element lacks it. */
        attribute: schema.string().min(1),
        /** The element. */
        of: Locator,
    }),
    schema.object({
        /** A CSS property's computed value, such as a fill's background-color. */
        style: schema.string().min(1),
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
    schema.object({
        /** How many elements Chromium restyles for one put into the element. */
        restyles: Locator,
    }),
    schema.object({
        /** The markup of the whole screen, popovers included. */
        markup: schema.object({}),
    }),
    schema.object({
        /** The markup the server sent for the page's load. */
        document: schema.object({}),
    }),
    schema.object({
        /** A PNG of the viewport as a data URL, which only a real browser takes. */
        screenshot: schema.object({}),
    }),
]);
/** What a UI driver reads after a step. */
export type Observation = schema.Infer<typeof Observation>;

/** The keys of the observations that read an element through a locator. */
export const LOCATED_OBSERVATIONS = [
    "name",
    "names",
    "text",
    "texts",
    "value",
    "of",
    "visible",
    "count",
    "restyles",
] as const satisfies readonly ObservationKey[];

/** A key of an observation. */
type ObservationKey = Observation extends infer Each
    ? Each extends unknown
        ? keyof Each
        : never
    : never;
