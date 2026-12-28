import { type SourceProblem, SYNCED_CONDITION } from "@destack/bridge/object";
import { DEPLOYED_CONDITION } from "@destack/installation/object";
import { SYNCED } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionDialog } from "../action/index.ts";
import { calendar, CALENDARS, calendarSource, reader } from "../test/calendar.ts";
import { ConnectionDetails, ConnectionProblems } from "./details.tsx";

/** The package of the installed bridge. */
const BRIDGE = "package-01a29d3d-60cf-7055-8653-4898ee74b0a1";

/** The problem of a calendar that was deleted at its source. */
const MISSING: SourceProblem = "Missing";

/** The problem of a source that Destack cannot read. */
const INVALID: SourceProblem = "Invalid";

/** The time of the last update, in the past of the scenario's clock. */
const READ_AT = Date.UTC(2026, 0, 1);

/** Show an account with a change that the provider refused. */
export const connectionDetails = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "connectionDetails",
    parameters: {},
    render: () => <Details />,
    when: [
        // install the bridge as Home shows it
        {
            call: "installation.create",
            as: "owner",
            input: {
                packageId: BRIDGE,
                name: "google",
                source: { kind: "channel", channel: "latest" },
                trust: "untrusted",
            },
            bind: "bridge",
        },
        {
            call: "installation.observe",
            input: {
                id: "$bridge",
                observedGeneration: "$bridge.generation",
                condition: DEPLOYED_CONDITION,
                fields: {
                    title: "Google",
                    icon: { icon: "logo/google" },
                    color: "blue",
                    view: null,
                },
                decision: { status: "true", reason: SYNCED, message: "" },
            },
        },

        // follow a calendar
        { call: "calendar.create", as: "owner", input: { name: "Work" }, bind: "work" },
        {
            call: "source.follow",
            as: "owner",
            input: {
                parent: { ...calendar.typeReference, id: "$work" },
                definition: calendarSource.reference,
                collection: { ...CALENDARS, packageId: BRIDGE, name: "event" },
                address: "work",
            },
            bind: "source",
        },
        {
            call: "source.observe",
            input: {
                id: "$source",
                observedGeneration: "$source.generation",
                condition: SYNCED_CONDITION,
                fields: { title: "ada@example.org", readAt: READ_AT },
                decision: { status: "true", reason: SYNCED, message: "" },
            },
        },

        // refuse a change of its name
        {
            call: "record.create",
            input: {
                parent: { ...calendar.typeReference, id: "$work" },
                source: { id: "$source" },
                type: CALENDARS,
                key: "work",
            },
            bind: "record",
        },
        {
            call: "record.replace",
            input: { id: "$record", refusedAt: READ_AT, refusedReason: "readonly" },
            then: [
                { count: { text: "Google · ada@example.org" }, is: 1 },
                { count: { text: "Not saved in Google. You can only view it there." }, is: 1 },
                { count: { role: "button", name: "Update now" }, is: 1 },
            ],
        },
    ],
});

/** Stop the sync, and start it again. */
export const connectionStop = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "connectionStop",
    from: connectionDetails,
    parameters: {},
    render: () => <Details />,
    when: [
        {
            click: { role: "button", name: "Stop syncing" },
            then: [
                { count: { text: "No longer syncs. Everything here stays." }, is: 1 },
                { count: { role: "button", name: "Stop syncing" }, is: 0 },
                { count: { text: "Not saved in Google. You can only view it there." }, is: 0 },
            ],
        },
    ],
});

/** Show a calendar that no longer exists. */
export const connectionMissing = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "connectionMissing",
    from: connectionDetails,
    parameters: {},
    render: () => <Details />,
    when: [
        {
            call: "source.observe",
            input: {
                id: "$source",
                observedGeneration: "$source.generation",
                condition: SYNCED_CONDITION,
                fields: {},
                decision: { status: "false", reason: MISSING, message: "" },
            },
        },
        {
            wait: 1,
            then: [
                { count: { text: "Work no longer exists." }, is: 1 },
                { count: { role: "button", name: "Update now" }, is: 0 },
                { count: { role: "button", name: "Stop syncing" }, is: 1 },
            ],
        },

        // replace one problem with another
        {
            call: "source.observe",
            input: {
                id: "$source",
                observedGeneration: "$source.generation",
                condition: SYNCED_CONDITION,
                fields: {},
                decision: { status: "false", reason: INVALID, message: "" },
            },
            then: [
                { count: { text: "Work no longer exists." }, is: 0 },
                { count: { text: "Work sent something Destack cannot read." }, is: 1 },
            ],
        },
    ],
});

/** Pause the sync, then stop it. */
export const connectionPause = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "connectionPause",
    from: connectionDetails,
    parameters: {},
    render: () => <Details />,
    when: [
        {
            call: "source.suspend",
            as: "owner",
            input: { id: "$source" },
            then: [
                { count: { text: "Paused" }, is: 1 },
                { count: { role: "button", name: "Resume" }, is: 1 },
                { count: { role: "button", name: "Stop syncing" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Stop syncing" },
            then: [
                { count: { text: "No longer syncs. Everything here stays." }, is: 1 },
                { count: { role: "button", name: "Resume" }, is: 0 },
                { count: { role: "button", name: "Sync again" }, is: 1 },
            ],
        },
    ],
});

/** Render the details and unsaved changes of each calendar. */
function Details(): JSX.Element {
    // follow the calendars
    const client = useClient({ calendar });
    const calendars = useQuery(() => client.calendar.findMany());

    return (
        <>
            <For each={calendars()} keyed={({ id }) => id}>
                {(each) => {
                    const reference = () => calendar.reference(each().scope, each().id);

                    return (
                        <>
                            <ConnectionDetails
                                definition={calendarSource}
                                reference={reference()}
                            />
                            <ConnectionProblems reference={reference()} />
                        </>
                    );
                }}
            </For>
            <ActionDialog />
        </>
    );
}
