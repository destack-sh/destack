import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { createSignal, For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ObjectActivity } from "./object-activity.tsx";
import { Button } from "../button/index.ts";
import { Toaster } from "../toast/index.ts";

/** A note that takes comments, and whose every change stays in its history. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** What the note is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [comment.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A view of notes, whose scenarios render one note's activity. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [note, comment, reaction, revision],
    component: () => import("../test/root.tsx"),
});

/** A note's activity: its creation, then a comment on it, then the field to comment. */
export const objectActivityNote = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "note",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$offsite.reference", body: [{ text: "Book the train" }] },
        },
    ],
    then: [
        { count: { role: "list", name: "Activity" }, is: 1 },
        { count: { text: "Book the train" }, is: 1 },
        { count: { role: "textbox", name: "Comment" }, is: 1 },
    ],
});

/** A comment's chip, titled by its first words. */
export const objectActivityChip = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "chip",
    parameters: {},
    render: () => <Comments />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        {
            call: "comment.create",
            as: "owner",
            input: {
                parent: "$offsite.reference",
                body: [{ text: "Book the train" }],
            },
        },
    ],
    then: [{ texts: { css: "[data-slot=object-chip-title]" }, is: ["Book the train"] }],
});

/** Write a comment, close the activity and open it again, then send the comment. */
export const objectActivityDraft = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "draft",
    parameters: {},
    render: () => <ClosableNote />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        { fill: { role: "textbox", name: "Comment" }, value: "Book the train" },
        { click: { role: "button", name: "Activity" } },
        {
            click: { role: "button", name: "Activity" },
            then: [{ text: { role: "textbox", name: "Comment" }, is: "Book the train" }],
        },
        {
            press: "Enter",
            target: { role: "textbox", name: "Comment" },
            then: [{ text: { role: "textbox", name: "Comment" }, is: "" }],
        },
        { click: { role: "button", name: "Activity" } },
        { click: { role: "button", name: "Activity" } },
        { wait: 3000 },
    ],
    then: [
        { text: { role: "textbox", name: "Comment" }, is: "" },
        { count: { text: "Book the train" }, is: 1 },
    ],
});

/** React to a comment with an emoji found by its name, then take the reaction back. */
export const objectActivityReact = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "react",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$offsite.reference", body: [{ text: "Book the train" }] },
        },
        { pointerMove: { text: "Book the train" } },
        {
            click: { role: "button", name: "Add reaction" },
            then: [{ focused: {}, is: "Search emoji" }],
        },
        { fill: { role: "combobox", name: "Search emoji" }, value: "rocket" },
        { press: "Enter", then: [{ count: { css: "[data-slot=reaction]" }, is: 1 }] },
        {
            click: { css: "[data-slot=reaction]" },
            then: [{ count: { css: "[data-slot=reaction]" }, is: 0 }],
        },
    ],
});

/** A note retitled and back in one session. */
export const objectActivityUndone = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "undone",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        { call: "note.update", as: "owner", input: { id: "$offsite.id", title: "Trip" } },
        { call: "note.update", as: "owner", input: { id: "$offsite.id", title: "Offsite" } },
    ],
    then: [{ count: { role: "listitem" }, is: 1 }],
});

/** Render the first note's activity with a button that closes and opens it. */
function ClosableNote(): JSX.Element {
    const [isOpen, setOpen] = createSignal(true);

    return (
        <>
            <Button onClick={() => setOpen((was) => !was)}>Activity</Button>
            <Show when={isOpen()}>
                <FirstNote />
            </Show>
        </>
    );
}

/** Render the first note's activity in a toaster. */
function FirstNote(): JSX.Element {
    return (
        <Toaster>
            <FirstActivity />
        </Toaster>
    );
}

/** Render the first note's activity, once it exists. */
function FirstActivity(): JSX.Element {
    // read the notes
    const client = useClient({ note });
    const rows = useQuery(() => client.note.findMany({}));

    return <Show when={rows()[0]}>{(row) => <ObjectActivity object={note} row={row()} />}</Show>;
}

/** Render the chips of the space's comments. */
function Comments(): JSX.Element {
    const client = useClient({ comment });
    const comments = useQuery(() => client.comment.findMany({ orderBy: { createdAt: "asc" } }));

    return (
        <For each={comments()}>
            {(each) => (
                <p>
                    <ObjectChip reference={comment.reference(each.scope, each.id)}>
                        <ObjectChipTrigger variant="plain">
                            <ObjectChipIcon />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                    </ObjectChip>
                </p>
            )}
        </For>
    );
}
