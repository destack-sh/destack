import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { createSignal, type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { Inspector, InspectorActivity } from "./inspector.tsx";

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

/** A memo with comments, without sessions of changes. */
const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        retention: "history",
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        attachments: [comment.attach({ by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** A view of notes, trips and memos. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [note, trip, memo, comment, reaction, revision],
    component: () => import("../test/root.tsx"),
});

/** Comments that fill more than the panel. */
const COMMENTS = Array.from({ length: 12 }, (_, index) => ({
    call: "comment.create",
    as: "owner",
    input: { parent: "$memo.reference", body: [{ text: `Item ${index + 1}` }] },
}));

/** The styles of the scenarios. */
const styles = style.create({
    panel: {
        display: "flex",
        flexDirection: "column",
        height: "24rem",
    },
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
        { count: { role: "radiogroup", name: "Activity" }, is: 0 },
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

/** Show that an object has no activity, then its first comment. */
export const inspectorActivityEmpty = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityEmpty",
    parameters: {},
    render: () => <FirstMemo />,
    when: [
        {
            call: "memo.create",
            as: "owner",
            input: { title: "Packing" },
            then: [
                { count: { text: "No activity yet" }, is: 1 },
                { count: { role: "listitem" }, is: 0 },
                { count: { role: "radiogroup", name: "Activity" }, is: 0 },
            ],
        },
        { fill: { role: "textbox", name: "Comment" }, value: "Bring the tent" },
        {
            press: "Enter",
            then: [
                { count: { text: "No activity yet" }, is: 0 },
                { count: { role: "listitem" }, is: 1 },
            ],
        },
    ],
});

/** Keep the typed comment and its focus while another comment arrives. */
export const inspectorActivityTyping = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityTyping",
    parameters: {},
    render: () => <FirstMemo />,
    when: [
        { call: "memo.create", as: "owner", input: { title: "Packing" }, bind: "memo" },
        { fill: { role: "textbox", name: "Comment" }, value: "Bring the tent" },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$memo.reference", body: [{ text: "Book the train" }] },
            then: [
                { count: { role: "listitem" }, is: 1 },
                { text: { role: "textbox", name: "Comment" }, is: "Bring the tent" },
                { focused: {}, is: "Comment" },
            ],
        },
        {
            press: "Enter",
            then: [
                { count: { role: "listitem" }, is: 2 },
                { text: { role: "textbox", name: "Comment" }, is: "" },
                { focused: {}, is: "Comment" },
            ],
        },
    ],
});

/** Send a comment on a phone. */
export const inspectorActivityPhone = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityPhone",
    globals: { device: "phone" },
    parameters: {},
    render: () => <FirstMemo />,
    when: [
        { call: "memo.create", as: "owner", input: { title: "Packing" } },
        { fill: { role: "textbox", name: "Comment" }, value: "Bring the tent" },
        {
            click: { role: "button", name: "Send" },
            then: [
                { count: { role: "listitem" }, is: 1 },
                { text: { role: "textbox", name: "Comment" }, is: "" },
            ],
        },
    ],
});

/** Scroll a long activity to a comment the person sends, and to no other. */
export const inspectorActivityLong = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityLong",
    parameters: {},
    render: () => <LongMemo />,
    when: [
        { call: "memo.create", as: "owner", input: { title: "Packing" }, bind: "memo" },
        ...COMMENTS,
        { fill: { role: "textbox", name: "Comment" }, value: "Bring the tent" },
        { pointerMove: { role: "heading", name: "Activity" } },
        { wheel: { deltaY: -5000 }, then: [{ text: { role: "status" }, is: "above" }] },
        {
            press: "Enter",
            then: [
                { count: { text: "Bring the tent" }, is: 1 },
                { text: { role: "status" }, is: "end" },
            ],
        },
        { wheel: { deltaY: -5000 }, then: [{ text: { role: "status" }, is: "above" }] },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$memo.reference", body: [{ text: "Book the train" }] },
            then: [
                { count: { text: "Book the train" }, is: 1 },
                { text: { role: "status" }, is: "above" },
            ],
        },
    ],
});

