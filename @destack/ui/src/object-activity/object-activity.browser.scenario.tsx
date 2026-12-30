import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { createSignal, type JSX, onSettled, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { ShellLayout } from "@destack/view/frame/layout";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { PanelContent } from "../panel/index.ts";
import { Shell, ShellContent, ShellEnd } from "../shell/index.ts";
import { ObjectActivity } from "./object-activity.tsx";
import { Toaster, useToast } from "../toast/index.ts";

/** The stops of a trip, a comment each, more than a panel shows at once. */
const STOPS = [
    "Bern",
    "Basel",
    "Chur",
    "Davos",
    "Geneva",
    "Lausanne",
    "Lucerne",
    "Lugano",
    "Thun",
    "Zermatt",
    "Zug",
    "Zurich",
] as const;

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

/** A toast above the field to comment in an open panel, and at the bottom once it folds. */
export const objectActivityToast = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "toast",
    layout: "fullscreen",
    globals: { device: "laptop" },
    parameters: {},
    render: () => <NotePanel />,
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" }, bind: "offsite" },
        ...STOPS.map((stop) => ({
            call: "comment.create" as const,
            as: "owner" as const,
            input: { parent: "$offsite.reference", body: [{ text: `Stop in ${stop}` }] },
        })),
        {
            wait: 500,
            then: [{ style: "bottom", of: { css: "[data-slot=toaster-stack]" }, is: "66px" }],
        },
        {
            click: { role: "button", name: "Fold" },
            then: [{ style: "bottom", of: { css: "[data-slot=toaster-stack]" }, is: "16px" }],
        },
    ],
});

/** Render a panel of the first note's activity, and a toast that stays. */
function NotePanel(): JSX.Element {
    const [layout, setLayout] = createSignal(ShellLayout.of());

    return (
        <Toaster>
            <Archived />
            <Shell layout={layout()} onLayoutChange={setLayout}>
                {/* Activity */}
                <ShellEnd aria-label="Details">
                    <PanelContent>
                        <Button onClick={() => setLayout(ShellLayout.toggle(layout(), "end"))}>
                            Fold
                        </Button>
                        <FirstActivity />
                    </PanelContent>
                </ShellEnd>

                {/* Content */}
                <ShellContent />
            </Shell>
        </Toaster>
    );
}

/** Show a toast that stays once mounted. */
function Archived(): JSX.Element {
    const toast = useToast();
    onSettled(() => {
        toast.show("Note archived", { duration: Number.POSITIVE_INFINITY });
    });

    return null;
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
