import { schema } from "@destack/schema";
import { Locator } from "./locator.ts";

/** The ARIA states an observation reads. */
export const OBSERVED_STATES = ["checked", "disabled", "expanded", "pressed", "selected"] as const;

/** What a UI driver reads after a step on any screen, laid out or not, as a JSON value. */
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
/** What a UI driver reads after a step on any screen. */
export type Observation = schema.Infer<typeof Observation>;

/** What only a laid-out screen reads: where elements sit, which a browser alone computes. */
const LayoutObservation = schema.union([
    schema.object({
        /** Where each match's content starts along the line, in pixels from the screen's start. */
        starts: Locator,
    }),
    schema.object({
        /** Where each match's content ends along the line, in pixels from the screen's start. */
        ends: Locator,
    }),
    schema.object({
        /** Where each match's middle sits across the line, in pixels from the screen's top. */
        middles: Locator,
    }),
    schema.object({
        /** Whether every match shares one edge, whatever the fonts make its pixels. */
        aligned: Locator,
        /** The edge the matches share. */
        edge: schema.enum(["start", "end", "middle"]),
    }),
]);
/** What a screen reads after a step: any observation, layout included. */
export const ScreenObservation = schema.union([Observation, LayoutObservation]);
/** What a screen reads after a step. */
export type ScreenObservation = schema.Infer<typeof ScreenObservation>;

/** The keys of the observations that read an element through a locator. */
export const LOCATED_OBSERVATIONS = [
    "name",
    "names",
    "text",
    "texts",
    "value",
    "starts",
    "ends",
    "middles",
    "aligned",
    "of",
    "visible",
    "count",
] as const satisfies readonly ObservationKey[];

/** A key of an observation. */
type ObservationKey = ScreenObservation extends infer Each
    ? Each extends unknown
        ? keyof Each
        : never
    : never;
