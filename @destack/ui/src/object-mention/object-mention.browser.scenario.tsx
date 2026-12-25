import { none, principal, through } from "@destack/access";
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

/** A memo that takes comments, whose readers nobody may list. */
const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: [principal.space],
        fields: {
            /** What the memo is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [comment.attach({ by: "write" })],
        access: {
            permissions: {
                read: through("scope", "read"),
                write: through("scope", "write"),
                audit: none(),
            },
            relationships: { read: "audit" },
            reserved: ["audit"],
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** A view of notes to mention people in their comments. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [note, memo, comment, reaction, revision],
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

/** Mention the person themselves on a memo, whose readers they may not see. */
export const objectMentionHidden = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "hidden",
    parameters: {},
    render: () => <FirstMemo />,
    when: [
        {
            call: "memo.create",
            as: "owner",
            input: { title: "Offsite" },
            then: [{ count: { role: "textbox", name: "Comment" }, is: 1 }],
        },
        {
            press: "@",
            target: { role: "textbox", name: "Comment" },
            then: [
                { count: { role: "option", within: { role: "listbox", name: "Mentions" } }, is: 1 },
                { count: { text: "No access" }, is: 0 },
            ],
        },
        {
            press: "Enter",
            then: [
                { count: { role: "listbox", name: "Mentions" }, is: 0 },
                { count: { role: "button", name: "Share" }, is: 0 },
            ],
        },
    ],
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
            then: [{ count: { role: "listbox", name: "Emoji and icons" }, is: 0 }],
        },
        ...["r", "o", "c", "k", "e", "t"].map((letter) => ({ press: letter })),
        {
            press: "Enter",
            then: [
                { texts: { role: "textbox", name: "Comment" }, is: ["🚀"] },
                { count: { role: "listbox", name: "Emoji and icons" }, is: 0 },
            ],
        },

        // close a name with a second colon
        ...":party_popper".split("").map((key) => ({ press: key })),
        {
            press: ":",
            then: [
                { texts: { role: "textbox", name: "Comment" }, is: ["🚀 🎉"] },
                { count: { role: "listbox", name: "Emoji and icons" }, is: 0 },
            ],
        },
    ],
});

/** Find emoji and icons by a colon and a word. */
export const objectMentionGlyphs = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "glyphs",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite" },
            then: [{ count: { role: "textbox", name: "Comment" }, is: 1 }],
        },
        { press: ":", target: { role: "textbox", name: "Comment" } },
        ...["r", "o", "c", "k", "e", "t"].map((letter) => ({ press: letter })),
    ],
    then: [
        { count: { role: "group", name: "Emoji" }, is: 1 },
        { count: { role: "group", name: "Icons" }, is: 1 },
    ],
});

/** Write an icon by its name into a comment, and send it. */
export const objectMentionIcon = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "icon",
    parameters: {},
    render: () => <FirstNote />,
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite" },
            then: [{ count: { role: "textbox", name: "Comment" }, is: 1 }],
        },
        { press: "M", target: { role: "textbox", name: "Comment" } },
        ..."eet :alarm".split("").map((key) => ({ press: key === " " ? "Space" : key })),
        {
            click: {
                within: { role: "group", name: "Icons" },
                role: "option",
                name: "alarm clock",
            },
            then: [{ count: { role: "img", name: "alarm clock" }, is: 1 }],
        },
        ..."on Friday".split("").map((key) => ({ press: key === " " ? "Space" : key })),
        {
            press: "ControlOrMeta+Enter",
            then: [
                { texts: { role: "textbox", name: "Comment" }, is: [""] },
                { count: { role: "img", name: "alarm clock" }, is: 1 },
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

/** Render the first memo's activity, once it exists. */
function FirstMemo(): JSX.Element {
    // read the memos
    const client = useClient({ memo });
    const rows = useQuery(() => client.memo.findMany({}));

    return (
        <Toaster>
            <Show when={rows()[0]}>{(row) => <ObjectActivity object={memo} row={row()} />}</Show>
        </Toaster>
    );
}
