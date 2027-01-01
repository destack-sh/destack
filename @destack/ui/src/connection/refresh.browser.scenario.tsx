import { type SourceListing, SYNCED_CONDITION } from "@destack/bridge/object";
import { SYNCED } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { calendar, CALENDARS, calendarSource, reader } from "../test/calendar.ts";
import { ConnectionRefresh } from "./refresh.tsx";

/** The package of the installed bridge. */
const BRIDGE = "package-01a29d3d-60cf-7055-8653-4898ee74b0a1";

/** The button. */
const BUTTON = { role: "button", name: "Update now" } as const;

/** The button while a listing runs. */
const RUNNING = { css: "button[aria-busy=true]" } as const;

/** A listing with a page left. */
const LISTING: SourceListing = {
    cursor: null,
    startedAt: 0,
    page: 2,
    isWhole: true,
    waiting: null,
    againAt: null,
    isExpired: false,
};

/** Follow a calendar and read the events once. */
const FOLLOWED = [
    { call: "calendar.create", input: { name: "Work" }, bind: "work" },
    {
        call: "source.follow",
        input: {
            parent: { ...calendar.typeReference, id: "$work" },
            definition: calendarSource.reference,
            collection: { ...CALENDARS, packageId: BRIDGE, name: "event" },
            address: "work",
        },
        bind: "source",
    },
    observed({ dueAt: null }),
] as const;

/** Update the sources, the button spinning until each listing ends. */
export const connectionRefresh = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "connectionRefresh",
    parameters: {},
    render: () => <ConnectionRefresh definition={calendarSource} />,
    when: [
        ...FOLLOWED,
        { wait: 1, then: [{ count: BUTTON, is: 1 }] },
        { click: BUTTON },
        { wait: 1, then: [{ count: RUNNING, is: 1 }] },

        // read a first page, then the last one
        {
            ...observed({ dueAt: 1, listing: LISTING }),
            then: [{ count: RUNNING, is: 1 }],
        },
        { ...observed({ dueAt: 2, listing: null }), then: [{ count: RUNNING, is: 0 }] },
    ],
});

/** Hide the button from a member who only reads. */
export const connectionRefreshReader = defineScenario({
    of: reader,
    interaction: viewInteraction,
    globals: { membership: "member" },
    name: "connectionRefreshReader",
    parameters: {},
    render: () => <ConnectionRefresh definition={calendarSource} />,
    when: [...FOLLOWED, { wait: 100, then: [{ count: BUTTON, is: 0 }] }],
});

/** Report the state of the source. */
function observed(fields: Readonly<Record<string, unknown>>) {
    return {
        call: "source.observe",
        input: {
            id: "$source",
            observedGeneration: "$source.generation",
            condition: SYNCED_CONDITION,
            fields: { title: "ada@example.org", readAt: 0, ...fields },
            decision: { status: "true", reason: SYNCED, message: "" },
        },
    } as const;
}
