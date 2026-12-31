import { Place, template } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createMemo, For, type JSX, placeAt, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
import { Cluster } from "../cluster/index.ts";
import { Stack } from "../stack/index.ts";
import { Toaster } from "../toast/index.ts";
import { ActionButton } from "./action-button.tsx";
import { ActionDialog } from "./action-dialog.tsx";
import { ActionMenuButton } from "./action-menu.tsx";

/** Two notes, each to duplicate or save as a template, and a new note. */
export const actionNotes = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noteActions",
    parameters: {},
    render: () => (
        <Toaster>
            <Notes />
        </Toaster>
    ),
    when: WIKI_CALLS,
    then: [{ texts: { css: "[data-title]" }, is: ["Deploys", "Incidents"] }],
});

/** Duplicate a note beside it. */
export const actionDuplicate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "duplicate",
    from: actionNotes,
    parameters: {},
    when: [{ click: { role: "button", name: "Duplicate Incidents" } }],
    then: [
        { texts: { css: "[data-title]" }, is: ["Deploys", "Incidents", "Incidents"] },
        { logs: { name: "destack.action.started" }, count: 1 },
    ],
});

/** Open a new note under the route's top, its title first and its template as a chip. */
export const actionCreateOpen = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createOpen",
    from: actionNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "New note" },
            then: [
                { focused: {}, is: "Title" },
                { names: { css: "[data-slot=action-chips] button" }, is: ["Template"] },
                { count: { role: "button", name: "Cancel" }, is: 0 },
            ],
        },
    ],
});

/** The creation of an object on a phone, over the whole window. */
export const actionCreateOnPhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createOnPhone",
    from: actionNotes,
    parameters: {},
    globals: { device: "phone" },
    when: [
        {
            click: { role: "button", name: "New note" },
            then: [
                { focused: {}, is: "Title" },
                { style: "height", of: { role: "dialog" }, is: "852px" },
            ],
        },
    ],
});

/** Save a note as a template, then make it the default. */
export const actionCreateFromDefaultTemplate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createFromDefaultTemplate",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "Save Incidents as template" } },
        { fill: { role: "textbox", name: "Title" }, value: "Incident report" },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-title]" }, is: ["Deploys", "Incidents", "Incident report"] },
            ],
        },
        { click: { role: "button", name: "Use Incident report as default" } },
    ],
    then: [
        {
            texts: { css: "[data-title]" },
            is: ["Deploys", "Incidents", "Incident report · default"],
        },
    ],
});

/** Create a note from the default template, which the form starts at. */
export const actionCreateFromTemplate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createFromTemplate",
    from: actionCreateFromDefaultTemplate,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "New note" },
            then: [{ count: { role: "button", name: "Incident report" }, is: 1 }],
        },
        { fill: { role: "textbox", name: "Title" }, value: "Outage on Friday" },
        { press: "Enter" },
    ],
    then: [
        {
            texts: { css: "[data-title]" },
            is: ["Deploys", "Incidents", "Outage on Friday", "Incident report · default"],
        },
    ],
});

/** Show a new note's command while Option is held. */
export const actionCommandForm = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "commandForm",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "New note" } },
        {
            fill: { role: "textbox", name: "Title" },
            value: "Plan Ada's trip",
            then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
        },
        { keyDown: "Alt" },
        {
            pointerMove: { css: "[data-slot=command-line] code" },
            then: [
                {
                    text: { css: "[data-slot=command-line] code" },
                    is: "destack note create --title 'Plan Ada'\\''s trip'",
                },
            ],
        },
        { keyUp: "Alt" },
    ],
    then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
});

/** Mark each action of a note's menu as a command to copy while Option is held. */
export const actionCommandMenu = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "commandMenu",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "More for Incidents" } },
        {
            keyDown: "Alt",
            then: [{ count: { css: "[role=menu] [data-slot=menu-choice]" }, is: 4 }],
        },
        { keyUp: "Alt", then: [{ count: { css: "[role=menu] [data-slot=menu-choice]" }, is: 0 }] },
    ],
});

/** Render the space's notes and templates, with their actions and a new note. */
function Notes(): JSX.Element {
    // read the notes and templates by title
    const client = useClient({ note, template });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "asc" } }));
    const templates = useQuery(() => client.template.findMany({ orderBy: { title: "asc" } }));

    return (
        <Stack>
            {/* Notes, each to duplicate or save as a template */}
            <ul>
                <For each={notes()}>
                    {(each) => {
                        const target = note.reference(each.scope, each.id);

                        return (
                            <li ref={placeAt(() => Place.selected([target]))}>
                                <Cluster>
                                    <span data-title>{each.title}</span>
                                    <ActionButton
                                        action={note.action("copy")}
                                        aria-label={`Duplicate ${each.title}`}
                                        variant="ghost"
                                    />
                                    <ActionButton
                                        action={note.action("saveTemplate")}
                                        aria-label={`Save ${each.title} as template`}
                                        variant="ghost"
                                    />
                                    <ActionMenuButton aria-label={`More for ${each.title}`} />
                                </Cluster>
                            </li>
                        );
                    }}
                </For>

                {/* Templates, each to make the default */}
                <For each={templates()}>
                    {(each) => (
                        <li
                            ref={placeAt(() =>
                                Place.selected([template.reference(each.scope, each.id)]),
                            )}
                        >
                            <Cluster>
                                <span data-title>
                                    {each.title}
                                    {each.isDefault ? " · default" : ""}
                                </span>
                                <ActionButton
                                    action={template.action("setDefault")}
                                    aria-label={`Use ${each.title} as default`}
                                    variant="ghost"
                                />
                            </Cluster>
                        </li>
                    )}
                </For>
            </ul>

            {/* A new note */}
            <Show when={note.creation()}>
                {(creation) => <ActionButton action={creation()} variant="outline" />}
            </Show>
            <ActionDialog />
        </Stack>
    );
}

/** Two notes a person deletes, known before they exist. */
const NOTES = [
    note.identifier("note-01996ab0-0000-7000-8000-0000000000a1"),
    note.identifier("note-01996ab0-0000-7000-8000-0000000000a2"),
] as const;

/** Buttons that show once their note exists and until it is deleted. */
export const actionButtonPermitted = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "permitted",
    parameters: {},
    render: () => <Deletions />,
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { id: NOTES[0], title: "Incidents" },
        },
        {
            wait: 500,
            then: [
                { count: { role: "button", name: "New note" }, is: 1 },
                { count: { role: "button", name: "Delete" }, is: 1 },
            ],
        },
        {
            call: "note.create",
            as: "owner",
            input: { id: NOTES[1], title: "Deploys" },
        },
        { wait: 500, then: [{ count: { role: "button", name: "Delete" }, is: 2 }] },
        { call: "note.delete", as: "owner", input: { id: NOTES[1] } },
        {
            wait: 500,
            then: [
                { count: { role: "button", name: "New note" }, is: 1 },
                { count: { role: "button", name: "Delete" }, is: 1 },
            ],
        },
    ],
});

/** Render a button creating a note, and one deleting each of the two notes. */
function Deletions(): JSX.Element {
    // read the notes, so the page's scope is known and its rows stay followed
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany());
    const scope = createMemo(() => notes()[0]?.scope);
    const remove = note.action("delete");

    return (
        <Cluster>
            <ActionButton action={note.action("create")} />
            <Show when={scope()}>
                {(space) => (
                    <For each={NOTES}>
                        {(id) => (
                            <ActionButton
                                action={remove}
                                given={remove.on([note.reference(space(), id)])}
                            />
                        )}
                    </For>
                )}
            </Show>
        </Cluster>
    );
}
