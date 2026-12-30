import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { InspectorActivity } from "./inspector.tsx";

/** A note with history, without comments and reactions. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** A trip with comments and history. */
const trip = defineObject(
    {
        name: "trip",
        plural: "trips",
        title: t`${plural(argument("count"), { one: "trip", other: "trips" })}`,
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        attachments: [comment.attach({ by: "write" })],
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** A view of notes and trips. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [note, trip, comment, reaction, revision],
    component: () => import("../test/root.tsx"),
});

/** Show the history of an object without reactions. */
export const inspectorActivity = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activity",
    parameters: {},
    render: () => <FirstNote />,
    when: [{ call: "note.create", as: "owner", input: { title: "Offsite" } }],
    then: [
        { count: { role: "listitem" }, is: 1 },
        { count: { role: "button", name: "Add reaction" }, is: 0 },
        { count: { role: "group", name: "Activity" }, is: 0 },
    ],
});

/** Show the comments of an object alone, then all its activity again. */
export const inspectorActivityFilter = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityFilter",
    parameters: {},
    render: () => <FirstTrip />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Offsite" }, bind: "trip" },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$trip.reference", body: [{ text: "Book the train" }] },
            then: [{ count: { role: "listitem" }, is: 2 }],
        },
        {
            click: { role: "radio", name: "Comments" },
            then: [
                { count: { role: "listitem" }, is: 1 },
                { count: { text: "Book the train" }, is: 1 },
            ],
        },
        {
            click: { role: "radio", name: "All" },
            then: [{ count: { role: "listitem" }, is: 2 }],
        },
    ],
});

/** Render the first note's activity. */
function FirstNote(): JSX.Element {
    const client = useClient({ note });
    const rows = useQuery(() => client.note.findMany({}));

    return (
        <Show when={rows()[0]}>
            {(row) => <InspectorActivity objects={[note.reference(row().scope, row().id)]} />}
        </Show>
    );
}

/** Render the first trip's activity. */
function FirstTrip(): JSX.Element {
    const client = useClient({ trip });
    const rows = useQuery(() => client.trip.findMany({}));

    return (
        <Show when={rows()[0]}>
            {(row) => <InspectorActivity objects={[trip.reference(row().scope, row().id)]} />}
        </Show>
    );
}