/** Scroll a long activity to a comment sent on a phone. */
export const inspectorActivityLongPhone = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityLongPhone",
    globals: { device: "phone" },
    parameters: {},
    render: () => <LongMemo />,
    when: [
        { call: "memo.create", as: "owner", input: { title: "Packing" }, bind: "memo" },
        ...COMMENTS,
        { fill: { role: "textbox", name: "Comment" }, value: "Bring the tent" },
        { pointerMove: { role: "heading", name: "Activity" } },
        { wheel: { deltaY: -5000 }, then: [{ text: { role: "status" }, is: "above" }] },
        {
            click: { role: "button", name: "Send" },
            then: [
                { count: { text: "Bring the tent" }, is: 1 },
                { text: { role: "status" }, is: "end" },
            ],
        },
    ],
});

/** Show that an object has no activity only once its home answers. */
export const inspectorActivityPending = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityPending",
    parameters: {},
    render: () => <OpenedMemo />,
    when: [
        {
            call: "memo.create",
            as: "owner",
            input: { title: "Packing" },
            then: [{ count: { role: "button", name: "Open" }, is: 1 }],
        },
        { partition: ["device", "example"] },
        {
            click: { role: "button", name: "Open" },
            then: [
                { count: { role: "heading", name: "Activity" }, is: 1 },
                { count: { text: "No activity yet" }, is: 0 },
            ],
        },
        {
            heal: ["device", "example"],
            then: [{ count: { text: "No activity yet" }, is: 1 }],
        },
    ],
});

/** Show that an object with changes has no comments. */
export const inspectorActivityUncommented = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activityUncommented",
    parameters: {},
    render: () => <FirstTrip />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Offsite" } },
        {
            click: { role: "radio", name: "Comments" },
            then: [
                { count: { text: "No comments yet" }, is: 1 },
                { count: { role: "listitem" }, is: 0 },
                { count: { role: "radiogroup", name: "Activity" }, is: 1 },
            ],
        },
    ],
});

/** Show that the selected objects have no comments. */
export const inspectorActivitySelected = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "activitySelected",
    parameters: {},
    render: () => <FirstTrip isSelected />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Offsite" }, bind: "trip" },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$trip.reference", body: [{ text: "Book the train" }] },
        },
    ],
    then: [
        { count: { text: "No comments yet" }, is: 1 },
        { count: { role: "listitem" }, is: 0 },
        { count: { role: "radiogroup", name: "Activity" }, is: 0 },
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

/** Render the first trip's activity, or that of a selection in it. */
function FirstTrip(properties: { readonly isSelected?: boolean }): JSX.Element {
    const client = useClient({ trip });
    const rows = useQuery(() => client.trip.findMany({}));

    return (
        <Show when={rows()[0]}>
            {(row) => (
                <InspectorActivity
                    objects={[trip.reference(row().scope, row().id)]}
                    {...(properties.isSelected === true
                        ? { selected: [note.reference(row().scope, "day")] }
                        : {})}
                />
            )}
        </Show>
    );
}

/** Render the first memo's activity. */
function FirstMemo(): JSX.Element {
    const client = useClient({ memo });
    const rows = useQuery(() => client.memo.findMany({}));

    return (
        <Show when={rows()[0]}>
            {(row) => <InspectorActivity objects={[memo.reference(row().scope, row().id)]} />}
        </Show>
    );
}

/** Render the first memo's activity in a low inspector, and whether it is at its end. */
function LongMemo(): JSX.Element {
    const [isAtEnd, setAtEnd] = createSignal(false);

    return (
        <div {...style.attrs(styles.panel)}>
            <output>{isAtEnd() ? "end" : "above"}</output>
            <Inspector
                onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
                    setAtEnd(scrollHeight - scrollTop - clientHeight < 1)
                }
            >
                <FirstMemo />
            </Inspector>
        </div>
    );
}

/** Render the first memo's activity once a person opens it. */
function OpenedMemo(): JSX.Element {
    // read the memos
    const client = useClient({ memo });
    const rows = useQuery(() => client.memo.findMany({}));

    // open it on a press
    const [isOpen, setOpen] = createSignal(false);

    return (
        <Show when={rows()[0]}>
            <Show when={isOpen()} fallback={<Button onClick={() => setOpen(true)}>Open</Button>}>
                <FirstMemo />
            </Show>
        </Show>
    );
}
