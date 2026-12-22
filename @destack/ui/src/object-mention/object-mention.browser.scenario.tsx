import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectActivity } from "../object-activity/index.ts";
import { Toaster } from "../toast/index.ts";

/** A note that takes comments. */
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
    (method) => ({ create: method.create() }),
);

/** A view of notes to mention people in their comments. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [note, comment, reaction, revision],
    component: () => import("../test/root.tsx"),
});

/** Type @ in a note's comment field. */
export const objectMentionMenu = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "menu",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite" },
            then: [{ count: { role: "textbox", name: "Comment" }, is: 1 }],
        },
        { press: "@", target: { role: "textbox", name: "Comment" } },
    ],
    then: [{ count: { role: "listbox", name: "Mentions" }, is: 1 }],
});

/** Type a colon and a name in a note's comment field, and take the first emoji. */
export const objectMentionEmoji = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "emoji",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite" },
            then: [{ count: { role: "textbox", name: "Comment" }, is: 1 }],
        },
        {
            press: ":",
            target: { role: "textbox", name: "Comment" },
            then: [{ count: { role: "listbox", name: "Emoji" }, is: 0 }],
        },
        ...["r", "o", "c", "k", "e", "t"].map((letter) => ({ press: letter })),
        {
            press: "Enter",
            then: [
                { texts: { role: "textbox", name: "Comment" }, is: ["🚀"] },
                { count: { role: "listbox", name: "Emoji" }, is: 0 },
            ],
        },

        // close a name with a second colon
        ...":party_popper".split("").map((key) => ({ press: key })),
        {
            press: ":",
            then: [
                { texts: { role: "textbox", name: "Comment" }, is: ["🚀 🎉"] },
                { count: { role: "listbox", name: "Emoji" }, is: 0 },
            ],
        },
    ],
});

/** Render the first note's activity, once it exists. */
function FirstNote(): JSX.Element {
    // read the notes
    const client = useClient({ note });
    const rows = useQuery(() => client.note.findMany({}));

    return (
        <Toaster>
            <Show when={rows()[0]}>{(row) => <ObjectActivity object={note} row={row()} />}</Show>
        </Toaster>
    );
}
